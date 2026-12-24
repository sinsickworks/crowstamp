// TURN, for two nodes that cannot reach each other directly. It is off unless
// a person turns it on with --turn. The service hands out short-lived
// credentials; they are asked for when a connection is being made, kept in
// memory only, and never logged. The TURN server passes on DTLS packets it
// cannot read, but unlike STUN it does carry them.

/** Services a node can ask for TURN credentials, by the name used in --turn. */
export const TURN_SERVICES = Object.freeze({ 'bu-ble': 'https://bu-ble.com/api/ice' });

// libdatachannel, built with libjuice, speaks TURN over UDP only and uses at most two servers.
const TURN_UDP = /^turn:([A-Za-z0-9.-]{1,253})(?::([0-9]{1,5}))?(?:\?transport=udp)?$/;
const MAX_SERVERS = 2;
const REUSE_MS = 30 * 60 * 1000;
const RETRY_MS = 30 * 1000;
const TIMEOUT_MS = 5000;

const text = value => typeof value === 'string' && value.length > 0 && value.length <= 1024;

/** The usable TURN servers in a WebRTC-style { iceServers } answer, in node-datachannel's form. */
export function turnServersFrom(body) {
  const servers = [];
  for (const entry of Array.isArray(body?.iceServers) ? body.iceServers : []) {
    if (!text(entry?.username) || !text(entry?.credential)) continue;
    for (const url of [entry.urls].flat()) {
      const match = typeof url === 'string' ? TURN_UDP.exec(url) : null;
      const port = Number(match?.[2] ?? 3478);
      if (!match || port < 1 || port > 65535) continue;
      servers.push({ hostname: match[1], port, username: entry.username, password: entry.credential, relayType: 'TurnUdp' });
      if (servers.length === MAX_SERVERS) return servers;
    }
  }
  return servers;
}

export class TurnClient {
  constructor({ service, fetchImpl = fetch, now = () => Date.now(), onError = () => {} }) {
    if (!Object.hasOwn(TURN_SERVICES, service)) throw new Error(`Unknown TURN service. Available: ${Object.keys(TURN_SERVICES).join(', ')}.`);
    this.url = TURN_SERVICES[service];
    this.fetch = fetchImpl;
    this.now = now;
    this.onError = onError;
    this.cached = [];
    this.until = 0;
    this.pending = null;
  }

  /** Never throws: with no credentials the node still tries to connect directly. */
  servers() {
    if (this.now() < this.until) return Promise.resolve(this.cached);
    this.pending ??= this.#ask().finally(() => { this.pending = null; });
    return this.pending;
  }

  async #ask() {
    try {
      const response = await this.fetch(this.url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      this.cached = response.ok ? turnServersFrom(await response.json()) : [];
    } catch {
      this.cached = [];
    }
    // After a failure, a node that keeps reconnecting asks again only now and then.
    this.until = this.now() + (this.cached.length ? REUSE_MS : RETRY_MS);
    if (!this.cached.length) this.onError();
    return this.cached;
  }
}
