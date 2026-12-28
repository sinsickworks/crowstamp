// One operation that should be committed once, checked against the receiver's
// own store. "applied" is what the receiving agent reported; a commit is what
// the store did. Crowstamp cannot see that store, so an operator hands it an
// observation: the commits a separate reader found there and the window it
// covered. This module checks that the observation belongs to the operation and
// covers every attempt the operator listed, then counts. It does not look for
// attempts nobody listed, and it never says that the work was right.

import { judge } from './judge.js';
import { CHANGE_ID, LABEL, MAX_REFS } from './protocol.js';

export const RESULT_VERDICTS = Object.freeze({
  'committed-once': 'pass',
  'not-committed': 'fail',
  'committed-more-than-once': 'fail',
  'not-established': 'pending'
});

/** An operation or a revision: named by the operator, recorded by the store. */
export const RESULT_KEY = /^[A-Za-z0-9][A-Za-z0-9._:#-]{0,63}$/;
export const MAX_ATTEMPTS = 16;
export const MAX_OBSERVATION_BYTES = 1024 * 1024;
const MAX_COMMITS = 1000;
// No '#': a change ID names an attempt, never a commit.
const COMMIT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const TIME = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/;
// The window has to reach this far past both ends of the attempts. That absorbs
// rounded times and small clock differences, not a wrong clock.
const MARGIN_MS = 2_000;
// Clocks that are further apart than this are not taken as telling the same time.
const SKEW_MS = 60_000;

// ------------------------------------------------------------ the observation

/** The observation cannot be used. The message never repeats what the file holds. */
export class ObservationError extends Error {}

const refuse = message => { throw new ObservationError(message); };

function decode(input) {
  if (typeof input === 'string') return input;
  // Windows PowerShell may write a redirected file as UTF-16. The decoder drops a byte order mark.
  const encoding = input[0] === 0xff && input[1] === 0xfe ? 'utf-16le' : 'utf-8';
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(input);
  } catch {
    return refuse('The observation is not UTF-8 text.');
  }
}

/** JSON.parse keeps the last of two equal names in silence. Here that could hide a commit. */
function repeatsName(text) {
  const open = [];
  let last = '';
  for (const [token] of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"|[{}[\]:]/g)) {
    if (token === '{' || token === '[') open.push(new Set());
    else if (token === '}' || token === ']') open.pop();
    else if (token === ':') {
      const name = JSON.parse(last);
      if (open.at(-1).has(name)) return true;
      open.at(-1).add(name);
    } else last = token;
  }
  return false;
}

function fields(value, where, required, optional = []) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) refuse(`${where} must be an object.`);
  for (const name of required) if (!Object.hasOwn(value, name)) refuse(`${where} needs "${name}".`);
  if (Object.keys(value).some(name => !required.includes(name) && !optional.includes(name))) {
    refuse(`${where} has a field that crowstamp.observation/1 does not define.`);
  }
}

const matching = (value, pattern, where, what) => (typeof value === 'string' && pattern.test(value) ? value : refuse(`${where} must be ${what}.`));
const nullable = (value, read) => (value === undefined || value === null ? null : read(value));
const keyAt = where => value => matching(value, RESULT_KEY, where, 'a string of 1-64 letters, digits, ".", "_", ":", "#" or "-"');

const timeAt = where => value => {
  const [, clock] = (typeof value === 'string' && TIME.exec(value)) || [];
  // Date.parse reads 30 February as 2 March, so the date has to survive a round trip.
  const real = clock && !Number.isNaN(Date.parse(`${clock}Z`)) && new Date(`${clock}Z`).toISOString().startsWith(clock);
  const ms = real ? Date.parse(value) : NaN;
  return Number.isNaN(ms) ? refuse(`${where} must be a time with a zone, such as 2026-01-31T09:30:00Z.`) : ms;
};

/**
 * Reads a crowstamp.observation/1 document (text or bytes) strictly: a file
 * that contradicts itself is refused, not repaired. Commits that say the same
 * thing twice under one ID are one commit seen twice.
 */
