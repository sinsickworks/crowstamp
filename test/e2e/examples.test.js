// The examples run against real nodes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { ROOT } from '../../scripts/cluster.js';
import { task, testCluster, untilUnread, untilVerdict } from '../helpers/e2e.js';

let cluster;
let seoul;
let busan;

function run(script, args, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'examples', script), ...args], { cwd: ROOT, windowsHide: true });
    let out = '';
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk; stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { out += chunk; });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${script} timed out`)); }, timeoutMs);
    child.on('close', code => { clearTimeout(timer); resolve({ code, out, stdout }); });
  });
}

const hasSqlite = await import('node:sqlite').then(() => true, () => false);

before(async () => {
  cluster = testCluster('examples');
  seoul = await cluster.node('seoul');
  busan = await cluster.node('busan');
  await cluster.pair(seoul, busan);
});

after(() => cluster.close());

test('the delivery gate exits with the verdict, and the scripted agent settles it', async () => {
  const a = await seoul.agent();
  await a.must('send', task(1));
  await a.must('send', { to: 'busan', kind: 'question', text: 'Synthetic question: which schema version?' });
  await untilUnread(busan, 2);
  const pending = await run('delivery-gate.js', ['--home', seoul.home, '--peer', 'busan']);
  assert.equal(pending.code, 2, pending.out);
  assert.match(pending.out, /PENDING · 0 fail · 0 pass · 2 pending/);

  const agent = await run('scripted-agent.js', ['--home', busan.home, '--once']);
  assert.equal(agent.code, 0, agent.out);
  assert.match(agent.out, /seoul#1 from seoul: task/);
  assert.match(agent.out, /Every received change is applied or skipped/);
  await untilVerdict(a, 'seoul#1', 'applied');
  await untilVerdict(a, 'seoul#2', 'skipped');

  const passed = await run('delivery-gate.js', ['--home', seoul.home, '--peer', 'busan']);
  assert.equal(passed.code, 0, passed.out);
  assert.match(passed.out, /PASS · 0 fail · 2 pass · 0 pending/);
  await a.close();
});

test('the restart example: one report can stand for no commit, one or two, and a resend for two passes', { skip: !hasSqlite && 'needs node:sqlite' }, async () => {
  const { code, out, stdout } = await run('result-restart.js', ['--json'], 90_000);
  assert.equal(code, 0, out);
  const { ok, results } = JSON.parse(stdout);
  assert.equal(ok, true);
  assert.deepEqual(results.map(({ report }) => [report.attempts.map(item => item.delivery.verdict).join('+'), report.commits.length, report.verdict]), [
    ['applied', 0, 'not-committed'],
    ['applied', 1, 'committed-once'],
    ['applied', 2, 'committed-more-than-once'],
    ['applied', 1, 'committed-once'],
    ['applied+applied', 2, 'committed-more-than-once'],
    ['applied+skipped', 1, 'committed-once'],
    [results[6].report.attempts[0].delivery.verdict, 1, 'not-established']
  ]);
  assert.equal(results[6].report.attempts[0].delivery.status, 'pending');
  // Every commit names the change whose worker made it, as the ledger recorded it.
  for (const { changes, report } of results) for (const commit of report.commits) assert.ok(changes.includes(commit.attempt));
});
