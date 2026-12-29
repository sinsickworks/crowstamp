// Tasks use the first request's change ID. A retry repeats the same request
// to the same peer. An answer can cite a request or a previous answer.
// Ordinary refs carry no task semantics. All metadata lives in existing logs.
import { ControlError } from './ipc.js';
import { CHANGE_ID } from './protocol.js';
import { MAX_ATTEMPTS } from './result.js';
import { judge } from './judge.js';
import { scanForLeaks } from './privacy.js';

export const GIT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export const RUN_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;
export const PAGE_SIZE = 50;
export const supportsTasks = version => Number.isSafeInteger(version) && version >= 1;
const invalid = message => { throw new ControlError('invalid', message); };
const validId = id => typeof id === 'string' && CHANGE_ID.test(id);
const valid = (value, pattern) => typeof value === 'string' && pattern.test(value);

// Constrained, inert references. No file names, URLs, commands or arbitrary output.
export function artifactOf(value) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['commit', 'run', 'tests'].includes(key)) ||
      (!value.commit && !value.run) ||
      (value.commit !== undefined && !valid(value.commit, GIT_ID)) ||
      (value.run !== undefined && (!valid(value.run, RUN_ID) || scanForLeaks(value.run).length)) ||
      (value.tests !== undefined && (!value.run || !['passed', 'failed'].includes(value.tests)))) {
    invalid('Use a full lowercase Git commit ID or a short test run ID. A test verdict needs a run ID.');
  }
  return { artifact: { ...value } };
}

// A later node can write a reference we do not understand. Keep the outcome
// and ignore the whole reference. Local apply calls still use artifactOf.
export function knownArtifact(value) {
  try {
    return artifactOf(value);
  } catch (error) {
    if (error instanceof ControlError && error.code === 'invalid') return {};
    throw error;
  }
}

export function taskFields({ task, retryOf, replyTo }) {
  return task ? { task, ...(retryOf && { retryOf }), ...(replyTo && { replyTo }) } : {};
}

export function taskFor(changes, id) {
  const target = validId(id) && changes.get(id);
  if (!target) invalid('Unknown change ID. Use thread without an ID to list recent tasks.');
  const root = target?.task && changes.get(target.task);
  if (!root || root.id !== root.task || root.kind !== 'task' || root.peer !== target.peer) {
    invalid('No tracked task for this change. Start one with send and kind task.');
  }
  return root;
}

export function attemptsOf(changes, root) {
  return [...changes.values()].filter(c => c.peer === root.peer && c.task === root.id &&
    c.dir === root.dir && c.kind === 'task');
}

// Incoming and outgoing edges obey identical rules, including after a restart.
// A peer cannot attach an unrelated message to a task on another link.
export function taskMetadata(changes, change) {
  const { id, dir, peer, text, kind, task, retryOf, replyTo, refs } = change;
  if (task === undefined && retryOf === undefined && replyTo === undefined) return {};
  if (!validId(task)) invalid('Invalid task ID.');
  if (kind === 'task' && task === id && retryOf === undefined && replyTo === undefined) return { task };
  const root = taskFor(changes, task);
  if (root.id !== task || root.peer !== peer) invalid('Use a task with this peer.');
  if (validId(retryOf) && replyTo === undefined && kind === 'task') {
    const previous = changes.get(retryOf);
    if (root.dir !== dir || !previous || previous.kind !== 'task' || previous.task !== task ||
        previous.peer !== peer || !refs.includes(retryOf) || text !== root.text) {
      invalid('A retry must repeat the original task for the same peer.');
    }
    if (attemptsOf(changes, root).length >= MAX_ATTEMPTS) invalid(`A task can have at most ${MAX_ATTEMPTS} attempts.`);
  } else if (validId(replyTo) && retryOf === undefined && kind === 'answer') {
    const previous = changes.get(replyTo);
    if (previous?.peer !== peer || previous.task !== task || previous.dir === dir || !refs.includes(replyTo)) {
      invalid('Reply to a received message in this task.');
    }
  } else invalid('Invalid task relationship.');
  return taskFields(change);
}

// Only judge the outgoing entries on this page. Index the evidence once.
function statesFor(view, incoming, page, session = null) {
  const changes = new Map(page.map(c => [c.id, c]));
  const sent = judge({ ...view, changes }).deliveries;
  const states = new Map(sent.map(d => [d.id, {
    state: d.verdict, ...knownArtifact(d.artifact),
    ...(d.skipReason && { reason: d.skipReason }),
    ...(d.requiresUpgrade && { requiresUpgrade: true }),
    ...(d.legacyTask && { legacyTask: true })
  }]));
  for (const c of page) {
    if (c.dir !== 'in') continue;
    const entry = incoming.get(c.id);
    const history = entry?.history ?? [];
    const applied = history.filter(e => e.stage === 'applied');
    const state = applied.length > 1 ? 'applied-more-than-once' : entry?.status ?? 'pending';
    const reason = state === 'skipped' && history.findLast(e => e.stage === 'skipped')?.reason;
    const heldBy = state === 'read' && (session == null ? 'active-session' : entry.session === session ? 'this-session' : 'another-session');
    states.set(c.id, { state, ...knownArtifact(applied.at(-1)?.artifact),
      ...(reason && { reason }), ...(heldBy && { heldBy }) });
  }
  return states;
}

