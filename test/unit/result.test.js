// One operation against an observation of the receiver's store. Most of these
// are counterexamples: ways to get a pass, or a second commit, that nothing
// supports. No network and no real store here.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cli } from '../../src/cluster.js';
import { formatResult } from '../../src/format.js';
import { ControlError, serveControl } from '../../src/ipc.js';
import { scanForLeaks } from '../../src/privacy.js';
import { attemptFacts, judgeResult, ObservationError, parseObservation } from '../../src/result.js';
import { Store } from '../../src/store.js';
import { BUSAN, scenario } from '../helpers/view.js';

// scenario() starts at this time and moves on by one second per event.
const T0 = Date.UTC(2026, 11, 16, 9);
const iso = seconds => new Date(T0 + seconds * 1000).toISOString();
const NOW = T0 + 3600_000;

const commit = (id, attempt = 'seoul#1', more = {}) => ({ id, operation: 'invoice-42', attempt, at: iso(30), ...more });
const document = (commits = [], { window, ...more } = {}) => ({
  schema: 'crowstamp.observation/1',
  receiver: 'busan',
  source: 'orders-db',
  operation: 'invoice-42',
  window: { from: iso(-60), to: iso(60), complete: true, ...window },
  commits,
  ...more
});
const observe = (...args) => parseObservation(JSON.stringify(document(...args)));
const result = (s, ids, observation, options = {}) => judgeResult({ ...attemptFacts(s.view(NOW), ids), operation: 'invoice-42', observation, ...options });
const codes = report => report.unresolved.map(item => item.code);
const outcome = report => `${report.status}/${report.verdict}`;

const applied = (s, seq, session = 1) => s.send(seq).arrived(seq).read(seq, session).applied(seq, session);
const once = () => applied(scenario(), 1);
const twice = () => applied(applied(scenario(), 1), 2, 2);

test('"applied" is a report: the same delivery passes with no commit, one commit or two', () => {
  const seen = [[], [commit('41')], [commit('41'), commit('57')]].map(commits => result(once(), ['seoul#1'], observe(commits)));
  assert.deepEqual(seen.map(outcome), ['fail/not-committed', 'pass/committed-once', 'fail/committed-more-than-once']);
  for (const report of seen) assert.deepEqual(report.attempts[0].delivery, { status: 'pass', verdict: 'applied' });
  assert.deepEqual(seen.map(report => report.attempts[0].commits), [0, 1, 2]);
});

test('no commit or one commit settles nothing until the window is closed, complete and covers the attempt', () => {
  const windows = {
    'window-open': { to: null, complete: false },
    'window-incomplete': { complete: false },
    'window-ends-early': { to: iso(4) },
    'window-starts-late': { from: iso(3) },
    'window-ends-in-future': { to: iso(3600 + 61) }
  };
  for (const [code, window] of Object.entries(windows)) {
    for (const commits of [[], [commit('41', 'seoul#1', { at: iso(4) })]]) {
      const report = result(once(), ['seoul#1'], observe(commits, { window }));
      assert.equal(outcome(report), 'pending/not-established', code);
      assert.deepEqual(codes(report), [code]);
    }
  }
  const none = result(once(), ['seoul#1'], null);
  assert.equal(outcome(none), 'pending/not-established');
  assert.deepEqual(codes(none), ['no-observation']);
  assert.equal(none.attempts[0].commits, null, 'not observed is not zero');
});

test('the window has to reach two seconds past both ends of the attempts', () => {
  // Queued at 1 s, reported at 5 s.
  const { required } = result(once(), ['seoul#1'], null);
  assert.deepEqual(required, { from: iso(-1), to: iso(7) });
  const at = (from, to) => result(once(), ['seoul#1'], observe([commit('41', 'seoul#1', { at: iso(4) })], { window: { from: iso(from), to: iso(to) } }));
  assert.equal(at(-1, 7).status, 'pass');
  assert.deepEqual(codes(at(-0.999, 7)), ['window-starts-late']);
  assert.deepEqual(codes(at(-1, 6.999)), ['window-ends-early']);
});

test('the window has to cover the first attempt and the last report, not just one of the attempts', () => {
  // seoul#1 runs from 1 s to 5 s, seoul#2 from 6 s to 10 s.
  const at = (from, to) => result(twice(), ['seoul#2', 'seoul#1'], observe([commit('41', 'seoul#1', { at: iso(4) })], { window: { from: iso(from), to: iso(to) } }));
  assert.deepEqual(at(-1, 12).required, { from: iso(-1), to: iso(12) });
  assert.equal(outcome(at(-1, 12)), 'pass/committed-once');
  assert.deepEqual(codes(at(-1, 8)), ['window-ends-early'], 'closed after the first report, before the second');
  assert.deepEqual(codes(at(3, 12)), ['window-starts-late'], 'opened between the two');
  // A second report on the same change moves the end as well, also when busan's clock is slow.
  for (const offset of [0, -10_000]) {
    const s = once().applied(1, 1);
    for (const event of s.view().evidence) if (event.kind === 'receipt') event.peerAt += offset;
    assert.equal(result(s, ['seoul#1'], null).required.to, iso(8));
  }
});

