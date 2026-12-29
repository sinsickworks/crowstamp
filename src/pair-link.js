// The bu-ble dev channel routes just one opaque offer and its answer.
// A link contains a secret. Only the two setup processes see it. The nodes
// themselves still accept the same signed codes as in manual pairing.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { decodeCode, readInvite } from './codes.js';
import { b64u, KEY, randomId, safetyNumber, unb64u } from './identity.js';
import { connectControl } from './ipc.js';

export const LINK_TTL = 10 * 60_000;
const ROOM = /^[\w-]{16,64}$/;
const LINK = /^crowstamp:\/\/pair\/bu-ble\/([\w-]{16,64})#(\d{13})\.([\w-]{43})\.([\w-]{43})$/;
const unavailable = () => new Error('Private invitation unavailable, expired or already used. Start a new link or use manual codes.');
const validKey = text => typeof text === 'string' && KEY.test(text) && b64u(unb64u(text)) === text;

export function parseLink(text, now = Date.now()) {
  const match = typeof text === 'string' && LINK.exec(text.trim());
  if (!match || !validKey(match[3]) || !validKey(match[4])) throw new Error('Expected a private Crowstamp link.');
  const [, room, end, sign, secret] = match;
  if (+end <= now || +end > now + LINK_TTL + 60_000) throw unavailable();
  return { room, end: +end, sign, secret };
}

// Bind the answer to this particular offer, including for a repeated pairing.
function envelope({ room, end, sign, secret }) {
  const key = unb64u(secret);
  const aad = offer => Buffer.from(JSON.stringify(['crowstamp-link/1', room, end, sign, offer ?? null]));
  return {
    id: createHash('sha256').update(key).digest('base64url'),
    wrap(code, offer) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(aad(offer));
      return b64u(Buffer.concat([iv, cipher.update(code, 'utf8'), cipher.final(), cipher.getAuthTag()]));
    },
    unwrap(packet, offer) {
      try {
        if (typeof packet !== 'string' || !/^[\w-]{40,24576}$/.test(packet)) throw unavailable();
        const bytes = unb64u(packet);
        if (b64u(bytes) !== packet) throw unavailable();
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
        decipher.setAAD(aad(offer));
        decipher.setAuthTag(bytes.subarray(-16));
        return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8');
      } catch {
        throw new Error('Could not authenticate the pairing packet. Exchange a new link.');
      }
    }
  };
}

async function mint(request) {
  try {
    const response = await request('https://bu-ble.com/api/mint', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000)
    });
    if (response.ok) {
      const { roomId, ownerToken } = await response.json();
      if (typeof roomId === 'string' && ROOM.test(roomId) && validKey(ownerToken)) return { roomId, ownerToken };
    }
  } catch { /* Never forward service errors or URLs. */ }
  throw unavailable();
}

// One outstanding wait at a time. Install listeners before writing a frame,
// retain a matching answer while a person compares the safety number.
function channel(Socket, room, end, cancelled) {
  const socket = new Socket(`wss://bu-ble.com/ws?room=${room}`);
  let receive;
  let failed = false;
  const closed = Promise.withResolvers();
  const stop = () => {
    failed = true;
    closed.resolve();
    receive?.(null);
  };
  const expiry = setTimeout(stop, end - Date.now());
  cancelled?.catch(stop);
  socket.addEventListener('close', stop);
  socket.addEventListener('error', stop);
  socket.addEventListener('open', () => receive?.({ type: 'open' }));
  socket.addEventListener('message', event => {
    if (typeof event.data !== 'string' || event.data.length > 65536) return stop();
    let frame;
    try { frame = JSON.parse(event.data); } catch { return stop(); }
    if (!frame || ['room-error', 'dev-unavailable'].includes(frame.type)) return stop();
    receive?.(frame);
  });
  function send(data) {
    if (failed || socket.readyState !== 1 || Date.now() >= end) throw unavailable();
    socket.send(JSON.stringify(data));
  }
  const ping = setInterval(() => {
    try { send({ type: 'ping' }); } catch { stop(); }
  }, 25_000);
  function next(type, { id, timeout = 12_000, request } = {}) {
    if (failed) return Promise.reject(unavailable());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(stop, Math.min(timeout, end - Date.now()));
      receive = frame => {
        if (frame && (frame.type !== type || (id && frame.id !== id))) return;
        clearTimeout(timer);
        receive = null;
        if (frame && Date.now() < end) resolve(frame);
        else reject(unavailable());
      };
      if (request) {
        try { send(request); } catch { stop(); }
      }
    });
  }
  return {
    send, next, closed: closed.promise, alive: () => !failed && Date.now() < end,
    close() { clearTimeout(expiry); clearInterval(ping); stop(); socket.close(); }
  };
}

