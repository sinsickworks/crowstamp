// Local admin diagnostics. Both the CLI and node select fields explicitly:
// never forward a control error, a relay body or a raw evidence event.
import { createRequire } from 'node:module';
import { connectControl } from './ipc.js';
import { LABEL } from './protocol.js';

export const VERSION = createRequire(import.meta.url)('../package.json').version;

const FAILURE = new Set([
  'connect-timeout', 'connection-failed', 'connection-closed', 'connection-disconnected',
  'channel-closed', 'channel-error', 'fingerprint-mismatch', 'hello-failed', 'hello-timeout',
  'bad-hello', 'early-frames-overflow', 'offer-failed', 'answer-failed', 'relay-unreachable',
  'order-exhausted', 'order-write', 'order-stalled', 'order-invalid', 'order-invalid-ack',
  'order-overflow', 'order-gap'
]);
export const CANCELLED = new Set(['superseded', 'node-stopped', 'forgotten', 'glare']);
const safeReason = reason => FAILURE.has(reason) ? reason : 'unknown';
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15 ? value : null;
const label = value => typeof value === 'string' && LABEL.test(value) ? value : 'unknown';
const STATES = new Set(['open', 'waiting-for-hello', 'connecting', 'backoff', 'paused', 'down']);
const RELAY = new Set(['off', 'ok', 'timeout', 'http-error', 'invalid-response', 'unreachable']);

// Replay at startup and update on append. Doctor needs only the most recent
// timestamps for each paired peer, even on a node with years of evidence.
export function updateHistory(history, { kind, peer, at, reason }) {
  if (kind === 'unpaired' || kind === 'paired') {
    history.delete(peer);
    return;
  }
  if (!['link-open', 'reconnect-attempt', 'link-closed', 'link-failed'].includes(kind) || CANCELLED.has(reason)) return;
  const item = history.get(peer) ?? {};
  if (kind === 'link-open') item.lastConnectedAt = time(at);
  else if (kind === 'reconnect-attempt') item.lastRelayAttemptAt = time(at);
  else item.lastFailure = { at: time(at), reason: safeReason(reason) };
  history.set(peer, item);
}

const CONTROL_HELP = {
  'no-node': 'Check --home. For a new node run "crowstamp init --label <name>".',
  'not-running': 'Start the node with "crowstamp up" in the same home.',
  'not-answering': 'The node did not answer in time. Check its terminal and retry.',
  'unverified-node': 'Could not verify the local node. Check the running process and --home.',
  unauthorized: 'Control access refused. Check the node and --home.',
  closed: 'The control connection closed. Check the node and retry.',
  'home-error': 'Could not read the local control token. Check --home and file permissions.',
  'control-error': 'Could not read diagnostics. Check the node and --home.'
};

function peerReport(peer, legacy) {
  const state = legacy ? (peer.link?.paused ? 'paused' : peer.link?.waiting ? 'waiting-for-hello' : peer.link?.state) : peer.state;
  return {
    name: label(peer.name),
    state: STATES.has(state) ? state : 'unknown',
    frameOrder: typeof peer.frameOrder === 'boolean' ? peer.frameOrder : null,
    lastConnectedAt: time(peer.lastConnectedAt),
    lastFailure: peer.lastFailure ? { at: time(peer.lastFailure.at), reason: safeReason(peer.lastFailure.reason) } : null,
    lastRelayAttemptAt: time(peer.lastRelayAttemptAt),
    nextRetryAt: time(peer.nextRetryAt)
  };
}

function recommendations({ nodeVersion, relay, peers }) {
  const advice = [];
  if (nodeVersion !== VERSION) advice.push('Restart the node with the same CLI version using "crowstamp stop" then "crowstamp up".');
  if (!['ok', 'off', 'unknown'].includes(relay)) advice.push('Check the relay service and network. Existing links can still carry messages.');
  for (const peer of peers) {
    if (peer.state === 'paused') advice.push(peer.name + ': automatic recovery paused after frame order faults. Check both nodes and use "crowstamp connect ' + peer.name + '".');
    else if (peer.state === 'waiting-for-hello') advice.push(peer.name + ': waiting for the peer hello. Changes stay queued until it arrives.');
    else if (peer.state === 'down' && relay === 'off') advice.push('Run "crowstamp connect ' + peer.name + '" and exchange codes with the other person.');
    else if (peer.state !== 'open') advice.push(peer.name + ': check that the other node is running and can reach the network.');
  }
  return advice;
}

export async function readDoctor(home, { timeoutMs = 4_000 } = {}) {
  const report = {
    schema: 'crowstamp.doctor/1', status: 'error', cliVersion: VERSION, nodeVersion: null,
    control: 'unknown', node: null, relay: 'unknown', peers: [], advice: []
  };
  let control;
  try {
    control = await connectControl(home, 'admin', { handshakeMs: timeoutMs });
    let snapshot;
    let legacy = false;
    try {
      snapshot = await control.call('doctor', {}, { timeoutMs });
    } catch (error) {
      // A pre-doctor node still knows status. Its version and timestamps are unknown.
      if (error.code !== 'forbidden') throw error;
      legacy = true;
      snapshot = await control.call('status', {}, { timeoutMs });
    }
    const peers = snapshot.peers.map(peer => peerReport(peer, legacy));
    const version = snapshot.version;
    report.nodeVersion = !legacy && typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) ? version : null;
    report.control = 'ok';
    report.node = label(snapshot.node);
    report.relay = legacy && snapshot.relay === false ? 'off' : RELAY.has(snapshot.relay) ? snapshot.relay : 'unknown';
    report.peers = peers;
    report.status = report.nodeVersion === VERSION && ['ok', 'off'].includes(report.relay)
      && peers.every(peer => peer.state === 'open') ? 'pass' : 'pending';
    report.advice = recommendations(report);
  } catch (error) {
    const code = ['ENOENT', 'EACCES', 'EPERM', 'EISDIR'].includes(error.code) ? 'home-error' : error.code;
    report.control = Object.hasOwn(CONTROL_HELP, code) ? code : 'control-error';
    report.advice = [CONTROL_HELP[report.control]];
  } finally {
    control?.close();
  }
  return report;
}

const when = at => at === null ? 'unknown' : new Date(at).toISOString();

export function formatDoctor(report) {
  const lines = [
    'Crowstamp doctor - ' + report.status,
    'Control: ' + report.control + (report.node ? ' (' + report.node + ')' : ''),
    'CLI ' + report.cliVersion + ' | node ' + (report.nodeVersion ?? 'unknown') + ' | relay ' + report.relay
  ];
  if (report.control === 'ok' && !report.peers.length) lines.push('No paired peers.');
  for (const peer of report.peers) {
    lines.push(peer.name + ': ' + peer.state + ' | last connected ' + when(peer.lastConnectedAt));
    if (peer.lastFailure) lines.push('  Last failure: ' + peer.lastFailure.reason + ' at ' + when(peer.lastFailure.at));
    if (peer.lastRelayAttemptAt !== null) lines.push('  Last relay attempt: ' + when(peer.lastRelayAttemptAt));
    if (peer.nextRetryAt !== null) lines.push('  Next relay attempt: ' + when(peer.nextRetryAt));
  }
  return [...lines, ...report.advice].join('\n');
}