test('two different commits settle it even while the window and an attempt are open', () => {
  const s = applied(scenario(), 1).send(2).arrived(2).read(2, 2);
  const report = result(s, ['seoul#1', 'seoul#2'], observe([commit('41'), commit('57', 'seoul#2')], { window: { to: null, complete: false } }));
  assert.equal(outcome(report), 'fail/committed-more-than-once');
  assert.deepEqual(codes(report), ['attempt-open', 'window-open'], 'more may still come');
});

test('a resend is a second attempt: each delivery passes, the operation does not', () => {
  const observation = observe([commit('41'), commit('57', 'seoul#2')]);
  const report = result(twice(), ['seoul#1', 'seoul#2'], observation);
  assert.deepEqual(report.attempts, [
    { id: 'seoul#1', delivery: { status: 'pass', verdict: 'applied' }, commits: 1 },
    { id: 'seoul#2', delivery: { status: 'pass', verdict: 'applied' }, commits: 1 }
  ]);
  assert.equal(outcome(report), 'fail/committed-more-than-once');
  // Forgetting to list the resend cannot turn that into a pass.
  const forgotten = result(twice(), ['seoul#1'], observation);
  assert.equal(outcome(forgotten), 'pending/not-established');
  assert.deepEqual(forgotten.unresolved, [{ code: 'commit-of-unlisted-attempt', change: 'seoul#2', count: 1 }]);
});

test('a late or repeated report on A does not settle B', () => {
  const s = once().send(2).arrived(2).read(2, 2).applied(1, 1).applied(1, 1);
  const report = result(s, ['seoul#1', 'seoul#2'], observe([commit('41')]));
  assert.equal(outcome(report), 'pending/not-established');
  assert.deepEqual(report.unresolved, [{ code: 'attempt-open', change: 'seoul#2' }]);
  assert.equal(report.required.to, null);
});

test('delivery verdicts and the result stand side by side', () => {
  // Reported twice, committed once.
  const doubled = result(once().applied(1, 1), ['seoul#1'], observe([commit('41')]));
  assert.equal(outcome(doubled), 'pass/committed-once');
  assert.deepEqual(doubled.attempts[0].delivery, { status: 'fail', verdict: 'applied-more-than-once' });
  // A committed, B was skipped as a duplicate.
  const s = once().send(2).arrived(2).read(2, 2).skipped(2, 2, 'duplicate');
  const guarded = result(s, ['seoul#1', 'seoul#2'], observe([commit('41')]));
  assert.equal(outcome(guarded), 'pass/committed-once');
  assert.deepEqual(guarded.attempts.map(a => [a.id, a.delivery.verdict, a.commits]), [['seoul#1', 'applied', 1], ['seoul#2', 'skipped', 0]]);
  // Reported as skipped, committed all the same.
  const skipped = result(scenario().send(1).arrived(1).read(1, 1).skipped(1, 1, 'not-relevant'), ['seoul#1'], observe([commit('41')]));
  assert.equal(outcome(skipped), 'pass/committed-once');
  assert.equal(skipped.attempts[0].delivery.verdict, 'skipped');
});

test('nothing committed because everything was skipped still fails this check, and says when not to use it', () => {
  const s = scenario().send(1).arrived(1).read(1, 1).skipped(1, 1, 'not-relevant');
  const report = result(s, ['seoul#1'], observe([]));
  assert.equal(outcome(report), 'fail/not-committed');
  assert.deepEqual(report.notes, [{ code: 'all-skipped' }]);
  // One attempt that claims to have applied it is enough to expect a commit.
  assert.deepEqual(result(once().send(2).arrived(2).read(2, 2).skipped(2, 2, 'duplicate'), ['seoul#1', 'seoul#2'], observe([])).notes, []);
});

test('one commit seen twice is one commit; one ID with two stories is refused', () => {
  const report = result(once(), ['seoul#1'], observe([commit('41'), commit('41'), commit('41')]));
  assert.equal(outcome(report), 'pass/committed-once');
  assert.deepEqual(report.commits, [{ id: '41', attempt: 'seoul#1', revision: null, at: iso(30), sightings: 3 }]);
  for (const more of [{ attempt: 'seoul#2' }, { at: iso(31) }, { revision: 'r1' }, { operation: null }, { attempt: null }]) {
    assert.throws(() => observe([commit('41'), commit('41', 'seoul#1', more)]), /commits\[1\] repeats a commit ID with different details/);
  }
});

