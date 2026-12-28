// Per-peer deadlines for outgoing relay offers. The maintenance sweep also
// checks these timers, so it cannot cut a long wait short.
export const STABLE_MS = 60_000;

export class Recovery {
  #entries = new Map();

  waiting(id) {
    return this.#entries.get(id)?.retryAt ?? null;
  }

  // An incoming offer or a manual attempt can take over a pending retry.
  // Only a successful manual link or a stable connection clears the count.
  cancel(id, reset = false) {
    const entry = this.#entries.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = null;
    entry.retryAt = null;
    if (reset) this.#entries.delete(id);
  }

  schedule(id, now, retry) {
    const previous = this.#entries.get(id);
    this.cancel(id);
    const failures = (previous?.failures ?? 0) + 1;
    const delayMs = Math.min(60_000, 1_000 * 2 ** Math.min(failures - 1, 6));
    const retryAt = now + delayMs;
    const timer = setTimeout(() => {
      this.cancel(id);
      retry();
    }, delayMs);
    timer.unref?.();
    this.#entries.set(id, { failures, retryAt, timer });
    return { failures, delayMs, retryAt };
  }

  stop() {
    for (const id of this.#entries.keys()) this.cancel(id, true);
  }
}
