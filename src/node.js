// The Crowstamp node: one long-running process per person and machine. It holds
// the identity, the paired peers, one WebRTC link per peer, the change store
// and the evidence log. Agent sessions and the CLI reach it over the local
// control connection; peers reach it only over links they signed for.

import { EventEmitter } from 'node:events';
import {
  CodeError,
  INVITE_TTL_MS,
  OFFER_TTL_MS,
  checkDescription,
  decodeCode,
  encodeCode,
  readInvite,
  readReply,
  readSigned,
  replyMac
} from './codes.js';
import { b64u, open as openSealed, publicOf, randomId, safetyNumber, seal, signBytes, unb64u, verifyBytes } from './identity.js';
import { ControlError, serveControl } from './ipc.js';
import { CANCELLED, updateHistory, VERSION } from './doctor.js';
import { changeFrame, checkpointFrame, syncFrames } from './frames.js';
import { judge, whyNotApplied } from './judge.js';
import { Link, stopRtc } from './link.js';
import { Recovery, STABLE_MS } from './recovery.js';
import { probeRelay, RelayClient, relayUrl } from './relay.js';
import { attemptFacts, MAX_ATTEMPTS } from './result.js';
import { CHANGE_ID, KIND, MAX_IDS, MAX_REFS, MAX_TEXT, REASON, SYNC_CHUNK, isGen } from './protocol.js';
import { Store } from './store.js';
import { TurnClient } from './turn.js';
import { artifactOf, attemptsOf, knownArtifact, supportsTasks, taskFields, taskFor, taskMetadata, threadReport } from './tasks.js';

const RELAY_OFFER_TTL_MS = 30_000;
const ORDER_RETRIES = 3;
const STAGES = new Set(['arrived', 'read', 'returned', 'applied', 'skipped']);
const PRESENCE = new Set(['start', 'end', 'inbox']);

class FrameError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const peerTime = value => (Number.isFinite(value) && value > 0 ? value : null);
const refOf = value => {
  if (!Number.isInteger(value) || value < 1 || value > 1e12) throw new FrameError('bad-ref');
  return value;
};
const ids = (list, max = MAX_IDS) => {
  if (!Array.isArray(list) || list.length > max || !list.every(id => typeof id === 'string' && CHANGE_ID.test(id))) throw new FrameError('bad-ids');
  return [...new Set(list)];
};

/** A short name for an unexpected error, safe for evidence: never its message, which may hold a body or a path. */
const SAFE_CODE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const errorCode = error => [error?.code, error?.name].find(value => typeof value === 'string' && SAFE_CODE.test(value)) ?? 'error';

export function parseFaults(value) {
  return new Set(String(value ?? '').split(',').map(item => item.trim()).filter(Boolean));
}

const AGENT_METHODS = new Set(['send', 'inbox', 'apply', 'skip', 'checkpoint', 'wait', 'status', 'delivery', 'why', 'thread', 'retry']);
const ADMIN_METHODS = new Set(['invite', 'accept', 'pair-key', 'cancel-invite', 'connect', 'forget', 'peers', 'status', 'doctor', 'delivery', 'why', 'attempts', 'task-attempts', 'thread', 'retry', 'stop']);

export class CrowstampNode extends EventEmitter {
  constructor(home, { faults = parseFaults(process.env.CROWSTAMP_FAULTS ?? process.env.RAVEN_FAULTS), now = () => Date.now(), helloTimeoutMs, turnFetch } = {}) {
    super();
    this.store = new Store(home);
    this.home = this.store.home;
    this.faults = faults;
    this.now = now;
    // How long a peer has to say hello on a new link; the link's own default unless a test shortens it.
    this.helloTimeoutMs = helloTimeoutMs;
    // Only for tests: how TURN credentials are fetched.
    this.turnFetch = turnFetch;
    this.stopping = false;
    this.started = false;
    // Junk from the relay is counted, not logged: anyone can drop blobs in a box.
    this.relayIgnored = 0;
  }

  // ---------------------------------------------------------------- lifecycle

  async start() {
    const data = this.store.load();
    this.identity = data.identity;
    this.self = publicOf(this.identity);
    this.config = data.config;
    if (this.config.relay) this.config.relay = relayUrl(this.config.relay);
    this.turn = this.config.turn
      ? new TurnClient({ service: this.config.turn, ...(this.turnFetch ? { fetchImpl: this.turnFetch } : {}), onError: () => this.emit('turn-error') })
      : null;
    this.state = data.state;
    this.peers = new Map(data.peers.map(peer => [peer.id, peer]));
    this.changes = new Map(data.changes.map(change => [change.id, change]));
    this.evidence = [];
    this.connectionHistory = new Map();
    this.n = 0;
    this.incoming = new Map();
    this.receipts = new Map();
    this.openSessions = new Set();
    for (const event of data.evidence) this.#apply(event);

    this.links = new Map();
    // After a link order fault, bound automatic attempts from either side.
    this.orderRetries = new Map();
    this.recovery = new Recovery();
    this.attempts = new Map();
    this.offers = new Map();
    this.invites = new Map();
    // Peers whose relay offer waits for TURN credentials.
    this.preparing = new Set();
    this.sessions = new Map();
    this.waiters = new Set();
    this.nonces = new Map();
    // Sessions that were open when the node last stopped have ended.
    for (const gen of [...this.openSessions]) this.#endSession(gen, 'node-restart');

    this.server = await serveControl(this.home, this.store.token(), {
      open: (role, features) => this.#openControl(role, features),
      call: (context, method, params) => this.#call(context, method, params),
      close: context => context.session && !this.stopping && this.#endSession(context.session, 'disconnected')
    });
    // A process may stop after storing a body but before logging its arrival.
    // Rebuild that missing inbox entry before starting any network activity.
    // Only the node that acquired this home's control endpoint may repair it.
    try {
      for (const change of this.changes.values()) {
        if (change.dir === 'in' && !this.incoming.has(change.id)) this.#recordArrival(change, null);
      }
    } catch (error) {
      await this.server.close();
      throw error;
    }
    if (this.config.relay) {
      this.relay = new RelayClient({
        url: this.config.relay,
        identity: this.identity,
        selfId: this.self.id,
        onBlob: blob => this.#onBlob(blob),
        onError: () => this.emit('relay-error')
      });
      this.relay.start();
    }
    this.ticker = setInterval(() => this.#maintainAll(), 5_000);
    this.started = true;
    this.#maintainAll();
    return this;
  }

  async stop() {
    if (this.stopping || !this.started) return;
    this.stopping = true;
    clearInterval(this.ticker);
    this.recovery.stop();
    this.relay?.stop();
    for (const waiter of [...this.waiters]) waiter();
    for (const gen of [...this.sessions.keys()]) this.#endSession(gen, 'node-stopped');
    for (const link of this.links.values()) link.close('node-stopped');
    for (const set of this.attempts.values()) for (const link of [...set]) link.close('node-stopped');
    for (const invite of this.invites.values()) invite.link.close('node-stopped');
    await this.server.close();
    stopRtc();
    this.emit('stopped');
  }

  // ---------------------------------------------------------------- evidence

  #record(kind, fields) {
    const event = { n: this.n + 1, at: this.now(), kind, ...fields };
    this.store.appendEvidence(event);
    this.#apply(event);
    this.emit('event', event);
    return event;
  }