export function parseObservation(input) {
  if (input.length > MAX_OBSERVATION_BYTES) refuse('The observation is larger than 1 MiB.');
  const text = decode(input);
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    refuse('The observation is not valid JSON.');
  }
  if (repeatsName(text)) refuse('The observation gives the same field twice.');
  fields(raw, 'The observation', ['schema', 'receiver', 'source', 'operation', 'window', 'commits'], ['revision']);
  if (raw.schema !== 'crowstamp.observation/1') refuse('The observation must have the schema crowstamp.observation/1.');
  const label = name => matching(raw[name], LABEL, name, 'a short name of lowercase letters, digits and dashes');
  const observation = {
    receiver: label('receiver'),
    source: label('source'),
    operation: keyAt('operation')(raw.operation),
    // Set when the observer looked at one revision only. Otherwise it covers them all.
    revision: nullable(raw.revision, keyAt('revision')),
    window: null,
    commits: []
  };

  fields(raw.window, 'window', ['from', 'to', 'complete']);
  if (typeof raw.window.complete !== 'boolean') refuse('window.complete must be true or false.');
  const from = timeAt('window.from')(raw.window.from);
  const to = nullable(raw.window.to, timeAt('window.to'));
  if (to === null && raw.window.complete) refuse('A window without an end cannot be complete.');
  if (to !== null && to < from) refuse('The window ends before it starts.');
  observation.window = { from, to, complete: raw.window.complete };

  if (!Array.isArray(raw.commits) || raw.commits.length > MAX_COMMITS) refuse(`commits must be a list of at most ${MAX_COMMITS}.`);
  const seen = new Map();
  for (const [index, row] of raw.commits.entries()) {
    const where = `commits[${index}]`;
    // null says that the store did not record it. Leaving it out is a mistake in the observer.
    fields(row, where, ['id', 'operation', 'attempt', 'at'], ['revision']);
    const commit = {
      id: matching(row.id, COMMIT_ID, `${where}.id`, 'a string of 1-64 letters, digits, ".", "_", ":" or "-"'),
      operation: nullable(row.operation, keyAt(`${where}.operation`)),
      attempt: nullable(row.attempt, value => matching(value, CHANGE_ID, `${where}.attempt`, 'a change ID such as seoul#1')),
      revision: nullable(row.revision, keyAt(`${where}.revision`)),
      at: nullable(row.at, timeAt(`${where}.at`))
    };
    // One name for every commit of an operation would make two of them look like one.
    if (commit.id === commit.operation || commit.id === commit.revision) refuse(`${where}.id must be the store's own ID for that one commit.`);
    if (commit.operation !== null && commit.operation !== observation.operation) refuse(`${where} belongs to another operation than the observation.`);
    if (observation.revision !== null && commit.revision !== null && commit.revision !== observation.revision) refuse(`${where} belongs to another revision than the observation.`);
    if (commit.at !== null && (commit.at < from || (to !== null && commit.at > to))) refuse(`${where} lies outside the window.`);
    const known = seen.get(commit.id);
    if (!known) seen.set(commit.id, { ...commit, sightings: 1 });
    else if (Object.keys(commit).every(name => commit[name] === known[name])) known.sightings += 1;
    else refuse(`${where} repeats a commit ID with different details.`);
  }
  observation.commits = [...seen.values()];
  return observation;
}

// --------------------------------------------------------------- the attempts

// A session or checkpoint can be the only record of a clock going back.
// It dates the clock, but never settles an attempt or counts as a commit.
// Ignore everything after the last outcome in each node's own log order.
function checkClocks(view, listed) {
  const reversed = new Set();
  const relevant = e => e.kind === 'receipt' && !e.dup && listed.has(e.change);
  const outcome = e => relevant(e) && (e.stage === 'applied' || e.stage === 'skipped');
  function scan(events, field) {
    const end = events.findLastIndex(outcome);
    let high = -Infinity;
    let started = false;
    let moved = false;
    for (let i = 0; i <= end; i++) {
      const event = events[i];
      const belongs = relevant(event) || (event.kind === 'queued' && listed.has(event.change));
      started ||= belongs;
      if (!Number.isFinite(event[field])) continue;
      if (started && event[field] < high) moved = true;
      high = Math.max(high, event[field]);
      if (moved && belongs) {
        reversed.add(event.change);
        moved = false;
      }
    }
    return end;
  }

  const last = view.evidence[scan(view.evidence, 'at')];
  if (last && view.now < last.at) reversed.add(last.change);
  // A sync can replay facts out of order. Compare only facts from the
  // receiver of the listed changes, ordered by its own record numbers.
  const receiver = view.changes.get(listed.values().next().value)?.peer;
  const facts = [];
  for (const event of view.evidence) {
    if (event.peer === receiver && Number.isInteger(event.ref) && Number.isFinite(event.peerAt)) facts.push(event);
  }
  facts.sort((a, b) => a.ref - b.ref);
  const end = scan(facts, 'peerAt');

  // A fast clock may have been corrected without either log going backwards.
  // Carry each earlier offset forward to the next fact. A replay tells us
  // when we heard of a past event, so only a live receipt dates our side.
  let coverThrough = null;
  for (let i = 1; i <= end; i++) {
    const prev = facts[i - 1];
    const next = facts[i];
    const offset = prev.peerAt - prev.at;
    const latest = Math.max(next.at + offset, prev.via === 'live' ? next.peerAt - offset : -Infinity);
    if (latest > coverThrough && Number.isFinite(new Date(latest + MARGIN_MS).getTime())) coverThrough = latest;
  }
  return { reversed, coverThrough };
}

