// One WebRTC connection to one peer: a single data channel, created reliable
// and ordered, carrying JSON frames. A new connection to the same peer is a new
// link with the next generation number.
//
// Each side sends one hello on the connection once its channel is open and its
// message handler is in place, and nothing else until the other side's hello
// has arrived on the same connection. Only then is the link "open" and send()
// takes frames. The other side's hello shows that its handler was in place
// before anything else is sent to it. Without that wait, a burst sent as soon
// as the channel opened has come out of the receiving side out of order (see
// VERIFICATION.ko.md, "링크 프레임 순서").

import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PeerConnection, cleanup, initLogger } from 'node-datachannel';
import { selfSigned } from './cert.js';
import { FrameOrder } from './order.js';
import { MAX_FRAME, isGen } from './protocol.js';

export { MAX_FRAME };
// How long the other side has to say hello once the channel is open here.
export const HELLO_TIMEOUT_MS = 10_000;
// Frames held until the other side's hello. A 0.1.2 node sends its hello and
// then everything else without waiting, so its frames can come in first.
// EARLY_CHARS bounds the total length of their JSON text in JavaScript string
// code units (UTF-16), 2,097,152: not bytes, and not the memory they take.
export const EARLY_FRAMES = 64;
export const EARLY_CHARS = 2 * 1024 * 1024;

// Time for a failed attempt to let go of its port before the next one takes it.
const RETRY_MS = 250;

let rtcReady = false;

export function startRtc() {
  if (!rtcReady) {
    initLogger('Error', () => {});
    rtcReady = true;
  }
}

export function stopRtc() {
  if (rtcReady) {
    cleanup();
    rtcReady = false;
  }
}

export function fingerprintOf(sdp) {
  const match = /^a=fingerprint:sha-256 ([0-9A-Fa-f:]{95})\s*$/m.exec(String(sdp));
  return match ? match[1].toUpperCase() : null;
}

/** A hello as 0.1.2 and later send it: { t: 'hello', session, active, at }, each field optional. */
export function isHello(frame) {
  return frame !== null && typeof frame === 'object' && frame.t === 'hello'
    && (frame.session === undefined || frame.session === null || isGen(frame.session))
    && (frame.active === undefined || typeof frame.active === 'boolean')
    && (frame.at === undefined || Number.isFinite(frame.at));
}

/**
 * Events: 'channel-open' (the channel is open here and this side's hello is
 * sent), 'open' (the other side's hello arrived; its frame is the argument),
 * 'frame', 'bad-frame' (a reason), 'close' (reason, wasOpen).
 *
 * With `patient`, for an answer that a person carries by hand, the link keeps
 * waiting until connectTimeoutMs. The WebRTC library gives an answering side
 * about 30 seconds, much less than it takes to send a code to someone and have
 * them paste it. A patient link lets the offering side speak first, and when an
 * attempt fails it starts another with the same certificate, ICE credentials
 * and port, so that the answer the other person holds stays good.
 */
export class Link extends EventEmitter {
  constructor({ gen, iceServers = [], connectTimeoutMs = 20000, helloTimeoutMs = HELLO_TIMEOUT_MS, hello = () => ({ t: 'hello', order: 1 }), patient = false }) {
    super();
    startRtc();
    this.gen = gen;
    // connecting, then open once the channel is open and the other side's hello is in, then closed.
    this.state = 'connecting';
    this.channelOpen = false;
    // Whether the two sides ever had a secure connection on this link.
    this.reached = false;
    this.closeReason = null;
    this.expectedFingerprint = null;
    this.helloTimeoutMs = helloTimeoutMs;
    this.makeHello = hello;
    this.peerHello = null;
    this.early = [];
    this.earlyChars = 0;
    this.iceServers = iceServers;
    this.patient = patient ? { ...selfSigned(), ufrag: randomBytes(8).toString('hex'), pwd: randomBytes(16).toString('hex') } : null;
    this.#open();
    this.timer = setTimeout(() => this.state === 'connecting' && this.close('connect-timeout'), connectTimeoutMs);
    this.timer.unref?.();
  }