test('an unclear commit is never the second one, and keeps a single one from passing', () => {
  const unclear = {
    'no operation': [commit('57', 'seoul#1', { operation: null }), 'commit-not-attributable'],
    'no change ID': [commit('57', null), 'commit-not-attributable'],
    'no time': [commit('57', 'seoul#1', { at: null }), 'commit-not-attributable'],
    'an attempt nobody listed': [commit('57', 'seoul#9'), 'commit-of-unlisted-attempt'],
    'another sender': [commit('57', 'daegu#1'), 'commit-of-unlisted-attempt'],
    'before the change was sent': [commit('57', 'seoul#1', { at: iso(-30) }), 'commit-time-impossible']
  };
  for (const [name, [row, code]] of Object.entries(unclear)) {
    for (const commits of [[commit('41'), row], [row]]) {
      const report = result(once(), ['seoul#1'], observe(commits));
      assert.equal(outcome(report), 'pending/not-established', name);
      assert.deepEqual(codes(report), [code], name);
      assert.equal(report.commits.length, commits.length - 1, name);
    }
    const settled = result(once(), ['seoul#1'], observe([commit('41'), row, commit('63')]));
    assert.equal(outcome(settled), 'fail/committed-more-than-once', name);
  }
  // Dated in the future, which only an open window can hold.
  const future = result(once(), ['seoul#1'], observe([commit('41'), commit('57', 'seoul#1', { at: iso(9000) })], { window: { to: null, complete: false } }));
  assert.equal(outcome(future), 'pending/not-established');
  assert.deepEqual(codes(future), ['window-open', 'commit-time-impossible']);
});

test('scope errors never echo identifiers from the command or the observation', () => {
  for (const options of [{ operation: '192.0.2.7' }, { source: 'raven1-plantedcode' }, { revision: '192.0.2.9' }]) {
    const observation = observe([], { revision: 'private-revision' });
    assert.throws(() => result(once(), ['seoul#1'], observation, options), error => {
      assert.ok(error instanceof ObservationError);
      assert.doesNotMatch(error.message, /192\.0\.2|plantedcode|private-revision/);
      return true;
    });
  }
});

test('an observation of something else is refused, never counted as zero', () => {
  const cases = [
    [observe([], { receiver: 'daegu' }), {}, /different receiver/],
    [observe([], { operation: 'invoice-43' }), {}, /does not match --operation/],
    [observe([], { source: 'staging-db' }), { source: 'orders-db' }, /does not match --source/],
    [observe([], { revision: 'r1' }), { revision: 'r2' }, /does not match --revision/],
    [observe([], { revision: 'r1' }), {}, /covers one revision only/]
  ];
  for (const [observation, options, message] of cases) {
    assert.throws(() => result(once(), ['seoul#1'], observation, options), error => {
      assert.ok(error instanceof ObservationError);
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /daegu|invoice-43|staging|r1/, 'the file is not quoted');
      return true;
    });
  }
  assert.equal(result(once(), ['seoul#1'], observe([commit('41')]), { source: 'orders-db' }).status, 'pass');
  // Attempts that went to two receivers have no single store to look at.
  const s = applied(scenario(), 1);
  const facts = attemptFacts(s.view(NOW), ['seoul#1']);
  assert.throws(() => judgeResult({ ...facts, attempts: [facts.attempts[0], { ...facts.attempts[0], id: 'seoul#2', to: 'daegu' }], operation: 'invoice-42' }), /different peers/);
  assert.throws(() => judgeResult({ ...facts, attempts: [], operation: 'invoice-42' }), /at least one/);
});

test('a revision selects its own commits; others are set aside in the open', () => {
  const rows = [commit('41', 'seoul#1', { revision: 'r1' }), commit('57', 'seoul#2', { revision: 'r2' })];
  const ask = (ids, revision, options) => result(twice(), ids, observe(rows, options), { revision });
  const second = ask(['seoul#2'], 'r2');
  assert.equal(outcome(second), 'pass/committed-once');
  assert.deepEqual(second.notes, [{ code: 'other-revision', count: 1 }]);
  assert.equal(second.commits[0].id, '57');
  const third = ask(['seoul#1', 'seoul#2'], 'r3');
  assert.equal(outcome(third), 'fail/not-committed');
  assert.deepEqual(third.notes, [{ code: 'other-revision', count: 2 }]);
  // A commit that does not say its revision may be the one that was asked about.
  const unknown = result(once(), ['seoul#1'], observe([commit('41')]), { revision: 'r1' });
  assert.deepEqual([outcome(unknown), ...codes(unknown)], ['pending/not-established', 'commit-not-attributable']);
  assert.throws(() => observe(rows, { revision: 'r2' }), /commits\[0\] belongs to another revision/);
});