/**
 * What this node knows about the sent changes an operator lists as attempts at
 * one operation: the delivery verdict, unchanged, and between which times each
 * attempt can have done its work. A change is only ever settled by its own
 * receipts. The span takes in both nodes' clocks, so it holds for an observer
 * next to either of them.
 */
export function attemptFacts(view, ids) {
  const listed = new Set(ids);
  const { reversed, coverThrough } = checkClocks(view, listed);
  const attempts = ids.map(id => {
    const [delivery] = judge(view, { id }).deliveries;
    if (!delivery) throw new Error(`No sent change has the ID "${id}".`);
    const events = view.evidence.filter(event => event.change === id);
    const queuedAt = events.find(event => event.kind === 'queued')?.at ?? null;
    let startedAt = queuedAt;
    let settledAt = null;
    let startSeen = false;
    let clock = queuedAt === null ? 'missing' : 'ok';
    for (const { kind, stage, dup, at, peerAt, via } of events) {
      // A duplicate arrival is not handed to an agent again.
      if (kind !== 'receipt' || dup) continue;
      const outcome = stage === 'applied' || stage === 'skipped';
      // A bounded sync can start at the second read, after an earlier commit.
      // A replayed read by itself cannot date the beginning of the work.
      if (stage === 'arrived' || (stage === 'read' && via === 'live')) startSeen = true;
      if (outcome) settledAt = Math.max(settledAt ?? at, at);
      if (!Number.isFinite(peerAt) || queuedAt === null) {
        clock = 'missing';
        continue;
      }
      // The peer did this after we queued the change and before we heard of it.
      if (peerAt < queuedAt - SKEW_MS || peerAt > at + SKEW_MS) {
        if (clock === 'ok') clock = 'disagree';
        continue;
      }
      startedAt = Math.min(startedAt, peerAt);
      if (outcome) settledAt = Math.max(settledAt, peerAt);
    }
    if (settledAt !== null && !startSeen) clock = 'missing';
    if (clock === 'ok' && reversed.has(id)) clock = 'reversed';
    return { id, to: delivery.to, delivery: { status: delivery.status, verdict: delivery.verdict }, startedAt, settledAt, clock };
  });

  // Other changes that refer to a listed one. A reference is not a claim that
  // they are attempts too, so this is only ever shown.
  const references = [...view.changes.values()]
    .filter(change => change.dir === 'out' && !listed.has(change.id) && change.refs?.some(ref => listed.has(ref)))
    .map(change => change.id)
    .slice(0, MAX_REFS);
  // Do not project an offset from a clock we have already rejected.
  const span = attempts.every(attempt => attempt.clock === 'ok') ? coverThrough : null;
  return { node: view.self.label, now: view.now, attempts, references, coverThrough: span };
}

// ----------------------------------------------------------------- the result

function checkScope(observation, { receiver, operation, revision, source }) {
  if (observation.receiver !== receiver) refuse('The observation names a different receiver from the listed changes.');
  if (observation.operation !== operation) refuse('The observation does not match --operation.');
  if (source !== null && observation.source !== source) refuse('The observation does not match --source.');
  if (observation.revision === null || observation.revision === revision) return;
  refuse(revision === null
    ? 'The observation covers one revision only. Name that revision to check it.'
    : 'The observation does not match --revision.');
}

/**
 * Judges one operation that should be committed once. `node`, `now`, `attempts`
 * `references` and `coverThrough` come from attemptFacts, `observation` from parseObservation.
 *
 * Two different commits of one revision settle it at once. None or one says
 * nothing until every attempt has reported and the window covers them all:
 * everything that stands in the way is listed in `unresolved`. The agents'
 * reports decide only whether an attempt is over, never how often it committed.
 */
