// "crowstamp result" on real nodes: the attempts and their times come from real
// receipts, the observation from a file or a pipe. The commits are written by
// the test; examples/result-restart.js has the ones a database really made.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { judgeResult, parseObservation, scanForLeaks } from '../../src/index.js';
import { testCluster, untilUnread, untilVerdict } from '../helpers/e2e.js';

const PLANTED = 'PLANTED-PRIVATE-PHRASE';
const outputs = [];
let cluster;
let seoul;
let busan;
let a;
let b;
let started;

before(async () => {
  cluster = testCluster('result');
  seoul = await cluster.node('seoul');
  busan = await cluster.node('busan');
  await cluster.pair(seoul, busan);
  a = await seoul.agent();
  b = await busan.agent();
  started = new Date(Date.now() - 10_000).toISOString();
});

after(() => cluster.close());

const commit = (id, attempt) => ({ id, operation: 'invoice-42', attempt, at: new Date().toISOString() });

/** What an observer next to the store would write now. */
const observation = (commits, { window, ...more } = {}) => JSON.stringify({
  schema: 'crowstamp.observation/1', receiver: 'busan', source: 'orders-db', operation: 'invoice-42',
  window: { from: started, to: new Date().toISOString(), complete: true, ...window }, commits, ...more
});

async function ask(ids, observed, ...args) {
  const run = extra => seoul.cli(['result', ...ids, '--operation', 'invoice-42', ...(observed ? ['--observed', '-'] : []), ...args, ...extra], { input: observed });
  const [machine, human] = await Promise.all([run(['--json']), run([])]);
  outputs.push(machine.stdout, machine.stderr, human.stdout, human.stderr);
  assert.equal(human.code, machine.code, human.stdout + human.stderr);
  const report = machine.stdout ? JSON.parse(machine.stdout) : null;
  return { code: machine.code, report, text: human.stdout, error: machine.stderr, codes: report?.unresolved.map(item => item.code) };
}

// A timer can fire a millisecond early by the clock that dates the observation.
const until = async time => sleep(Math.max(0, Date.parse(time) - Date.now()) + 20);