test('commits of different revisions are never added up; one revision twice still is', () => {
  const row = (id, attempt, revision) => commit(id, attempt, revision ? { revision } : {});
  const ask = (rows, revision = null) => result(twice(), ['seoul#1', 'seoul#2'], observe(rows), { revision });
  const one = row('41', 'seoul#1', 'r1');
  const again = row('57', 'seoul#2', 'r1');
  const next = row('63', 'seoul#2', 'r2');
  const unsaid = row('70', 'seoul#2');
  // Two revisions, or one that is not said: neither two commits nor one.
  for (const rows of [[one, next], [one, unsaid], [one, again, next]]) {
    const report = ask(rows);
    assert.equal(outcome(report), 'pending/not-established');
    assert.deepEqual(report.unresolved, [{ code: 'several-revisions' }]);
  }
  assert.equal(outcome(ask([one, again])), 'fail/committed-more-than-once');
  assert.equal(outcome(ask([one, again, next], 'r1')), 'fail/committed-more-than-once');
  assert.equal(outcome(ask([one, again, next], 'r2')), 'pass/committed-once');
  assert.match(formatResult(ask([one, next])), /commit 41 for seoul#1 \(revision r1\)\n.*commit 63 for seoul#2 \(revision r2\)\n.*name one with --revision\nPENDING/);
  assert.match(formatResult(ask([one, one, next], 'r1')), /commit 41 for seoul#1 \(seen 2 times\)\n.*note: 1 commit\(s\) of another revision are not counted\nPASS/);
});

test('the span takes in both clocks, so an observer next to either node is covered', () => {
  // busan's clock runs 30 s behind, then 30 s ahead. Queued at 1 s, reported at 5 s on seoul's clock.
  const skewed = by => ['arrived', 'read', 'applied'].reduce((s, stage, i) => s.receipt(1, stage, { session: 1, peerAt: T0 + (3 + i) * 1000 + by }), scenario().send(1));
  const behind = result(skewed(-30_000), ['seoul#1'], null).required;
  assert.deepEqual(behind, { from: iso(3 - 30 - 2), to: iso(7) });
  const ahead = result(skewed(30_000), ['seoul#1'], null).required;
  assert.deepEqual(ahead, { from: iso(-1), to: iso(5 + 30 + 2) });
});

test('clocks that cannot both be right, and times that are missing, keep the result open', () => {
  const at = fields => scenario().send(1).arrived(1).read(1, 1).receipt(1, 'applied', { session: 1, ...fields });
  const one = observe([commit('41')]);
  for (const peerAt of [T0 - 3600_000, T0 + 3600_000, 1, 1e300]) {
    const report = result(at({ peerAt }), ['seoul#1'], one);
    assert.deepEqual([outcome(report), ...codes(report)], ['pending/not-established', 'clocks-disagree'], String(peerAt));
    assert.ok(report.required.to, 'an impossible time is not used');
  }
  const missing = result(at({ peerAt: null }), ['seoul#1'], one);
  assert.deepEqual([outcome(missing), ...codes(missing)], ['pending/not-established', 'attempt-time-missing']);
  // A report without the arrival or read before it: the start on busan's clock is unknown.
  const partial = result(scenario().send(1).applied(1, 1), ['seoul#1'], one);
  assert.deepEqual([outcome(partial), ...codes(partial)], ['pending/not-established', 'attempt-time-missing']);
  // Two commits do not depend on any clock.
  assert.equal(outcome(result(at({ peerAt: 1 }), ['seoul#1'], observe([commit('41'), commit('57')]))), 'fail/committed-more-than-once');
});

test('a clock step back cannot settle an operation with a window that closed before it started', () => {
  const s = once();
  const last = s.view().evidence.at(-1);
  last.at = last.peerAt = T0 - 20_000;
  const row = commit('41', 'seoul#1', { at: iso(-15) });
  for (const commits of [[], [row]]) {
    const r = result(s, ['seoul#1'], observe(commits, { window: { to: iso(-10) } }));
    assert.equal(outcome(r), 'pending/not-established');
    assert.ok(codes(r).includes('clock-went-back'));
    assert.deepEqual(r.required, { from: null, to: null });
    assert.match(formatResult(r), /clock went back/);
  }
  // Extra commits still count. The clock cannot turn two into one.
  assert.equal(outcome(result(s, ['seoul#1'], observe([commit('41'), commit('42')]))), 'fail/committed-more-than-once');
});

test('check each clock in its own log order, not in the order a sync replays receipts', () => {
  const check = s => result(s, ['seoul#1'], observe([commit('41')]));
  for (const field of ['at', 'peerAt']) {
    const s = once();
    s.view().evidence.at(-1)[field] = T0 + 2000;
    assert.deepEqual(codes(check(s)), ['clock-went-back'], field);
  }
  const replay = scenario().send(1)
    .receipt(1, 'applied', { session: 1, ref: 42, peerAt: T0 + 3000 })
    .receipt(1, 'read', { session: 1, ref: 41, peerAt: T0 + 2000 });
  assert.equal(outcome(check(replay)), 'pass/committed-once');
});

test('an observation made before a resend stays stale when clocks go back between attempts', () => {
  const first = commit('41', 'seoul#1', { at: iso(4) });
  const snapshot = commits => observe(commits, { window: { to: iso(9) } });
  assert.equal(result(once(), ['seoul#1'], snapshot([first])).status, 'pass');
  for (const fields of [['at'], ['peerAt'], ['at', 'peerAt']]) {
    const s = twice();
    // Both attempts look monotonic in isolation. Only the transition from A
    // to B shows the clock step. Check the log order regardless of CLI order.
    for (const event of s.view().evidence.filter(e => e.change === 'seoul#2')) {
      for (const field of fields) if (field in event) event[field] -= 20_000;
    }
    for (const ids of [['seoul#1', 'seoul#2'], ['seoul#2', 'seoul#1']]) {
      for (const rows of [[], [first]]) {
        const report = result(s, ids, snapshot(rows));
        assert.equal(report.status, 'pending');
        assert.ok(report.unresolved.some(r => r.code === 'clock-went-back' && r.change === 'seoul#2'));
        assert.deepEqual(report.required, { from: null, to: null });
      }
      const duplicate = result(s, ids, observe([first, commit('42', 'seoul#2')]));
      assert.equal(duplicate.verdict, 'committed-more-than-once');
    }
    assert.equal(result(s, ['seoul#1'], snapshot([first])).status, 'pass', 'unlisted changes stay out of scope');
  }
});

test('a late sync for the first attempt cannot move the clock of a second attempt back', () => {
  const s = scenario().send(1).send(2)
    .receipt(2, 'read', { session: 2, ref: 43, peerAt: T0 + 5000 })
    .receipt(2, 'applied', { session: 2, ref: 44, peerAt: T0 + 6000 })
    .receipt(1, 'read', { session: 1, ref: 41, peerAt: T0 + 3000 })
    .receipt(1, 'applied', { session: 1, ref: 42, peerAt: T0 + 4000 });
  assert.equal(result(s, ['seoul#2', 'seoul#1'], observe([commit('41')])).status, 'pass');
});

test('an unrelated log entry can show a clock step before or between attempts', () => {
  for (const field of ['at', 'peerAt']) {
    for (const beforeFirst of [false, true]) {
      const s = beforeFirst ? scenario() : once();
      s.session(1, 'inbox');
      s.view().evidence.at(-1)[field] = T0 + 51_000;
      applied(s, 2, 2);
      const ids = beforeFirst ? ['seoul#2'] : ['seoul#1', 'seoul#2'];
      const observed = observe(beforeFirst ? [] : [commit('41', 'seoul#1', { at: iso(4) })], { window: { to: iso(50) } });
      const r = result(s, ids, observed);
      assert.equal(r.status, 'pending', field);
      assert.ok(codes(r).includes('clock-went-back'));
    }
    // A later session cannot change the window that covered completed work.
    const s = once().session(2, 'inbox');
    s.view().evidence.at(-1)[field] = T0;
    assert.equal(result(s, ['seoul#1'], observe([commit('41')])).status, 'pass');
  }
});

test('correcting a fast clock can leave both logs increasing while a snapshot goes stale', () => {
  for (const fast of ['at', 'peerAt']) {
    const s = scenario().send(1);
    // The first two receipts see a 50 s offset. By the time of the report
    // both clocks agree, but a snapshot at 90 s could be from real second 40.
    for (const [stage, sec] of [['arrived', 2], ['read', 3], ['applied', 60]]) {
      const at = T0 + sec * 1000;
      s.receipt(1, stage, { session: 1, at, peerAt: at, [fast]: at + (sec < 60 ? 50_000 : 0) });
    }
    const at = end => result(s, ['seoul#1'], observe([commit('41', 'seoul#1', { at: iso(54) })], { window: { to: iso(end) } }));
    assert.deepEqual(codes(at(90)), ['window-ends-early'], fast);
    assert.equal(at(90).required.to, iso(112));
    assert.equal(at(112).status, 'pass', 'a fresh observation can settle it');
  }
});

test('a clock known to be wrong cannot rule out two identified commits in the observed window', () => {
  for (const offset of [-30, -120]) {
    const s = scenario().send(1).arrived(1);
    for (const [stage, sec] of [['read', 4], ['applied', 10]]) {
      s.receipt(1, stage, { session: 1, at: T0 + sec * 1000, peerAt: T0 + (sec + offset) * 1000 });
    }
    const rows = ['41', '42'].map((id, i) => commit(id, 'seoul#1', { at: iso(offset + 5 + i) }));
    const check = commits => result(s, ['seoul#1'], observe(commits, { window: { from: iso(-150) } }));
    assert.equal(check(rows).verdict, 'committed-more-than-once');
    assert.equal(check([rows[0], rows[0]]).status, 'pending');
    assert.equal(check([rows[0], { ...rows[1], attempt: null }]).status, 'pending');
    assert.equal(check([]).status, 'pending');
  }
});

test('the tail of a bounded sync can omit the arrival and an earlier read', () => {
  // Only the second read and the final report survived the sync limit. The
  // receiver clock is behind, and a commit can predate the surviving read.
  const s = scenario().send(1)
    .receipt(1, 'read', { via: 'sync', session: 2, peerAt: T0 - 20_000 })
    .receipt(1, 'applied', { via: 'sync', session: 2, peerAt: T0 - 18_000 });
  const snapshot = observe([], { window: { from: iso(-23) } });
  const r = result(s, ['seoul#1'], snapshot);
  assert.equal(r.verdict, 'not-established');
  assert.ok(codes(r).includes('attempt-time-missing'));
  assert.equal(r.attempts[0].delivery.verdict, 'applied');
  assert.equal(result(s, ['seoul#1'], observe([commit('41'), commit('42')])).verdict, 'committed-more-than-once');
});

test('attempts: only changes this node sent, and a duplicate arrival later on does not matter', () => {
  const view = once().arrived(1, { dup: true, peerAt: 1 }).view(NOW);
  const { attempts } = attemptFacts(view, ['seoul#1']);
  assert.deepEqual(attempts, [{ id: 'seoul#1', to: 'busan', delivery: { status: 'pass', verdict: 'applied' }, startedAt: T0 + 1000, settledAt: T0 + 5000, clock: 'ok' }]);
  assert.throws(() => attemptFacts(view, ['seoul#2']), /No sent change has the ID "seoul#2"/);
  view.changes.set('busan#1', { id: 'busan#1', dir: 'in', peer: BUSAN, seq: 1, kind: 'note', text: 'synthetic', refs: [], at: T0 });
  assert.throws(() => attemptFacts(view, ['busan#1']), /No sent change/);
});

test('a reference is shown, never merged: it may be a resend or anything else', () => {
  const view = twice().view(NOW);
  view.changes.get('seoul#2').refs = ['seoul#1'];
  const report = judgeResult({ ...attemptFacts(view, ['seoul#1']), operation: 'invoice-42', observation: observe([commit('41')]) });
  assert.equal(outcome(report), 'pass/committed-once');
  assert.deepEqual(report.attempts.map(a => a.id), ['seoul#1']);
  assert.deepEqual(report.notes, [{ code: 'unlisted-reference', change: 'seoul#2' }]);
  assert.match(formatResult(report), /note: seoul#2 refers to a listed change; if it was another attempt, list it too/);
});

test('a file that is damaged, vague or contradicts itself is refused without quoting it', () => {
  const good = document([commit('41')]);
  const edit = change => { const copy = structuredClone(good); change(copy); return JSON.stringify(copy); };
  const PLANTED = 'planted-secret';
  const bad = [
    ['', /not valid JSON/],
    [`{"schema": ${PLANTED}`, /not valid JSON/],
    ['null', /must be an object/],
    ['[]', /must be an object/],
    [edit(d => { d.schema = PLANTED; }), /must have the schema/],
    [edit(d => { d[PLANTED] = 1; }), /The observation has a field/],
    [edit(d => { delete d.source; }), /needs "source"/],
    [edit(d => { d.receiver = 'https://planted-secret.invalid'; }), /receiver must be/],
    [edit(d => { d.operation = `${PLANTED} 42`; }), /operation must be/],
    [edit(d => { d.operation = 42; }), /operation must be/],
    [edit(d => { d.window = null; }), /window must be an object/],
    [edit(d => { d.window.from = null; }), /window\.from must be a time/],
    [edit(d => { d.window.from = '2026-12-16T09:00:00'; }), /window\.from must be a time with a zone/],
    [edit(d => { d.window.from = '2026-02-30T09:00:00Z'; }), /window\.from must be a time/],
    [edit(d => { d.window.to = PLANTED; }), /window\.to must be a time/],
    [edit(d => { d.window.to = 1797411600000; }), /window\.to must be a time/],
    [edit(d => { d.window.to = iso(-61); }), /ends before it starts/],
    [edit(d => { d.window.to = null; }), /without an end cannot be complete/],
    [edit(d => { d.window.complete = 'true'; }), /complete must be true or false/],
    [edit(d => { d.commits = { 0: PLANTED }; }), /commits must be a list/],
    [edit(d => { d.commits = [PLANTED]; }), /commits\[0\] must be an object/],
    [edit(d => { d.commits[0].id = 41; }), /commits\[0\]\.id must be a string/],
    [edit(d => { d.commits[0].id = 'seoul#1'; }), /commits\[0\]\.id must be/],
    [edit(d => { d.commits[0].id = 'invoice-42'; }), /own ID for that one commit/],
    [edit(d => { delete d.commits[0].attempt; }), /commits\[0\] needs "attempt"/],
    [edit(d => { d.commits[0].attempt = PLANTED; }), /commits\[0\]\.attempt must be a change ID/],
    [edit(d => { d.commits[0].atempt = 'seoul#1'; }), /commits\[0\] has a field/],
    [edit(d => { d.commits[0].operation = 'invoice-43'; }), /commits\[0\] belongs to another operation/],
    [edit(d => { d.commits[0].at = iso(61); }), /commits\[0\] lies outside the window/],
    [edit(d => { d.commits[0].at = iso(-61); }), /commits\[0\] lies outside the window/],
    [JSON.stringify(good).replace('"commits":', '"commits":[],"commits":'), /same field twice/],
    [JSON.stringify(good).replace('"complete":true', '"complete":false,"compl\\u0065te":true'), /same field twice/],
    [JSON.stringify(document(Array.from({ length: 1001 }, (_, i) => commit(String(i + 1))))), /at most 1000/],
    [' '.repeat(1024 * 1024 + 1), /larger than 1 MiB/],
    [Buffer.from([0x7b, 0xc3, 0x28, 0x7d]), /not UTF-8/]
  ];
  for (const [input, message] of bad) {
    assert.throws(() => parseObservation(input), error => {
      assert.ok(error instanceof ObservationError, `${message}: ${error.stack}`);
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /planted|invoice|seoul#1"/);
      return true;
    }, String(message));
  }
});

test('what Windows PowerShell writes is read: a byte order mark, or UTF-16', () => {
  const text = JSON.stringify(document([commit('41')]), null, 2).replaceAll('\n', '\r\n');
  const expected = parseObservation(text);
  assert.deepEqual(parseObservation(Buffer.from(text)), expected);
  assert.deepEqual(parseObservation(Buffer.from(`\ufeff${text}`)), expected);
  assert.deepEqual(parseObservation(Buffer.from(`\ufeff${text}`, 'utf16le')), expected);
});

test('every combination agrees with a second, separately written reading of the rules', () => {
  // seoul#1 is always settled; seoul#2 may be settled, open or not listed.
  const settledB = twice().view(NOW);
  const openB = once().send(2).arrived(2).read(2, 2).view(NOW);
  const setups = [[settledB, ['seoul#1', 'seoul#2']], [openB, ['seoul#1', 'seoul#2']], [settledB, ['seoul#1']]];
  const windows = [{}, { complete: false }, { to: null, complete: false }, { to: iso(6) }, { from: iso(2) }, { from: iso(2), to: iso(6), complete: false }];
  const rows = [
    commit('41', 'seoul#1', { at: iso(4) }),
    commit('41', 'seoul#1', { at: iso(4) }),
    commit('57', 'seoul#2', { at: iso(5) }),
    commit('63', 'seoul#1', { at: iso(5) }),
    commit('70', null, { at: iso(5) }),
    commit('71', 'seoul#1', { at: iso(5), operation: null }),
    commit('72', 'seoul#8', { at: iso(5) })
  ];
  const seen = {};
  for (const [view, ids] of setups) {
    const facts = attemptFacts(view, ids);
    for (const window of windows) {
      for (let mask = 0; mask < 2 ** rows.length; mask += 1) {
        const chosen = rows.filter((_, i) => mask & (1 << i));
        const report = judgeResult({ ...facts, operation: 'invoice-42', observation: observe(chosen, { window }) });
        const clear = new Set(chosen.filter(row => row.operation && ids.includes(row.attempt)).map(row => row.id)).size;
        const doubt = chosen.some(row => !row.operation || !ids.includes(row.attempt));
        const closed = view === settledB && window.complete !== false && window.from === undefined && window.to === undefined;
        const expected = clear >= 2 ? 'committed-more-than-once'
          : doubt || !closed ? 'not-established' : ['not-committed', 'committed-once'][clear];
        assert.equal(report.verdict, expected, JSON.stringify({ ids, window, chosen }));
        assert.equal(report.unresolved.length > 0, doubt || !closed);
        assert.equal(report.commits.length, clear);
        seen[report.verdict] = (seen[report.verdict] ?? 0) + 1;
      }
    }
  }
  assert.equal(Object.values(seen).reduce((sum, count) => sum + count), 3 * 6 * 128);
  assert.equal(Object.keys(seen).length, 4, JSON.stringify(seen));
});

test('the text gives the scope, both verdicts and what is missing', () => {
  const pass = result(once().send(2).arrived(2).read(2, 2).skipped(2, 2, 'duplicate'), ['seoul#1', 'seoul#2'], observe([commit('41'), commit('41')]));
  assert.equal(formatResult(pass), [
    'crowstamp · result of invoice-42 on busan',
    'seoul#1   delivery pass (applied)   commits 1',
    'seoul#2   delivery pass (skipped)   commits 0',
    `        observation from ${iso(-60)} to ${iso(60)}, source given as orders-db`,
    '          · commit 41 for seoul#1 (seen 2 times)',
    'PASS · one commit in this observation'
  ].join('\n'));
  const pending = result(once().send(2).arrived(2), ['seoul#1', 'seoul#2'], null, { revision: 'r1' });
  assert.equal(formatResult(pending, { ascii: true }), [
    'crowstamp - result of invoice-42 (revision r1) on busan',
    'seoul#1   delivery pass (applied)',
    'seoul#2   delivery pending (arrived-awaiting-read)',
    '        ... seoul#2 has no reported outcome yet, so it may still commit',
    '        ... no observation: pass one with --observed <file>',
    `          it has to cover ${iso(-1)} to the last report`,
    'PENDING - not established'
  ].join('\n'));
  const many = result(once(), ['seoul#1'], observe(Array.from({ length: 1000 }, (_, i) => commit(String(i + 1)))));
  assert.match(formatResult(many), /commit 10 for seoul#1\n {10}· and 990 more\nFAIL · 1000 different commits in this observation$/);
  const open = result(once(), ['seoul#1'], observe([commit('41')], { window: { to: null, complete: false } }));
  assert.match(formatResult(open), /observation from \S+ on, not ended, source given as orders-db\n[\s\S]*… the observation has not ended\n {10}it has to cover \S+ to \S+\nPENDING/);
  for (const report of [pass, pending, many, open]) assert.deepEqual(scanForLeaks([formatResult(report), report]), []);
});

test('the file and the output shown in the README are real', () => {
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const [, file] = /```json\n(\{\n {2}"schema": "crowstamp\.observation\/1"[\s\S]*?)```/.exec(readme);
  const [, shown] = /```text\n(crowstamp · result of [\s\S]*?)\n```/.exec(readme);
  const at = time => Date.parse(`2026-12-29T${time}Z`);
  const attempt = (id, startedAt, settledAt) => ({ id, to: 'busan', delivery: { status: 'pass', verdict: 'applied' }, startedAt, settledAt, clock: 'ok' });
  const report = judgeResult({
    node: 'seoul',
    now: at('03:20:01'),
    attempts: [attempt('seoul#5', at('03:11:00'), at('03:12:01')), attempt('seoul#6', at('03:15:00'), at('03:16:01'))],
    operation: 'invoice-5',
    observation: parseObservation(file)
  });
  assert.equal(formatResult(report), shown);
  assert.deepEqual(report.unresolved, []);
});

test('the command refuses what it cannot use, quotes no path or content, and tells an older node apart', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'crowstamp-result-'));
  const store = new Store(path.join(dir, 'sensitive-folder'));
  store.init({ label: 'seoul' });
  let answer = () => { throw new ControlError('forbidden', '"attempts" is not available to admin connections.'); };
  const asked = [];
  const server = await serveControl(store.home, store.token(), {
    open: role => ({ role, hello: { node: 'seoul' } }),
    call: (_, method, params) => { asked.push([method, params]); return answer(); },
    close() {}
  });
  t.after(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const file = (name, text) => {
    const at = path.join(dir, name);
    writeFileSync(at, text);
    return at;
  };
  const good = file('good.json', JSON.stringify(document([commit('41')])));
  const run = async (args, code, message, options) => {
    const done = await cli(['result', ...args, '--home', store.home], options);
    const label = `${args.join(' ')}: ${done.stdout}${done.stderr}`;
    assert.equal(done.code, code, label);
    assert.match(done.stdout + done.stderr, message, label);
    assert.doesNotMatch(done.stdout + done.stderr, /sensitive-folder|crowstamp-result-|planted/, label);
    return done;
  };
  const ask = ['seoul#1', '--operation', 'invoice-42'];
  await Promise.all([
    run([], 64, /Usage: crowstamp result/),
    run(['seoul#1'], 64, /Name the operation/),
    run(['planted', '--operation', 'invoice-42'], 64, /List 1-16 changes/),
    run([...Array.from({ length: 17 }, (_, i) => `seoul#${i + 1}`), '--operation', 'invoice-42'], 64, /List 1-16 changes/),
    run(['seoul#1', '--operation', 'planted key'], 64, /--operation takes/),
    run([...ask, '--operation', 'invoice-43'], 64, /Give --operation once/),
    run([...ask, '--observed', good, '--observed', good], 64, /Give --observed once/),
    run([...ask, '--peer', 'busan'], 64, /Usage: crowstamp result/),
    run([...ask, '--observed', path.join(dir, 'planted.json')], 3, /Could not read the observation \(ENOENT\)/),
    run([...ask, '--observed', dir], 3, /Could not read the observation \(EISDIR\)/),
    run([...ask, '--observed', file('big.json', ' '.repeat(1024 * 1024 + 1))], 3, /larger than 1 MiB/),
    run([...ask, '--observed', file('bad.json', '{"planted"')], 3, /not valid JSON/)
  ]);
  assert.deepEqual(asked, [], 'a bad question never reaches the node');

  await run([...ask, '--observed', good], 3, /older than this command. Restart it/);
  assert.deepEqual(asked, [['attempts', { ids: ['seoul#1'] }]]);
  answer = () => attemptFacts(once().view(NOW), ['seoul#1']);
  const report = JSON.parse((await run([...ask, '--json', '--observed', '-'], 0, /committed-once/, { input: JSON.stringify(document([commit('41')])) })).stdout);
  assert.equal(report.schema, 'crowstamp.result/1');
  await run([...ask, '--observed', good, '--source', 'other-db'], 3, /does not match --source/);
  const mismatch = await run(['seoul#1', '--operation', '192.0.2.7', '--observed', good], 3, /does not match --operation/);
  assert.doesNotMatch(mismatch.stderr, /192\.0\.2\.7/);
  // The last check on output also covers names taken from the command line and the file.
  await run(['seoul#1', '--operation', '192.0.2.7'], 3, /output withheld: it matched ipv4/);
});
