// Negotiated once per link. Data is [positive sequence, frame]. [0, through]
// acknowledges a contiguous prefix, including the last packet of an idle link.
// These acknowledgements only measure link progress. They never mark a change
// arrived, read or applied. Those facts still need the usual peer receipts.
export const MAX_AHEAD = 64;
export const MAX_HELD_BYTES = 2 * 1024 * 1024;
export const GAP_MS = 5000;
export const STALL_MS = 20000;
const ACK_DELAY_MS = 20;

function later(ms, fn) {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return timer;
}

export class FrameOrder {
  constructor({ write, deliver, fail, gapMs = GAP_MS, stallMs = STALL_MS }) {
    this.write = write;
    this.deliver = deliver;
    this.fail = fail;
    this.gapMs = gapMs;
    this.stallMs = stallMs;
    this.sent = 0;
    this.acked = 0;
    this.next = 1;
    this.held = new Map();
    this.bytes = 0;
    this.closed = false;
  }

  send(frame) {
    if (this.closed) return false;
    if (this.sent === Number.MAX_SAFE_INTEGER) return this.#stop('order-exhausted');
    // A size exception leaves the counter untouched. Once the channel
    // refuses a write, never reuse a possibly transmitted sequence.
    if (!this.write([this.sent + 1, frame])) return this.#stop('order-write');
    this.sent++;
    this.#watchProgress();
    return true;
  }

  #watchProgress() {
    if (!this.stall && this.acked < this.sent) {
      this.stall = later(this.stallMs, () => this.#stop('order-stalled'));
    }
  }

  receive(packet, size) {
    if (this.closed) return;
    if (!Array.isArray(packet) || packet.length !== 2) return this.#stop('order-invalid');
    const [seq, frame] = packet;
    if (seq === 0) {
      if (!Number.isSafeInteger(frame) || frame < 1 || frame > this.sent) return this.#stop('order-invalid-ack');
      if (frame <= this.acked) return;
      this.acked = frame;
      clearTimeout(this.stall);
      this.stall = null;
      this.#watchProgress();
      return;
    }
    if (!Number.isSafeInteger(seq) || seq < 1 || !frame || typeof frame !== 'object'
      || Array.isArray(frame) || frame.t === 'hello') return this.#stop('order-invalid');

    if (seq > this.next) {
      if (this.held.has(seq)) return;
      if (seq - this.next > MAX_AHEAD || this.held.size >= MAX_AHEAD || this.bytes + size > MAX_HELD_BYTES) {
        return this.#stop('order-overflow');
      }
      this.held.set(seq, { frame, size });
      this.bytes += size;
      // New arrivals cannot extend the deadline of a hole.
      this.gap ??= later(this.gapMs, () => this.#stop('order-gap'));
      return;
    }

    // Old copies can prompt another ACK but are never delivered twice.
    if (seq === this.next) {
      this.next++;
      this.deliver(frame);
      while (this.held.has(this.next)) {
        const item = this.held.get(this.next);
        this.held.delete(this.next++);
        this.bytes -= item.size;
        this.deliver(item.frame);
      }
      if (!this.held.size) {
        clearTimeout(this.gap);
        this.gap = null;
      }
    }
    if (!this.closed) this.ack ??= later(ACK_DELAY_MS, () => {
      this.ack = null;
      if (!this.write([0, this.next - 1])) this.#stop('order-write');
    });
  }

  #stop(reason) {
    this.close();
    this.fail(reason);
    return false;
  }

  close() {
    this.closed = true;
    clearTimeout(this.gap);
    clearTimeout(this.stall);
    clearTimeout(this.ack);
    this.held.clear();
    this.bytes = 0;
  }
}