  /** Derived state is rebuilt from the same events on restart. */
  #apply(event) {
    if (event.artifact !== undefined) {
      const { artifact, ...facts } = event;
      event = { ...facts, ...knownArtifact(artifact) };
    }
    this.n = Math.max(this.n, event.n);
    this.evidence.push(event);
    updateHistory(this.connectionHistory, event);
    const { kind, change } = event;
    const entry = this.incoming.get(change);
    if (kind === 'arrived' && !event.dup && !entry) {
      this.incoming.set(change, { status: 'unread', session: null, order: event.n, arrivedAt: event.at, arrivedRef: event.n, history: [] });
    } else if (entry && (kind === 'read' || kind === 'returned' || kind === 'applied' || kind === 'skipped')) {
      entry.history.push({ stage: kind, session: event.session ?? null, at: event.at, ref: event.n, ...(event.reason ? { reason: event.reason } : {}), ...artifactOf(event.artifact) });
      if (kind === 'read') Object.assign(entry, { status: 'read', session: event.session });
      else if (kind === 'returned') Object.assign(entry, { status: 'unread', session: null });
      else if (entry.status !== 'applied') Object.assign(entry, { status: kind, session: event.session });
    } else if (kind === 'receipt') {
      const stages = this.receipts.get(change) ?? new Set();
      stages.add(event.stage);
      this.receipts.set(change, stages);
    } else if (kind === 'session-start') {
      this.openSessions.add(event.session);
    } else if (kind === 'session-end') {
      this.openSessions.delete(event.session);
    }
  }

  #view() {
    const links = new Map();
    for (const peer of this.peers.values()) links.set(peer.id, this.#linkNow(peer.id));
    // A forgotten peer's changes stay on disk and come back if it is paired again.
    const changes = new Map([...this.changes].filter(([, change]) => this.peers.has(change.peer)));
    const legacyPeers = new Set([...this.links].filter(([, link]) => link.tasks === false).map(([id]) => id));
    return { self: this.self, peers: this.peers, changes, evidence: this.evidence, links, legacyPeers, now: this.now() };
  }

  /** Agents see only changes from peers that are still paired. */
  #fromPaired(id) {
    return this.peers.has(this.changes.get(id)?.peer);
  }

  // ---------------------------------------------------------------- control

  #openControl(role, features) {
    if (role === 'agent') {
      const session = this.#startSession();
      return { role, session, taskAware: supportsTasks(features?.tasks), hello: { role, session, node: this.self.label, tasks: 1 } };
    }
    return { role, hello: { role, node: this.self.label } };
  }

  async #call(context, method, params) {
    const allowed = context.role === 'admin' ? ADMIN_METHODS : AGENT_METHODS;
    if (!allowed.has(method)) throw new ControlError('forbidden', `"${method}" is not available to ${context.role} connections.`);
    switch (method) {
      case 'invite': return this.invite();
      case 'pair-key': return this.self.sign;
      case 'cancel-invite': {
        const pending = this.invites.get(params.nonce);
        if (pending) {
          this.invites.delete(params.nonce);
          pending.link.close('cancelled');
        }
        return { cancelled: Boolean(pending) };
      }
      case 'accept': {
        if (params.localKey !== undefined && params.localKey !== this.self.sign) throw new CodeError('Pairing identity changed. Start again.');
        return this.accept(params.code);
      }
      case 'connect': return this.connect(params.peer);
      case 'forget': return this.forget(params.peer);
      case 'peers': return this.peerList();
      case 'doctor': return this.diagnose();
      case 'stop': setTimeout(() => this.stop(), 10); return { stopping: true };
      case 'status': return this.status(context.session ?? null);
      case 'delivery': return judge(this.#view(), { peer: this.#optionalPeer(params.peer), id: params.id ?? null });
      case 'why': return whyNotApplied(this.#view(), { peer: this.#peerByLabel(params.peer).id, since: params.since ?? 'all' });
      case 'attempts': return this.attemptReport(params.ids);
      case 'task-attempts': return this.taskAttempts(params.id);
      case 'thread': return threadReport(this.#view(), this.incoming, params.id, params.offset, context.session);
      case 'retry': return this.agentRetry(context.session ?? null, params.id);
      case 'send': return this.agentSend(context.session, params);
      case 'inbox': return this.agentInbox(context.session, params, context.taskAware);
      case 'apply': return this.agentOutcome(context.session, params, 'applied');
      case 'skip': return this.agentOutcome(context.session, params, 'skipped');
      case 'checkpoint': return this.agentCheckpoint(context.session);
      case 'wait': return this.agentWait(context.session, params);
      default: throw new ControlError('forbidden', `Unknown method "${method}".`);
    }
  }

  #peerByLabel(label) {
    for (const peer of this.peers.values()) if (peer.label === label) return peer;
    throw new ControlError('unknown-peer', `No paired peer is called "${label}".`);
  }

  #optionalPeer(label) {
    return label === undefined || label === null ? null : this.#peerByLabel(label).id;
  }

  // ---------------------------------------------------------------- pairing

  async invite() {
    const turn = await this.#turnServers();
    const link = this.#link('offer', INVITE_TTL_MS, turn);
    const desc = await link.createOffer();
    const n = randomId(12);
    const secret = randomId(32);
    this.invites.set(n, { secret, link, at: this.now() });
    link.once('close', () => this.invites.get(n)?.link === link && this.invites.delete(n));
    const code = encodeCode(this.identity, { v: 1, k: 'invite', n, node: this.self, secret, at: this.now(), desc });
    return { code, node: this.self.label, expiresInMinutes: INVITE_TTL_MS / 60000, ...this.#turnNote(turn) };
  }

  async accept(code) {
    const decoded = decodeCode(code);
    switch (decoded.payload.k) {
      case 'invite': {
        const invite = readInvite(decoded, this.now());
        const turn = await this.#turnServers();
        const known = this.peers.has(invite.node.id);
        const peer = this.#addPeer(invite.node);
        const link = this.#newLink(peer, 'answer', INVITE_TTL_MS, turn, true);
        let answer;
        try {
          answer = await link.createAnswer(invite.desc);
        } catch {
          link.close('answer-failed');
          // Undo only a pairing that this attempt made.
          if (!known && this.peers.get(peer.id) === peer) this.#removePeer(peer);
          throw new CodeError('Could not answer this invite. Ask for a new one.');
        }
        const reply = { v: 1, k: 'reply', n: invite.nonce, node: this.self, desc: answer, at: this.now() };
        reply.mac = replyMac(invite.secret, reply);
        return { kind: 'reply', code: encodeCode(this.identity, reply), peer: peer.label, safety: safetyNumber(this.self.sign, peer.sign), ...this.#turnNote(turn) };
      }
      case 'reply': {
        const { node, invite, desc } = readReply(decoded, this.invites, this.now());
        const peer = this.#addPeer(node);
        this.invites.delete(String(decoded.payload.n));
        this.#track(peer, invite.link);
        this.#setAnswer(invite.link, desc);
        return { kind: 'paired', peer: peer.label, safety: safetyNumber(this.self.sign, peer.sign) };
      }
      case 'offer': {
        const offer = readSigned(decoded, 'offer', this.peers, this.self.id, this.now());
        this.#nonce(offer.nonce);
        const reply = await this.#answerOffer(offer.peer, offer.nonce, offer.desc, 'manual');
        return { kind: 'answer', code: encodeCode(this.identity, reply), peer: offer.peer.label };
      }
      case 'answer': {
        const answer = readSigned(decoded, 'answer', this.peers, this.self.id, this.now());
        if (!answer.re || !this.offers.has(answer.re)) throw new CodeError('This answer does not match an open offer from this node; it may have expired.');
        this.#acceptAnswer(answer.peer, answer.re, answer.desc);
        return { kind: 'connecting', peer: answer.peer.label };
      }
      default:
        throw new CodeError('Unknown code.');
    }
  }

  async connect(label) {
    const peer = this.#peerByLabel(label);
    const turn = await this.#turnServers(peer);
    const link = this.#newLink(peer, 'offer', OFFER_TTL_MS, turn);
    const n = randomId(12);
    this.offers.set(n, { peerId: peer.id, link, at: this.now(), via: 'manual' });
    let desc;
    try {
      desc = await link.createOffer();
    } catch {
      link.close('offer-failed');
      throw new CodeError('Could not prepare the connection. Try again.');
    }
    const code = encodeCode(this.identity, { v: 1, k: 'offer', from: this.self.id, to: peer.id, n, at: this.now(), desc });
    return { code, peer: peer.label, expiresInMinutes: OFFER_TTL_MS / 60000, ...this.#turnNote(turn) };
  }

  #addPeer(node) {
    if (node.id === this.self.id) throw new CodeError('This code was made by this node itself.');
    const known = this.peers.get(node.id);
    if (known) {
      // The same node pairing again, after an interrupted pairing for example:
      // a new connection attempt, not a second peer.
      if (known.sign === node.sign && known.seal === node.seal && known.label === node.label) return known;
      throw new CodeError(`Already paired with "${known.label}".`);
    }
    if (node.label === this.self.label) throw new CodeError(`The other node is also called "${node.label}". One of you needs a different label.`);
    for (const peer of this.peers.values()) {
      if (peer.label === node.label) throw new CodeError(`A different peer is already called "${node.label}".`);
    }
    if (this.#labelTaken(node.label, node.id)) {
      throw new CodeError(`This node keeps changes from a different node that was also called "${node.label}" and was forgotten. `
        + 'Change IDs carry the sender\'s label, so the new node\'s changes would be taken for those. '
        + 'The other node needs another label: it has to be set up again with "crowstamp init --label <name>" in a new home.');
    }
    const peer = { id: node.id, label: node.label, sign: node.sign, seal: node.seal, pairedAt: new Date(this.now()).toISOString() };
    this.peers.set(peer.id, peer);
    this.store.savePeers([...this.peers.values()]);
    this.#record('paired', { peer: peer.id });
    return peer;
  }

  /** Whether changes received from another node, now forgotten, use this label in their IDs. */
  #labelTaken(label, id) {
    const prefix = `${label}#`;
    for (const change of this.changes.values()) {
      if (change.dir === 'in' && change.peer !== id && change.id.startsWith(prefix)) return true;
    }
    return false;
  }

  #removePeer(peer) {
    this.peers.delete(peer.id);
    this.orderRetries.delete(peer.id);
    this.recovery.cancel(peer.id, true);
    this.store.savePeers([...this.peers.values()]);
    this.#record('unpaired', { peer: peer.id });
  }

  /** Unpair: the peer's keys, link and attempts go; its changes and evidence stay on disk. */
  forget(label) {
    const peer = this.#peerByLabel(label);
    this.#removePeer(peer);
    for (const [nonce, offer] of this.offers) if (offer.peerId === peer.id) this.offers.delete(nonce);
    for (const link of [...(this.attempts.get(peer.id) ?? [])]) link.close('forgotten');
    this.attempts.delete(peer.id);
    this.links.get(peer.id)?.close('forgotten');
    return { peer: peer.label, forgotten: true };
  }

  peerList() {
    return [...this.peers.values()].map(peer => ({
      name: peer.label,
      link: this.#linkNow(peer.id),
      frameOrder: this.links.has(peer.id) ? Boolean(this.links.get(peer.id).order) : null,
      tasks: this.links.get(peer.id)?.tasks ?? null,
      safety: safetyNumber(this.self.sign, peer.sign),
      session: this.#peerSession(peer.id)
    }));
  }

  /**
   * The link to a peer as people and agents see it: the open link, or down.
   * When no link is open but a new one has its channel up, its DTLS
   * fingerprint checked and this node's hello sent, and it waits for the
   * peer's hello, the link is still down (nothing but the hello goes out on
   * it) and is marked waiting: 'peer-hello', so that it does not read as the
   * peer being offline. An open link is shown alone, even while a newer one
   * waits behind it.
   */
  #linkNow(peerId) {
    const link = this.links.get(peerId);
    if (link) return { gen: link.gen, state: link.state };
    const attempts = this.attempts.get(peerId);
    if (!attempts?.size && this.orderRetries.get(peerId) === 0) return { gen: null, state: 'down', paused: 'frame-order' };
    const waiting = [...(attempts ?? [])].some(attempt => attempt.channelOpen && attempt.state === 'connecting');
    return waiting ? { gen: null, state: 'down', waiting: 'peer-hello' } : { gen: null, state: 'down' };
  }

  /** An admin snapshot of the running configuration. Never returns the relay URL or peer keys. */
  async diagnose() {
    const relay = await probeRelay(this.config.relay);
    const peers = [...this.peers.values()].map(({ id, label }) => {
      const link = this.#linkNow(id);
      const nextRetryAt = this.recovery.waiting(id);
      const connecting = this.attempts.get(id)?.size || this.preparing.has(id);
      const state = link.state === 'open' ? 'open' : link.paused ? 'paused' : link.waiting ? 'waiting-for-hello'
        : connecting ? 'connecting' : nextRetryAt !== null ? 'backoff' : 'down';
      const past = this.connectionHistory.get(id);
      return {
        name: label, state, frameOrder: this.links.has(id) ? Boolean(this.links.get(id).order) : null,
        lastConnectedAt: past?.lastConnectedAt ?? null, lastFailure: past?.lastFailure ?? null,
        lastRelayAttemptAt: past?.lastRelayAttemptAt ?? null, nextRetryAt
      };
    });
    return { version: VERSION, node: this.self.label, relay, peers };
  }

  #peerSession(peerId) {
    let latest = null;
    for (const event of this.evidence) {
      if (event.kind === 'peer-session' && event.peer === peerId && (!latest || event.session >= latest.session)) latest = event;
    }
    if (!latest) return null;
    return { gen: latest.session, active: latest.event === 'end' ? false : latest.event === 'hello' ? Boolean(latest.active) : true };
  }

  // ---------------------------------------------------------------- links

  #nextGen(peerId) {
    this.state.linkGen[peerId] = (this.state.linkGen[peerId] ?? 0) + 1;
    this.store.saveState(this.state);
    return this.state.linkGen[peerId];
  }

  /**
   * TURN servers for a connection about to be made; none unless a person
   * turned TURN on. Asking takes a moment, so what the caller knew before may
   * no longer hold: this throws if the node is stopping or the peer is gone.
   */
  async #turnServers(peer = null) {
    if (!this.turn) return [];
    const servers = await this.turn.servers();
    if (this.stopping) throw new CodeError('This node is stopping.');
    if (peer && this.peers.get(peer.id) !== peer) throw new CodeError(`"${peer.label}" is no longer paired.`);
    return servers;
  }

  /** Tells the person whether a code they are about to send has a TURN address in reach. */
  #turnNote(servers) {
    return this.turn ? { turn: servers.length ? 'ready' : 'unavailable' } : {};
  }

  /** A link that says this node's hello itself, once, when its channel is open. */
  #link(role, timeoutMs, turn = [], patient = false) {
    const link = new Link({
      gen: 0,
      iceServers: [...(this.config.stun ?? []), ...turn],
      connectTimeoutMs: timeoutMs,
      patient,
      ...(this.helloTimeoutMs ? { helloTimeoutMs: this.helloTimeoutMs } : {}),
      hello: () => this.#hello()
    });
    link.role = role;
    return link;
  }

  /** What this node tells a peer on every new link: its latest agent session and whether one is active. */
  #hello() {
    const latest = Math.max(0, ...this.sessions.keys());
    return { t: 'hello', order: 1, tasks: 1, session: latest || this.state.sessionGen || null, active: this.sessions.size > 0, at: this.now() };
  }

  #newLink(peer, role, timeoutMs, turn = [], patient = false) {
    const link = this.#link(role, timeoutMs, turn, patient);
    this.#track(peer, link);
    return link;
  }

  #track(peer, link) {
    this.recovery.cancel(peer.id);
    const set = this.attempts.get(peer.id) ?? new Set();
    set.add(link);
    this.attempts.set(peer.id, set);
    // These run inside WebRTC callbacks, where a throw would be lost: it becomes evidence instead.
    const guard = (place, handler) => (...args) => {
      try {
        handler(...args);
      } catch (error) {
        this.#internalError(peer, link, place, error);
      }
    };
    link.on('open', guard('link-open', hello => this.#onOpen(peer, link, hello)));
    link.on('frame', guard('frame', frame => this.#onFrame(peer, link, frame)));
    link.on('bad-frame', guard('bad-frame', reason => this.#rejectFrame(peer, link, reason)));
    link.on('close', guard('link-close', (reason, wasOpen) => this.#onClose(peer, link, reason, wasOpen)));
  }

  /** Where it happened and a short code, never the message; a few per link, then only counted. */
  #internalError(peer, link, place, error) {
    link.errors = (link.errors ?? 0) + 1;
    try {
      if (link.errors <= 20) this.#record('internal-error', { peer: peer.id, link: link.gen || null, place, code: errorCode(error) });
    } catch {
      // Recording failed too (a full disk, say): there is nothing safe left to do here.
    }
  }

  /**
   * The link is open: its channel is open here, this node said hello on it,
   * and the peer's hello just arrived on it, so the peer takes frames on it.
   * Nothing went out on it before this but our hello. The sync and the resend
   * go first, before any live frame, all in this one call.
   */
  #onOpen(peer, link, hello) {
    if (this.stopping) return link.close('node-stopped');
    this.attempts.get(peer.id)?.delete(link);
    link.gen = this.#nextGen(peer.id);
    link.tasks = supportsTasks(hello?.tasks);
    link.openedAt = this.now();
    this.recovery.cancel(peer.id, !link.viaRelay);
    if (!link.viaRelay) this.orderRetries.delete(peer.id);
    const previous = this.links.get(peer.id);
    this.links.set(peer.id, link);
    this.#record('link-open', { peer: peer.id, link: link.gen, ordered: Boolean(link.order), via: link.viaRelay ? 'relay' : 'manual' });
    if (previous && previous !== link) previous.close('superseded');
    for (const other of [...(this.attempts.get(peer.id) ?? [])]) other.close('superseded');
    // Each step runs even if the one before failed: above all, queued changes must always go out again.
    const step = (place, run) => {
      try {
        run();
      } catch (error) {
        this.#internalError(peer, link, place, error);
      }
    };
    step('hello', () => {
      this.#record('peer-session', { peer: peer.id, session: isGen(hello?.session) ? hello.session : 0, event: 'hello', active: hello?.active === true, peerAt: peerTime(hello?.at) });
    });
    step('sync', () => this.#sendSync(peer, link));
    step('resend', () => this.#resend(peer, link));
  }

  #onClose(peer, link, reason, wasOpen) {
    this.attempts.get(peer.id)?.delete(link);
    for (const [nonce, offer] of this.offers) if (offer.link === link) this.offers.delete(nonce);
    const failedOrder = reason.startsWith('order-');
    if (wasOpen) this.#record('link-closed', {
      peer: peer.id, link: link.gen, reason,
      ...(failedOrder && link.order ? { expected: link.order.next, sent: link.order.sent, acked: link.order.acked } : {})
    });
    if (this.links.get(peer.id) === link) {
      this.links.delete(peer.id);
      if (this.now() - link.openedAt >= STABLE_MS) {
        this.orderRetries.delete(peer.id);
        this.recovery.cancel(peer.id, true);
      }
      if (failedOrder && this.relay && !this.orderRetries.has(peer.id)) this.orderRetries.set(peer.id, ORDER_RETRIES);
    }
    if (CANCELLED.has(reason) || this.stopping || this.peers.get(peer.id) !== peer) return;
    if (!wasOpen) this.#record('link-failed', { peer: peer.id, reason, via: link.viaRelay ? 'relay' : 'manual' });
    this.#scheduleRetry(peer);
  }

  #scheduleRetry(peer) {
    if (this.#needsLink(peer)) {
      const retry = this.recovery.schedule(peer.id, this.now(), () => this.#maintain(peer));
      this.#record('reconnect-scheduled', { peer: peer.id, ...retry });
    }
  }

  #maintainAll() {
    if (this.stopping) return;
    for (const peer of this.peers.values()) this.#maintain(peer);
    const cutoff = this.now() - 10 * 60 * 1000;
    for (const [nonce, at] of this.nonces) if (at < cutoff) this.nonces.delete(nonce);
  }

  /** With a relay, keep a link to every peer. Without one, people reconnect with codes. */
  #maintain(peer) {
    if (this.#needsLink(peer) && !this.preparing.has(peer.id)) this.#offerViaRelay(peer).catch(() => {});
  }

  #needsLink(peer) {
    if (!this.relay || this.stopping || this.peers.get(peer.id) !== peer || this.links.has(peer.id)) return false;
    if (this.orderRetries.get(peer.id) === 0 || this.recovery.waiting(peer.id) !== null) return false;
    return ![...(this.attempts.get(peer.id) ?? [])].some(link => link.state === 'connecting');
  }

  #beginRecovery(peer, role) {
    const left = this.orderRetries.get(peer.id);
    if (left === 0) return false;
    if (left !== undefined) {
      this.orderRetries.set(peer.id, left - 1);
      this.#record('order-retry', { peer: peer.id, remaining: left - 1 });
    }
    this.#record('reconnect-attempt', { peer: peer.id, role });
    return true;
  }

  async #offerViaRelay(peer) {
    let turn = [];
    if (this.turn) {
      this.preparing.add(peer.id);
      try {
        turn = await this.#turnServers(peer);
      } finally {
        this.preparing.delete(peer.id);
      }
      // The peer's own offer may have come in meanwhile.
      if (!this.#needsLink(peer)) return;
    }
    if (!this.#beginRecovery(peer, 'offer')) return;
    const link = this.#relayLink(peer, 'offer', turn);
    if (!link) return;
    const n = randomId(12);
    this.offers.set(n, { peerId: peer.id, link, at: this.now(), via: 'relay' });
    let desc;
    try {
      desc = await link.createOffer();
    } catch {
      link.close('offer-failed');
      return;
    }
    await this.#postSignal(peer, link, { v: 1, k: 'offer', from: this.self.id, to: peer.id, n, at: this.now(), desc });
  }

  #relayLink(peer, role, turn) {
    try {
      const link = this.#newLink(peer, role, RELAY_OFFER_TTL_MS, turn);
      link.viaRelay = true;
      return link;
    } catch {
      // Construction can fail before there is a link to emit a close event.
      this.#record('link-failed', { peer: peer.id, reason: 'connection-failed', via: 'relay' });
      this.#scheduleRetry(peer);
      return null;
    }
  }

  async #postSignal(peer, link, payload) {
    if (link.state !== 'connecting' || this.stopping) return;
    try {
      await this.relay.post(peer.id, this.#sealFor(peer, payload));
    } catch {
      // A relay can deliver the blob but lose its HTTP response. By the time
      // the POST times out, the peers may already have exchanged hellos.
      if (link.state === 'connecting') link.close('relay-unreachable');
    }
  }

  async #answerOffer(peer, nonce, desc, via) {
    if (via === 'relay' && !this.attempts.get(peer.id)?.size && this.orderRetries.get(peer.id) === 0) return null;
    const turn = await this.#turnServers(peer);
    if (via === 'relay') {
      if (this.stopping || this.peers.get(peer.id) !== peer) return null;
      const mine = [...this.offers.values()].filter(offer => offer.peerId === peer.id && offer.via === 'relay');
      // Do not compete with a manual attempt or a relay answer already in progress.
      if ((this.attempts.get(peer.id)?.size ?? 0) > mine.length) return null;
      if (mine.length) {
        // Both sides offered at once: the node with the smaller ID keeps its own offer.
        if (this.self.id < peer.id) return null;
        for (const offer of mine) offer.link.close('glare');
      } else if (!this.#beginRecovery(peer, 'answer')) return null;
    }
    // An answer that a person carries has to wait for them; one through the relay arrives at once.
    const link = via === 'relay' ? this.#relayLink(peer, 'answer', turn) : this.#newLink(peer, 'answer', OFFER_TTL_MS, turn, true);
    if (!link) return null;
    let answer;
    try {
      answer = await link.createAnswer(desc);
    } catch {
      link.close('answer-failed');
      if (via === 'relay') return null;
      throw new CodeError('Could not answer this offer. Ask for a new one.');
    }
    const reply = { v: 1, k: 'answer', from: this.self.id, to: peer.id, n: randomId(12), re: nonce, at: this.now(), desc: answer };
    if (via === 'relay') await this.#postSignal(peer, link, reply);
    return reply;
  }

  #acceptAnswer(peer, re, desc) {
    const offer = this.offers.get(re);
    if (!offer || offer.peerId !== peer.id || offer.link.state !== 'connecting') return;
    this.offers.delete(re);
    this.#setAnswer(offer.link, desc);
  }

  #setAnswer(link, desc) {
    try {
      link.acceptAnswer(desc);
    } catch {
      link.close('answer-failed');
      throw new CodeError('Could not use this answer. Try a new offer.');
    }
  }

  #nonce(nonce) {
    if (!nonce || this.nonces.has(nonce)) throw new CodeError('This code was already used.');
    this.nonces.set(nonce, this.now());
  }

  #sealFor(peer, payload) {
    const json = Buffer.from(JSON.stringify(payload));
    return seal(peer.seal, Buffer.from(JSON.stringify({ p: b64u(json), s: signBytes(this.identity, json) })));
  }

  async #onBlob(blob) {
    let payload;
    let peer;
    try {
      const inner = JSON.parse(openSealed(this.identity, blob));
      const json = unb64u(String(inner.p));
      payload = JSON.parse(json);
      peer = this.peers.get(String(payload.from));
      if (!peer || payload.to !== this.self.id || !verifyBytes(peer.sign, json, String(inner.s))) throw new Error('unverified');
    } catch {
      this.#ignoreRelay();
      return;
    }
    if (!Number.isFinite(payload.at) || Math.abs(this.now() - payload.at) > RELAY_OFFER_TTL_MS) return;
    try {
      this.#nonce(String(payload.n));
      if (payload.k === 'offer') await this.#answerOffer(peer, String(payload.n), checkDescription(payload.desc, 'offer'), 'relay');
      else if (payload.k === 'answer') this.#acceptAnswer(peer, String(payload.re), checkDescription(payload.desc, 'answer'));
    } catch {
      this.#ignoreRelay();
    }
  }

  #ignoreRelay() {
    this.relayIgnored += 1;
    this.emit('relay-ignored', this.relayIgnored);
  }

  // ---------------------------------------------------------------- frames

  /** Live frames go out only on an open link; whatever is missed is covered by the next sync. */
  #sendTo(peer, frame) {
    // A change can outlive its peer: after "forget" there is nobody to tell.
    const link = peer && this.links.get(peer.id);
    return link?.state === 'open' && link.send(frame);
  }

  #broadcast(frame) {
    for (const peer of this.peers.values()) this.#sendTo(peer, frame);
  }

  #receipt(peer, change, fields) {
    if (this.faults.has('drop-receipts')) return;
    this.#sendTo(peer, { t: 'receipt', id: change, at: this.now(), ...fields });
  }

  #onFrame(peer, link, frame) {
    if (this.links.get(peer.id) !== link) return;
    try {
      // The peer's hello on this link is taken by the link and comes with 'open'.
      switch (frame?.t) {
        case 'change': return this.#onChange(peer, link, frame);
        case 'receipt': return this.#onReceipt(peer, frame, 'live');
        case 'presence': return this.#onPresence(peer, frame);
        case 'checkpoint': return this.#onCheckpoint(peer, frame);
        case 'sync':
          for (const key of ['receipts', 'sessions', 'checkpoints']) {
            if (frame[key] !== undefined && (!Array.isArray(frame[key]) || frame[key].length > SYNC_CHUNK)) throw new FrameError('bad-sync');
          }
          // A malformed replay item cannot discard the unrelated items after it.
          for (const [key, accept] of [
            ['sessions', item => this.#onPresence(peer, item)],
            ['receipts', item => this.#onReceipt(peer, item, 'sync')],
            ['checkpoints', item => this.#onCheckpoint(peer, item)]
          ]) {
            for (const item of frame[key] ?? []) {
              try { accept(item); } catch (error) {
                if (!(error instanceof FrameError)) throw error;
                this.#rejectFrame(peer, link, error.code);
              }
            }
          }
          return;
        default:
          throw new FrameError('unknown-frame');
      }
    } catch (error) {
      this.#rejectFrame(peer, link, error instanceof FrameError ? error.code : 'invalid');
    }
  }

  /** A few rejections per link are evidence; past that they are only counted. */
  #rejectFrame(peer, link, reason) {
    link.rejected = (link.rejected ?? 0) + 1;
    if (link.rejected <= 20) this.#record('frame-rejected', { peer: peer.id, link: link.gen || null, reason });
  }

  #seen(predicate) {
    for (let i = this.evidence.length - 1; i >= 0; i -= 1) if (predicate(this.evidence[i])) return true;
    return false;
  }

  #onPresence(peer, item) {
    if (!isGen(item?.session) || !PRESENCE.has(item.event)) throw new FrameError('bad-presence');
    const ref = refOf(item.ref);
    if (this.#seen(event => event.kind === 'peer-session' && event.peer === peer.id && event.ref === ref)) return;
    this.#record('peer-session', { peer: peer.id, session: item.session, event: item.event, peerAt: peerTime(item.at), ref });
  }

  #onCheckpoint(peer, item) {
    if (!isGen(item?.session)) throw new FrameError('bad-checkpoint');
    const ref = refOf(item.ref);
    if (this.#seen(event => event.kind === 'peer-checkpoint' && event.peer === peer.id && event.ref === ref)) return;
    const mine = id => this.changes.get(id)?.dir === 'out' && this.changes.get(id).peer === peer.id;
    this.#record('peer-checkpoint', {
      peer: peer.id,
      session: item.session,
      unread: ids(item.unread).filter(mine),
      unhandled: ids(item.unhandled).filter(mine),
      peerAt: peerTime(item.at),
      ref
    });
  }

  #onChange(peer, link, frame) {
    const { id, seq, kind, text, refs = [], at } = frame;
    if (typeof id !== 'string' || !CHANGE_ID.test(id) || id !== `${peer.label}#${seq}`) throw new FrameError('bad-change-id');
    if (typeof kind !== 'string' || !KIND.test(kind)) throw new FrameError('bad-kind');
    if (typeof text !== 'string' || !text.length || text.length > MAX_TEXT) throw new FrameError('bad-text');
    const references = ids(refs, MAX_REFS);
    const stored = this.changes.get(id);
    if (stored) {
      // A duplicate only if this peer sent it before. The same ID stored for
      // another node, or for one of ours, is not this change: no receipt for it.
      if (stored.dir !== 'in' || stored.peer !== peer.id) throw new FrameError('change-id-taken');
      if (!this.incoming.has(id)) {
        // The previous append of the arrival event failed in this process.
        const event = this.#recordArrival(stored, link.gen);
        this.#receipt(peer, id, { stage: 'arrived', link: link.gen, at: event.at, ref: event.n });
        for (const wake of [...this.waiters]) wake();
        return;
      }
      const event = this.#record('arrived', { change: id, peer: peer.id, link: link.gen, dup: true });
      this.#receipt(peer, id, { stage: 'arrived', link: link.gen, dup: true, at: event.at, ref: event.n });
      return;
    }
    const change = { id, dir: 'in', peer: peer.id, seq, kind, text, refs: references, at: Number.isFinite(at) ? at : null, received: this.now() };
    Object.assign(change, taskMetadata(this.changes, { ...change, task: frame.task, retryOf: frame.retryOf, replyTo: frame.replyTo }));
    this.store.appendChange(change);
    this.changes.set(id, change);
    const arrival = this.#recordArrival(change, link.gen);
    this.#receipt(peer, id, { stage: 'arrived', link: link.gen, at: arrival.at, ref: arrival.n });
    for (const wake of [...this.waiters]) wake();
  }

  #recordArrival({ id, peer, refs }, link) {
    const arrival = this.#record('arrived', { change: id, peer, link, dup: false });
    for (const ref of refs ?? []) {
      const target = this.changes.get(ref);
      if (target?.dir === 'out' && target.peer === peer) this.#record('answered', { change: ref, peer, by: id });
    }
    return arrival;
  }

  #onReceipt(peer, receipt, via) {
    const { id, stage } = receipt ?? {};
    const change = this.changes.get(id);
    if (!change || change.dir !== 'out' || change.peer !== peer.id || !STAGES.has(stage)) throw new FrameError('bad-receipt');
    const session = isGen(receipt.session) ? receipt.session : null;
    const reason = typeof receipt.reason === 'string' && REASON.test(receipt.reason) ? receipt.reason : null;
    const peerAt = peerTime(receipt.at);
    const dup = receipt.dup === true;
    const ref = refOf(receipt.ref);
    // The same fact comes live and again in every later sync: keep it once,
    // matched by the number the peer gave it in its own evidence log.
    if (this.#seen(event => event.kind === 'receipt' && event.peer === peer.id && event.ref === ref)) return;
    if (stage === 'arrived' && !dup && this.#seen(event => event.kind === 'receipt' && event.change === id && event.stage === 'arrived' && !event.dup)) return;
    this.#record('receipt', {
      change: id,
      peer: peer.id,
      stage,
      ...(stage === 'applied' ? knownArtifact(receipt.artifact) : {}),
      link: isGen(receipt.link) ? receipt.link : null,
      session,
      dup,
      reason,
      via,
      peerAt,
      ref
    });
  }

  /** Everything the peer should know about its changes and our agent sessions, again, on every new link. */
  #sendSync(peer, link) {
    if (this.faults.has('drop-receipts')) return;
    if (this.faults.has('fail-sync')) throw new Error('simulated failure');
    const receipts = [];
    for (const [id, entry] of this.incoming) {
      if (this.changes.get(id)?.peer !== peer.id) continue;
      receipts.push({ id, stage: 'arrived', at: entry.arrivedAt, ref: entry.arrivedRef });
      for (const step of entry.history) receipts.push({ id, ...step });
    }
    const sessions = [];
    const checkpoints = [];
    for (const event of this.evidence) {
      if (event.kind === 'session-start') sessions.push({ session: event.session, event: 'start', at: event.at, ref: event.n });
      else if (event.kind === 'session-end') sessions.push({ session: event.session, event: 'end', at: event.at, ref: event.n });
      else if (event.kind === 'inbox') sessions.push({ session: event.session, event: 'inbox', at: event.at, ref: event.n });
      else if (event.kind === 'checkpoint') {
        const from = item => this.changes.get(item)?.peer === peer.id;
        checkpoints.push({ session: event.session, unread: event.unread.filter(from), unhandled: event.unhandled.filter(from), at: event.at, ref: event.n });
      }
    }
    for (const frame of syncFrames({ sessions, receipts, checkpoints })) link.send(frame);
  }

  #resend(peer, link) {
    const outgoing = [...this.changes.values()]
      .filter(change => change.dir === 'out' && change.peer === peer.id && !this.receipts.has(change.id))
      .sort((a, b) => a.seq - b.seq);
    for (const change of outgoing) {
      // A legacy inbox would see a retry as a fresh request without its warning.
      if ((change.retryOf || change.replyTo) && !link.tasks) continue;
      if (!link.send(changeFrame(change))) break;
      this.#recordSent(change, link);
    }
  }

  // ---------------------------------------------------------------- sessions

  #startSession() {
    this.state.sessionGen += 1;
    this.store.saveState(this.state);
    const gen = this.state.sessionGen;
    this.sessions.set(gen, { gen, startedAt: this.now() });
    const event = this.#record('session-start', { session: gen });
    this.#broadcast({ t: 'presence', session: gen, event: 'start', at: event.at, ref: event.n });
    return gen;
  }

  #endSession(gen, reason) {
    for (const [id, entry] of this.incoming) {
      if (entry.status === 'read' && entry.session === gen) {
        const event = this.#record('returned', { change: id, session: gen });
        this.#receipt(this.peers.get(this.changes.get(id)?.peer), id, { stage: 'returned', session: gen, at: event.at, ref: event.n });
      }
    }
    this.sessions.delete(gen);
    const event = this.#record('session-end', { session: gen, reason });
    this.#broadcast({ t: 'presence', session: gen, event: 'end', at: event.at, ref: event.n });
  }

  #recordSent(change, link) {
    this.#record('sent', { change: change.id, peer: change.peer, link: link.gen,
      ...(change.task && link.tasks === false && { legacyTask: true }) });
  }

  // ---------------------------------------------------------------- agent API

  agentRetry(session, id) {
    const root = taskFor(this.#view().changes, id);
    const previous = this.changes.get(id);
    if (root.dir !== 'out' || previous.kind !== 'task') throw new ControlError('invalid', 'Retry a task request you sent.');
    if (this.#seen(event => event.kind === 'sent' && event.change === root.id && event.legacyTask)) {
      throw new ControlError('invalid', 'The original went to an older peer as a plain message. Check its result before starting a new task on upgraded nodes.');
    }
    const waiting = attemptsOf(this.changes, root).find(c => !this.receipts.has(c.id));
    if (waiting) {
      throw new ControlError('invalid', `${waiting.id} has no arrival receipt yet. It is kept for automatic resend on reconnect. Check delivery before requesting more work.`);
    }
    return this.agentSend(session, {
      to: this.peers.get(root.peer).label, kind: 'task', text: root.text, refs: [id]
    }, previous);
  }

  agentSend(session, { to, text, kind, refs = [], replyTo }, retry = null) {
    const peer = this.#peerByLabel(to);
    if (kind === undefined) kind = replyTo !== undefined ? 'answer' : 'note';
    if (typeof text !== 'string' || !text.length || text.length > MAX_TEXT) throw new ControlError('invalid', `text must be 1-${MAX_TEXT} characters.`);
    if (typeof kind !== 'string' || !KIND.test(kind)) throw new ControlError('invalid', 'kind must be a short lowercase word such as note, task or question.');
    if (!Array.isArray(refs) || refs.length > MAX_REFS || !refs.every(ref => typeof ref === 'string' && this.changes.has(ref))) {
      throw new ControlError('invalid', `refs must list up to ${MAX_REFS} IDs of changes this node has seen.`);
    }
    const seq = this.state.seq + 1;
    const id = `${this.self.label}#${seq}`;
    if (!CHANGE_ID.test(id)) throw new ControlError('invalid', 'The change ID limit has been reached.');
    const change = { id, dir: 'out', peer: peer.id, seq, kind, text, refs: [...new Set(refs)], at: this.now() };
    if (replyTo !== undefined) {
      if (kind !== 'answer' || typeof replyTo !== 'string' || !CHANGE_ID.test(replyTo)) {
        throw new ControlError('invalid', 'Use replyTo with an answer and a received task message ID.');
      }
      if (!change.refs.includes(replyTo)) change.refs.push(replyTo);
      if (change.refs.length > MAX_REFS) throw new ControlError('invalid', 'Too many references including replyTo.');
      change.task = taskFor(this.changes, replyTo).id;
      change.replyTo = replyTo;
    } else if (kind === 'task') {
      change.task = retry?.task ?? id;
      if (retry) change.retryOf = retry.id;
    }
    const fields = taskMetadata(this.changes, change);
    const link = this.links.get(peer.id);
    if ((change.retryOf || change.replyTo) && link?.tasks === false) {
      throw new ControlError('invalid', 'This peer needs Crowstamp 0.5.0 or later for task replies and retries.');
    }
    this.state.seq = seq;
    this.store.saveState(this.state);
    this.store.appendChange(change);
    this.changes.set(id, change);
    this.#record('queued', { change: id, peer: peer.id, session });
    if (link?.state === 'open' && link.send(changeFrame(change))) {
      this.#recordSent(change, link);
      return { id, ...fields, to: peer.label, state: 'sent', link: link.gen,
        ...(change.task && link.tasks === false ? { warning: 'This peer receives plain messages. Upgrade both nodes before relying on task metadata.' } : {}) };
    }
    if (this.#linkNow(peer.id).waiting) {
      return { id, ...fields, to: peer.label, state: 'queued', waiting: 'peer-hello', note: `The link to ${peer.label} is opening: it is up and waits for ${peer.label}'s node to say it is ready. The change is kept and sent as soon as it does.` };
    }
    return { id, ...fields, to: peer.label, state: 'queued', note: `${peer.label} is not connected now. The change is kept and sent when the link is back.` };
  }

  agentInbox(session, { limit = 20 } = {}, taskAware = true) {
    const max = Math.min(Math.max(Number.isInteger(limit) ? limit : 20, 1), 50);
    const unread = [...this.incoming].filter(([id, entry]) => entry.status === 'unread' && this.#fromPaired(id)).sort((a, b) => a[1].order - b[1].order);
    const taken = unread.slice(0, max).map(([id]) => this.changes.get(id));
    const resumed = id => this.incoming.get(id).history.some(e => e.stage === 'returned');
    if (!taskAware && taken.some(c => c.retryOf || resumed(c.id))) {
      throw new ControlError('invalid', 'Restart the MCP client with Crowstamp 0.5.0 or later to read retries or reopened work. The inbox is unchanged.');
    }
    const held = new Map();
    for (const [id, entry] of this.incoming) {
      if (entry.status !== 'read' || entry.session === session) continue;
      const change = this.changes.get(id);
      if (!change?.task || change.kind !== 'task') continue;
      const ids = held.get(change.task) ?? [];
      ids.push(id);
      held.set(change.task, ids);
    }
    for (const change of taken) {
      const event = this.#record('read', { change: change.id, session });
      this.#receipt(this.peers.get(change.peer), change.id, { stage: 'read', session, at: event.at, ref: event.n });
    }
    const event = this.#record('inbox', { session, taken: taken.length });
    this.#broadcast({ t: 'presence', session, event: 'inbox', at: event.at, ref: event.n });
    const takenIds = new Set(taken.map(change => change.id));
    const open = [...this.incoming]
      .filter(([id, entry]) => entry.status === 'read' && entry.session === session && !takenIds.has(id) && this.#fromPaired(id))
      .map(([id]) => id);
    return {
      changes: taken.map(change => ({
        id: change.id,
        from: this.peers.get(change.peer)?.label ?? '?',
        kind: change.kind,
        refs: change.refs,
        ...taskFields(change),
        resumed: resumed(change.id),
        ...(change.kind === 'task' && held.has(change.task) && { heldByOtherSession: held.get(change.task) }),
        sentAt: change.at ? new Date(change.at).toISOString() : null,
        text: change.text
      })),
      stillOpen: open,
      remaining: unread.length - taken.length
    };
  }

  agentOutcome(session, { id, reason, artifact }, outcome) {
    const change = this.changes.get(id);
    if (!change || change.dir !== 'in' || !this.#fromPaired(id)) throw new ControlError('unknown-change', `No received change has the ID "${id}".`);
    if (outcome === 'skipped' && (typeof reason !== 'string' || !REASON.test(reason))) {
      throw new ControlError('invalid', 'reason must be a short lowercase word such as duplicate, not-relevant or superseded.');
    }
    const entry = this.incoming.get(id);
    if (!entry || entry.status === 'unread' || entry.session !== session) {
      throw new ControlError('invalid', 'Read the change through inbox in this session before reporting an outcome.');
    }
    const before = entry.status;
    const extra = outcome === 'skipped' ? { reason } : artifactOf(artifact);
    const event = this.#record(outcome, { change: id, session, ...extra });
    this.#receipt(this.peers.get(change.peer), id, { stage: outcome, session, ...extra, at: event.at, ref: event.n });
    const result = { id, [outcome]: true };
    if (before === 'applied' || before === 'skipped') result.warning = `This change was already ${before}. The sender will see it handled more than once.`;
    return result;
  }

  agentCheckpoint(session) {
    const unread = [];
    const unhandled = [];
    for (const [id, entry] of this.incoming) {
      if (!this.#fromPaired(id)) continue;
      if (entry.status === 'unread') unread.push(id);
      else if (entry.status === 'read' && entry.session === session) unhandled.push(id);
    }
    const event = this.#record('checkpoint', { session, unread, unhandled });
    for (const peer of this.peers.values()) {
      const from = id => this.changes.get(id)?.peer === peer.id;
      this.#sendTo(peer, checkpointFrame({ session, unread: unread.filter(from), unhandled: unhandled.filter(from), at: event.at, ref: event.n }));
    }
    const ok = !unread.length && !unhandled.length;
    return {
      ok,
      unread: unread.length,
      unhandled: unhandled.length,
      message: ok
        ? 'Every received change is applied or skipped.'
        : `Recorded, but ${unread.length} change(s) are unread and ${unhandled.length} read change(s) are neither applied nor skipped. The senders will see this.`
    };
  }

  agentWait(session, { seconds = 30 } = {}) {
    const limit = Math.min(Math.max(Number(seconds) || 30, 1), 120);
    const count = () => this.#unreadCount();
    if (count()) return { unread: count(), waitedSeconds: 0 };
    const started = this.now();
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve({ unread: count(), waitedSeconds: Math.round((this.now() - started) / 1000) });
      };
      const timer = setTimeout(done, limit * 1000);
      this.waiters.add(done);
    });
  }

  #unreadCount() {
    let count = 0;
    for (const [id, entry] of this.incoming) if (entry.status === 'unread' && this.#fromPaired(id)) count += 1;
    return count;
  }

  /** For "crowstamp result": what is known here about the changes an operator lists. Reads only. */
  attemptReport(list) {
    if (!Array.isArray(list) || !list.length || list.length > MAX_ATTEMPTS || !list.every(id => typeof id === 'string' && CHANGE_ID.test(id))) {
      throw new ControlError('invalid', `List 1-${MAX_ATTEMPTS} IDs of changes this node sent.`);
    }
    return attemptFacts(this.#view(), [...new Set(list)]);
  }

  taskAttempts(id) {
    const view = this.#view();
    const root = taskFor(view.changes, id);
    if (root.dir !== 'out') throw new ControlError('invalid', 'Check a task from the sending node.');
    const ids = attemptsOf(view.changes, root).map(attempt => attempt.id);
    return { ...attemptFacts(view, ids), operation: root.id };
  }

  status(session = null) {
    const report = judge(this.#view(), {});
    const unread = this.#unreadCount();
    return {
      node: this.self.label,
      session,
      agentSessions: this.sessions.size,
      relay: Boolean(this.config.relay),
      relayIgnored: this.relayIgnored,
      stun: (this.config.stun ?? []).length > 0,
      turn: Boolean(this.config.turn),
      peers: this.peerList().map(({ safety, ...peer }) => peer),
      inbox: { unread },
      sent: report.counts
    };
  }
}

// Compatibility with the Raven library API.
export { CrowstampNode as RavenNode };