export function judgeResult({ node, now, attempts, references = [], coverThrough = null, operation, revision = null, source = null, observation = null }) {
  if (!attempts.length) throw new Error('List at least one sent change.');
  const receiver = attempts[0].to;
  if (attempts.some(attempt => attempt.to !== receiver)) throw new Error('These changes went to different peers. Check one receiver at a time.');
  const unresolved = [];
  const notes = [];
  for (const { id, settledAt, clock } of attempts) {
    if (settledAt === null) unresolved.push({ code: 'attempt-open', change: id });
    if (clock === 'disagree') unresolved.push({ code: 'clocks-disagree', change: id });
    else if (clock === 'reversed') unresolved.push({ code: 'clock-went-back', change: id });
    else if (clock === 'missing') unresolved.push({ code: 'attempt-time-missing', change: id });
  }
  const starts = attempts.map(attempt => attempt.startedAt);
  const ends = attempts.map(attempt => attempt.settledAt);
  const required = attempts.some(attempt => attempt.clock === 'reversed') ? { from: null, to: null } : {
    from: starts.includes(null) ? null : Math.min(...starts) - MARGIN_MS,
    to: ends.includes(null) ? null : Math.max(...ends, coverThrough ?? -Infinity) + MARGIN_MS
  };

  const counted = [];
  if (!observation) unresolved.push({ code: 'no-observation' });
  else {
    checkScope(observation, { receiver, operation, revision, source });
    const { from, to, complete } = observation.window;
    if (required.from !== null && from > required.from) unresolved.push({ code: 'window-starts-late' });
    if (to === null) unresolved.push({ code: 'window-open' });
    else {
      if (!complete) unresolved.push({ code: 'window-incomplete' });
      if (required.to !== null && to < required.to) unresolved.push({ code: 'window-ends-early' });
      if (to > now + SKEW_MS) unresolved.push({ code: 'window-ends-in-future' });
    }

    // A commit counts only if the store itself says which operation and which
    // listed attempt it belongs to, at a time when that attempt was under way.
    // Anything less certain keeps the result open and is never a second commit.
    const listed = new Map(attempts.map(attempt => [attempt.id, attempt]));
    const unlisted = new Map();
    let unattributed = 0;
    let otherRevision = 0;
    for (const commit of observation.commits) {
      if (commit.operation === null || commit.attempt === null || commit.at === null || (revision !== null && commit.revision === null)) unattributed += 1;
      else if (revision !== null && commit.revision !== revision) otherRevision += 1;
      else if (!listed.has(commit.attempt)) unlisted.set(commit.attempt, (unlisted.get(commit.attempt) ?? 0) + 1);
      // An unreliable clock cannot disqualify a store's independently identified
      // commits. It still prevents zero or one commit from settling the result.
      else if (listed.get(commit.attempt).clock === 'ok' &&
          (commit.at < listed.get(commit.attempt).startedAt - MARGIN_MS || commit.at > now + SKEW_MS)) {
        unresolved.push({ code: 'commit-time-impossible', commit: commit.id, change: commit.attempt });
      } else counted.push(commit);
    }
    if (unattributed) unresolved.push({ code: 'commit-not-attributable', count: unattributed });
    for (const [change, count] of unlisted) unresolved.push({ code: 'commit-of-unlisted-attempt', change, count });
    if (otherRevision) notes.push({ code: 'other-revision', count: otherRevision });
  }
  // Commits of different revisions are not added up. The operator has to name the one that is meant.
  const mixed = new Set(counted.map(commit => commit.revision)).size > 1;
  if (mixed) unresolved.push({ code: 'several-revisions' });

  const verdict = counted.length > 1 && !mixed ? 'committed-more-than-once'
    : unresolved.length ? 'not-established'
      : counted.length ? 'committed-once' : 'not-committed';
  if (verdict === 'not-committed' && attempts.every(attempt => attempt.delivery.verdict === 'skipped')) notes.push({ code: 'all-skipped' });
  for (const change of references) notes.push({ code: 'unlisted-reference', change });

  const iso = ms => (ms === null ? null : new Date(ms).toISOString());
  return {
    schema: 'crowstamp.result/1',
    node,
    receiver,
    operation,
    revision,
    status: RESULT_VERDICTS[verdict],
    verdict,
    attempts: attempts.map(({ id, delivery }) => ({ id, delivery, commits: observation ? counted.filter(commit => commit.attempt === id).length : null })),
    commits: counted.map(({ id, attempt, revision: of, at, sightings }) => ({ id, attempt, revision: of, at: iso(at), sightings })),
    observed: observation && {
      source: observation.source,
      from: iso(observation.window.from),
      to: iso(observation.window.to),
      complete: observation.window.complete
    },
    required: { from: iso(required.from), to: iso(required.to) },
    unresolved,
    notes
  };
}