  #open() {
    const own = this.patient;
    const pc = new PeerConnection(`raven-${this.gen}`, {
      iceServers: this.iceServers,
      ...(own ? { certificatePemFile: own.cert, keyPemFile: own.key, disableAutoNegotiation: true } : {}),
      ...(own?.port ? { portRangeBegin: own.port, portRangeEnd: own.port } : {})
    });
    this.pc = pc;
    pc.onStateChange(state => {
      if (this.pc !== pc) return;
      if (state === 'connected') this.reached = true;
      if (state !== 'failed' && state !== 'closed' && state !== 'disconnected') return;
      if (!this.#retry()) this.close(`connection-${state}`);
    });
  }

  /** Start a patient answer over, unless the other side got through once: then its code is used up. */
  #retry() {
    if (!this.patient?.port || this.state !== 'connecting' || this.reached) return false;
    const failed = this.pc;
    this.pc = null;
    this.patient.timer = setTimeout(() => {
      if (this.state !== 'connecting') return;
      try {
        this.#open();
        this.#answer();
      } catch {
        this.close('connection-failed');
      }
    }, RETRY_MS);
    this.patient.timer.unref?.();
    try { failed.close(); } catch { /* already closed */ }
    return true;
  }

  #answer() {
    this.pc.onDataChannel(channel => this.#attach(channel));
    this.#remote(this.offer, 'offer');
    if (this.patient) this.pc.setLocalDescription('answer', { iceUfrag: this.patient.ufrag, icePwd: this.patient.pwd });
  }

  async createOffer() {
    this.#attach(this.pc.createDataChannel('raven'));
    await this.#gathered();
    return this.#local();
  }

  async createAnswer(remote) {
    // An offer leaves open who starts the DTLS handshake. A patient answer
    // leaves it to the offering side, which starts when it has the answer.
    this.offer = this.patient ? { ...remote, sdp: String(remote.sdp).replace(/^a=setup:actpass/gm, 'a=setup:active') } : remote;
    this.#answer();
    await this.#gathered();
    const answer = this.#local();
    if (this.patient) this.patient.port = Number(/^a=candidate:\S+ 1 UDP \d+ \S+ (\d+) typ host/mi.exec(answer.sdp)?.[1]) || null;
    return answer;
  }

  acceptAnswer(remote) {
    this.#remote(remote, 'answer');
  }

  /**
   * True once the frame is on its way, false if the link cannot take it: it
   * is not open yet (the other side has not said hello on it) or it closed.
   */
  send(frame) {
    if (this.state !== 'open') return false;
    // The link says hello itself, once. A second one would be refused by the other side.
    if (frame?.t === 'hello') throw Object.assign(new Error('the link sends its own hello'), { code: 'hello-from-caller' });
    return this.order ? this.order.send(frame) : this.#write(frame);
  }

  close(reason = 'closed') {
    if (this.state === 'closed') return;
    const wasOpen = this.state === 'open';
    this.state = 'closed';
    this.closeReason = reason;
    clearTimeout(this.timer);
    clearTimeout(this.patient?.timer);
    this.order?.close();
    this.patient = null;
    this.early = [];
    this.earlyChars = 0;
    try { this.channel?.close(); } catch { /* already closed */ }
    try { this.pc?.close(); } catch { /* already closed */ }
    this.emit('close', reason, wasOpen);
  }

  #write(frame) {
    const text = JSON.stringify(frame);
    // The node's frame builders keep every frame within MAX_FRAME, so this is a bug, not a state of the link.
    if (text.length > MAX_FRAME) throw Object.assign(new Error('frame too large'), { code: 'frame-too-large' });
    try {
      // libdatachannel answers false when it queues a message behind earlier
      // ones; a queued message still goes out while the channel is open.
      return this.channel.sendMessage(text) || this.channel.isOpen();
    } catch {
      return false;
    }
  }

  #remote(desc, type) {
    this.expectedFingerprint = fingerprintOf(desc.sdp);
    if (!this.expectedFingerprint) throw new Error('the session description has no DTLS fingerprint');
    this.pc.setRemoteDescription(desc.sdp, type);
  }

  #attach(channel) {
    this.channel = channel;
    // All four are registered here, in one go, before any of them can run:
    // when this side says hello, its message handler is already in place.
    // They are registered on a channel that comes after this link closed too,
    // and do nothing there: node-datachannel lets go of a channel only through
    // its closed handler, and one it keeps after the object is collected
    // crashes the process at cleanup().
    try {
      channel.onOpen(() => this.#channelOpen());
      channel.onClosed(() => this.close('channel-closed'));
      channel.onError(() => this.close('channel-error'));
      channel.onMessage(message => this.#message(message));
    } catch {
      this.close('channel-error');
    }
    if (this.state === 'closed') {
      try { channel.close(); } catch { /* already closed */ }
    }
  }

  #channelOpen() {
    if (this.state !== 'connecting' || this.channelOpen) return;
    // libdatachannel checks the DTLS certificate against the description;
    // the description itself was signed by the peer's pinned key.
    const seen = String(this.pc.remoteFingerprint()?.value ?? '').toUpperCase();
    if (!this.expectedFingerprint || seen !== this.expectedFingerprint) {
      this.close('fingerprint-mismatch');
      return;
    }
    this.channelOpen = true;
    clearTimeout(this.timer);
    let said = false;
    try {
      const hello = this.makeHello();
      this.supportsOrder = hello.order === 1;
      said = this.#write(hello);
    } catch {
      said = false;
    }
    if (!said) {
      this.close('hello-failed');
      return;
    }
    this.timer = setTimeout(() => this.state === 'connecting' && this.close('hello-timeout'), this.helloTimeoutMs);
    this.timer.unref?.();
    this.emit('channel-open');
    // A hello that came in before the channel was reported open here.
    const at = this.early.findIndex(item => item.frame?.t === 'hello');
    if (at >= 0 && this.state === 'connecting') {
      const [item] = this.early.splice(at, 1);
      this.earlyChars -= item.size;
      this.#hello(item.frame);
    }
  }

  #message(message) {
    if (this.state === 'closed') return;
    const text = String(message);
    let frame = null;
    let bad = null;
    if (text.length > MAX_FRAME) bad = 'too-large';
    else {
      try {
        frame = JSON.parse(text);
      } catch {
        bad = 'not-json';
      }
    }
    if (this.state === 'open') {
      if (bad) {
        this.emit('bad-frame', bad);
        if (this.order) this.close('order-invalid');
        return;
      }
      return this.#receive(frame, Buffer.byteLength(text));
    }
    if (bad) {
      if (this.channelOpen) this.emit('bad-frame', bad);
      return;
    }
    if (this.channelOpen && frame?.t === 'hello') return this.#hello(frame);
    // Anything else waits for the other side's hello, within a bound.
    if (this.early.length >= EARLY_FRAMES || this.earlyChars + text.length > EARLY_CHARS) {
      this.close('early-frames-overflow');
      return;
    }
    this.early.push({ frame, size: text.length, bytes: Buffer.byteLength(text) });
    this.earlyChars += text.length;
  }

  #receive(frame, bytes) {
    if (frame?.t === 'hello') return this.emit('bad-frame', 'duplicate-hello');
    if (this.order) this.order.receive(frame, bytes);
    else this.emit('frame', frame);
  }

  #hello(frame) {
    if (this.state !== 'connecting') return;
    if (!isHello(frame)) {
      this.emit('bad-frame', 'bad-hello');
      this.close('bad-hello');
      return;
    }
    this.state = 'open';
    clearTimeout(this.timer);
    this.peerHello = frame;
    if (this.supportsOrder && frame.order === 1) {
      this.order = new FrameOrder({
        write: packet => this.#write(packet),
        deliver: body => this.emit('frame', body),
        fail: reason => this.close(reason)
      });
    }
    const held = this.early;
    this.early = [];
    this.earlyChars = 0;
    this.emit('open', frame);
    // Frames that overtook the hello must go through the same ordering check.
    for (const { frame: item, bytes } of held) {
      if (this.state !== 'open') return;
      this.#receive(item, bytes);
    }
  }

  /** Non-trickle: wait for every candidate, but never longer than a few seconds. */
  #gathered(limitMs = 5000) {
    return new Promise(resolve => {
      if (this.pc.gatheringState() === 'complete') return resolve();
      const timer = setTimeout(resolve, limitMs);
      this.pc.onGatheringStateChange(state => {
        if (state === 'complete') {
          clearTimeout(timer);
          resolve();
        }
      });
    });
  }

  #local() {
    if (this.state === 'closed') throw new Error('the connection closed while it was being prepared');
    const desc = this.pc.localDescription();
    return { type: desc.type, sdp: desc.sdp };
  }
}