test('the window comes from real receipts, and only an observation that covers it decides', async () => {
  const before = Date.now();
  await a.must('send', { to: 'busan', kind: 'task', text: `Synthetic: pay invoice-42. ${PLANTED}` });
  await untilUnread(busan, 1);
  await b.must('inbox');
  const working = await ask(['seoul#1'], observation([commit('41', 'seoul#1')]));
  assert.deepEqual([working.code, ...working.codes], [2, 'attempt-open'], 'committed, not reported');

  await b.must('apply', { id: 'seoul#1' });
  const { status, verdict } = await untilVerdict(a, 'seoul#1', 'applied');
  const reported = Date.now();
  const none = await ask(['seoul#1'], null);
  assert.deepEqual([none.code, ...none.codes], [2, 'no-observation']);
  assert.deepEqual(none.report.attempts, [{ id: 'seoul#1', delivery: { status, verdict }, commits: null }]);
  const { from, to } = none.report.required;
  assert.ok(Date.parse(from) >= before - 2_100 && Date.parse(from) <= before + 1_000, from);
  assert.ok(Date.parse(to) >= reported - 2_000 && Date.parse(to) <= reported + 2_100, to);

  const early = await ask(['seoul#1'], observation([commit('41', 'seoul#1')], { window: { to: new Date(Date.parse(to) - 1).toISOString() } }));
  assert.deepEqual([early.code, ...early.codes], [2, 'window-ends-early']);
  await until(to);
  const [zero, one, two, open] = await Promise.all([
    ask(['seoul#1'], observation([])),
    ask(['seoul#1'], observation([commit('41', 'seoul#1')])),
    ask(['seoul#1'], observation([commit('41', 'seoul#1'), commit('57', 'seoul#1')])),
    ask(['seoul#1'], observation([commit('41', 'seoul#1')], { window: { to: null, complete: false } }))
  ]);
  assert.deepEqual([zero.code, zero.report.verdict], [1, 'not-committed']);
  assert.deepEqual([one.code, one.report.verdict], [0, 'committed-once']);
  assert.deepEqual([two.code, two.report.verdict], [1, 'committed-more-than-once']);
  assert.deepEqual([open.code, ...open.codes], [2, 'window-open']);
  assert.match(one.text, /seoul#1 {3}delivery pass \(applied\) {3}commits 1\n[\s\S]*PASS · one commit in this observation\n$/);
});

test('a resend is only an attempt once it is listed, and then it has to report too', async () => {
  const stale = observation([commit('41', 'seoul#1')]);
  await a.must('send', { to: 'busan', kind: 'task', text: 'Synthetic: pay invoice-42, again.', refs: ['seoul#1'] });
  await untilUnread(busan, 1);
  const alone = await ask(['seoul#1'], stale);
  assert.deepEqual([alone.code, alone.report.notes], [0, [{ code: 'unlisted-reference', change: 'seoul#2' }]]);
  const both = await ask(['seoul#1', 'seoul#2'], stale);
  assert.deepEqual([both.code, ...both.codes], [2, 'attempt-open']);

  await b.must('inbox');
  await b.must('skip', { id: 'seoul#2', reason: 'duplicate' });
  await untilVerdict(a, 'seoul#2', 'skipped');
  const late = await ask(['seoul#1', 'seoul#2'], stale);
  assert.deepEqual([late.code, ...late.codes], [2, 'window-ends-early'], 'an observation from before the resend');
  await until(late.report.required.to);
  const guarded = await ask(['seoul#1', 'seoul#2'], observation([commit('41', 'seoul#1')]));
  assert.equal(guarded.code, 0, guarded.text);
  assert.deepEqual(guarded.report.attempts.map(item => [item.id, item.delivery.verdict, item.commits]), [['seoul#1', 'applied', 1], ['seoul#2', 'skipped', 0]]);
  // The agent said "skipped". The store says otherwise, and the store counts.
  const doubled = await ask(['seoul#1', 'seoul#2'], observation([commit('41', 'seoul#1'), commit('57', 'seoul#2')]));
  assert.deepEqual([doubled.code, doubled.report.verdict], [1, 'committed-more-than-once']);
  assert.equal(doubled.report.attempts[1].delivery.status, 'pass');
});

test('files, refusals, and the same answer after the sending node restarts', async () => {
  const file = path.join(cluster.dir, 'observed.json');
  const text = observation([commit('41', 'seoul#1')]);
  // As "> observed.json" writes it in Windows PowerShell.
  writeFileSync(file, `\ufeff${text}`, 'utf16le');
  const read = () => seoul.cli(['result', 'seoul#1', 'seoul#2', '--operation', 'invoice-42', '--source', 'orders-db', '--observed', file, '--json']);
  const first = await read();
  assert.equal(first.code, 0, first.stderr);
  await a.close();
  await seoul.restart();
  const kept = () => readdirSync(seoul.home).sort().map(name => [name, readFileSync(path.join(seoul.home, name), 'utf8')]);
  const before = kept();
  const second = await read();
  assert.equal(second.stdout, first.stdout);
  assert.deepEqual(kept(), before, 'asking only reads');
  // The same through the library, as the README describes it.
  const facts = await seoul.admin('attempts', { ids: ['seoul#1', 'seoul#2'] });
  assert.deepEqual(judgeResult({ ...facts, operation: 'invoice-42', source: 'orders-db', observation: parseObservation(text) }), JSON.parse(first.stdout));
  outputs.push(first.stdout);

  const refused = await Promise.all([
    ask(['seoul#1'], observation([], { receiver: 'daegu' })),
    ask(['seoul#1'], observation([], { operation: 'invoice-43' })),
    ask(['seoul#1'], observation([]), '--source', 'staging-db'),
    ask(['seoul#1'], observation([], { [PLANTED]: seoul.home })),
    ask(['seoul#9'], null),
    ask(['busan#1'], null)
  ]);
  for (const { code, report, error } of refused) {
    assert.equal(code, 3, error);
    assert.equal(report, null);
  }
  assert.match(refused[4].error, /No sent change has the ID "seoul#9"/);
});

test('no output holds message text, a path or anything else private', () => {
  assert.ok(outputs.length > 60);
  for (const text of outputs) assert.deepEqual(scanForLeaks(text, [PLANTED, seoul.home, cluster.dir]), [], text);
});