// Let a fresh session find its tasks without remembering any message IDs.
// The last message can be an answer while an earlier request still needs work.
function listThreads(view, incoming, offset) {
  const groups = new Map();
  for (const c of view.changes.values()) {
    if (!c.task) continue;
    const group = groups.get(c.task) ?? [];
    group.push(c);
    groups.delete(c.task);
    groups.set(c.task, group);
  }
  const page = [...groups.values()].reverse().slice(offset, offset + PAGE_SIZE);
  const states = statesFor(view, incoming, page.flat());
  const tasks = page.map(group => {
    const root = group[0];
    const last = group.at(-1);
    const peer = view.peers.get(root.peer).label;
    const reports = group.map(c => states.get(c.id));
    const open = reports.filter(r => !['applied', 'skipped'].includes(r.state)).length;
    const skipped = reports.filter(r => r.state === 'skipped').length;
    const failedTests = reports.filter(r => r.artifact?.tests === 'failed').length;
    return { task: root.task, peer, from: root.dir === 'out' ? view.self.label : peer,
      attempts: group.filter(c => c.kind === 'task').length, messages: group.length,
      open, skipped, failedTests, last: { id: last.id, state: states.get(last.id).state } };
  });
  const next = offset + tasks.length;
  return { schema: 'crowstamp.threads/1', tasks, next: next < groups.size ? next : null };
}

/** Summarize records, never bodies. An inbox read still requires inbox(). */
export function threadReport(view, incoming, id, offset = 0, session = null) {
  if (!Number.isSafeInteger(offset) || offset < 0) invalid('Use a nonnegative offset.');
  if (id === undefined) return listThreads(view, incoming, offset);
  const { changes, peers, self } = view;
  const root = taskFor(changes, id);
  const group = [...changes.values()].filter(c => c.peer === root.peer && c.task === root.id);
  const selected = group.slice(offset, offset + PAGE_SIZE);
  const states = statesFor(view, incoming, selected, session);
  const peer = peers.get(root.peer).label;
  const entries = selected.map(c => ({
    id: c.id, from: c.dir === 'out' ? self.label : peer, kind: c.kind, ...states.get(c.id),
    ...(c.retryOf && { retryOf: c.retryOf }), ...(c.replyTo && { replyTo: c.replyTo })
  }));
  const next = offset + entries.length;
  return { schema: 'crowstamp.thread/1', task: root.id, peer, attempts: attemptsOf(changes, root).map(c => c.id),
    entries, next: next < group.length ? next : null };
}

export function formatThread({ task, peer, entries, attempts, tasks, next }) {
  if (tasks) {
    const lines = tasks.map(t => `${t.task} with ${t.peer} from ${t.from} - ${t.attempts} attempt(s), ${t.open} open or flagged, ` +
      `${t.skipped} skipped, ${t.failedTests} failed test run(s), latest ${t.last.id} ${t.last.state}`);
    if (next !== null) lines.push(`More tasks at offset ${next}.`);
    return lines.join('\n') || 'No tasks on this page.';
  }
  const lines = [`Task ${task} with ${peer} (${attempts.length} attempt(s)). Reported results are unverified.`];
  for (const { id, from, kind, state, replyTo, retryOf, artifact, reason, heldBy, requiresUpgrade, legacyTask } of entries) {
    const edge = replyTo ? ` reply to ${replyTo}` : retryOf ? ` retry of ${retryOf}` : '';
    lines.push(`${id} from ${from} ${kind}${edge} - ${state}${reason ? ` (${reason})` : ''}${heldBy ? ` by ${heldBy}` : ''}`);
    if (requiresUpgrade) lines.push('  held until the peer upgrades to Crowstamp 0.5.0 or later');
    if (legacyTask) lines.push('  sent to an older peer as a plain message. Verify the result before starting a new task.');
    if (artifact?.commit) lines.push(`  reported commit ${artifact.commit}`);
    if (artifact?.run) lines.push(`  reported run ${artifact.run} ${artifact.tests ?? ''}`.trimEnd());
  }
  if (next !== null) lines.push(`More messages at offset ${next}.`);
  return lines.join('\n');
}