export async function pairViaLink({ home, role, ask, write, cancelled, admin, waitForLink, Socket = globalThis.WebSocket, request = fetch }) {
  if (role !== 'link' && role !== 'join') throw new Error('Choose link or join.');
  const host = role === 'link';
  const localKey = await admin(home, 'pair-key');
  if (!validKey(localKey)) throw new Error('Restart the node with this version of Crowstamp.');
  const before = new Map((await admin(home, 'peers')).map(p => [p.name, p.link.gen ?? 0]));
  const owner = host ? await mint(request) : null;
  const info = host
    ? { room: owner.roomId, end: Date.now() + LINK_TTL, sign: localKey, secret: randomId(32) }
    : parseLink(await ask('Paste the private Crowstamp link here: '));
  if (!host && info.sign === localKey) throw new Error('Use the link on the other machine.');
  const { id, wrap, unwrap } = envelope(info);
  const wire = channel(Socket, info.room, info.end, cancelled);
  const confirm = async sign => {
    write(`Safety number: ${safetyNumber(localKey, sign)}. Compare it with the other person over a trusted channel.`);
    const yes = await Promise.race([ask('Numbers match on both machines? Type yes to pair: '), wire.closed]);
    if (!wire.alive() || yes === undefined) throw unavailable();
    if (yes.trim().toLowerCase() !== 'yes') throw new Error('Pairing cancelled. If the other side confirmed, ask them to forget this peer.');
  };
  let paired;
  let pending;
  try {
    await wire.next('open');
    if (host) {
      const room = await wire.next('room-info', {
        request: { type: 'join', ...owner, peerId: randomBytes(16).toString('hex') }
      });
      if (room.role !== 'host' || room.roomId !== info.room) throw unavailable();
      await wire.next('dev-ready', { id, request: { type: 'dev-invite', id } });
      write('Share this one-use link privately. Paste it in setup on the other machine within 10 minutes. Keep this window open.');
      write(`crowstamp://pair/bu-ble/${info.room}#${info.end}.${localKey}.${info.secret}`);
      const { packet } = await wire.next('dev-offer', { id, timeout: LINK_TTL });
      const code = unwrap(packet);
      const invite = readInvite(decodeCode(code));
      write(`Pair with ${invite.node.label}?`);
      await confirm(invite.node.sign);
      paired = await admin(home, 'accept', { code, localKey });
      wire.send({ type: 'dev-answer', id, packet: wrap(paired.code, packet) });
    } else {
      const { code } = await admin(home, 'invite');
      const invite = readInvite(decodeCode(code));
      pending = invite.nonce;
      if (invite.node.sign !== localKey) throw unavailable();
      const packet = wrap(code);
      // Compare before accepting anything. Record a pending answer without
      // ever allowing a rejected promise to escape while stdin is active.
      const answer = wire.next('dev-answer', { id, timeout: LINK_TTL,
        request: { type: 'dev-offer', id, packet } }).catch(() => null);
      await confirm(info.sign);
      const response = await answer;
      if (!response || Date.now() >= info.end) throw unavailable();
      const reply = unwrap(response.packet, packet);
      const { payload } = decodeCode(reply);
      if (payload.k !== 'reply' || payload.n !== invite.nonce || payload.node?.sign !== info.sign) throw unavailable();
      paired = await admin(home, 'accept', { code: reply, localKey });
    }
  } finally {
    wire.close();
    if (pending && !paired) await admin(home, 'cancel-invite', { nonce: pending }).catch(() => {});
  }
  const { peer, safety } = paired;
  const link = await waitForLink(home, peer, 20, before.get(peer) ?? 0);
  return { peer, safety, link, verified: true };
}

/** A real, deliberately fixed note. Never open the other inbox or claim that an agent read it. */
export async function probe({ home, peer, timeout = 10_000 }) {
  const control = await connectControl(home, 'agent');
  try {
    const status = await control.call('status');
    if (!status.peers.some(item => item.name === peer && item.link.state === 'open')) {
      throw new Error('No open link to that peer. Check "crowstamp peers" before sending a test note.');
    }
    const { id } = await control.call('send', { to: peer, kind: 'note', text: 'Crowstamp connection test. No action required.' });
    const deadline = Date.now() + timeout;
    do {
      const report = await control.call('delivery', { id });
      if (report.deliveries[0]?.counts.arrived) return { peer, ok: true, id };
      await sleep(125);
    } while (Date.now() < deadline);
    return { peer, ok: false, id };
  } finally {
    control.close();
  }
}
