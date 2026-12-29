import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkTask, scanForLeaks } from '../../src/index.js';
import { settle, testCluster, untilUnread, untilVerdict } from '../helpers/e2e.js';

const body = 'PRIVATE synthetic task';
const artifact = { commit: 'ab'.repeat(20), run: 'build-42', tests: 'passed' };
const request = { kind: 'task', to: 'busan', text: body };

async function pair(t) {
  const cluster = testCluster('tasks');
  t.after(() => cluster.close());
  const seoul = await cluster.node('seoul');
  const busan = await cluster.node('busan');
  await cluster.pair(seoul, busan);
  const a = await seoul.agent();
  const b = await busan.agent();
  return { cluster, seoul, busan, a, b };
}

test('a task survives worker exit, two-way answers, a retry and both nodes restarting', async t => {
  const { cluster, seoul, busan, a, b } = await pair(t);
  assert.deepEqual((await a.must('thread')).data.tasks, []);
  const { data: root } = await a.must('send', request);
  assert.equal(root.task, 'seoul#1');
  await untilUnread(busan, 1);
  const first = (await b.must('inbox')).data.changes[0];
  assert.equal(first.task, root.id);
  assert.equal(first.resumed, false);
  await b.close();
  await untilUnread(busan, 1);
  const next = await busan.agent({ modern: true });
  const list = await next.must('thread');
  assert.equal(list.data.tasks[0].open, 1);
  assert.equal(list.data.tasks[0].task, root.id);
  assert.equal(list.data.tasks[0].last.state, 'unread');
  assert.deepEqual(scanForLeaks(list.text, ['PRIVATE']), []);
  const reopened = await next.must('inbox');
  assert.equal(reopened.data.changes[0].resumed, true);
  assert.match(reopened.text, /Reopened/);
  const id = root.id;
  for (const bad of [{}, { commit: 'not-a-hash' }, { tests: 'passed' }, { run: 'http://invalid.test' }, { ...artifact, extra: true }]) {
    assert.equal((await next.call('apply', { id, artifact: bad })).ok, false);
  }
  await next.must('apply', { id, artifact });
  await untilVerdict(a, id, 'applied');
  const answer = (await next.must('send', { to: 'seoul', replyTo: id, text: 'PRIVATE answer' })).data;
  assert.equal(answer.task, id);
  await untilUnread(seoul, 1);
  const receiverView = (await next.must('thread', { id })).data;
  assert.deepEqual(receiverView.entries[0].artifact, artifact);
  const thread = (await a.must('thread', { id: answer.id })).data;
  assert.deepEqual(thread.entries.map(item => item.kind), ['task', 'answer']);
  assert.deepEqual(thread.entries[0].artifact, artifact);
  assert.deepEqual(scanForLeaks(thread, ['PRIVATE']), []);
  assert.equal((await a.must('inbox')).data.changes[0].replyTo, id, 'thread does not mark mail read');
  await a.must('apply', { id: answer.id });
  const followup = (await a.must('send', { to: 'busan', replyTo: answer.id, text: 'Review received.' })).data;
  assert.equal(followup.task, id);
  const ordinary = (await a.must('send', { to: 'busan', text: body, refs: [id] })).data;
  assert.equal(ordinary.task, undefined);
  assert.equal((await a.call('retry', { id: ordinary.id })).ok, false);
  assert.equal((await next.call('retry', { id })).ok, false);
  const other = await cluster.node('gwangju');
  await cluster.pair(seoul, other);
  assert.equal((await a.call('send', { to: other.label, text: 'no', replyTo: answer.id })).ok, false);
  const retry = (await a.must('retry', { id })).data;
  assert.equal(retry.task, id);
  assert.equal(retry.retryOf, id);
  await untilUnread(busan, 3);
  const batch = (await next.must('inbox')).data.changes;
  const again = batch.find(item => item.id === retry.id);
  assert.equal(again.text, body);
  assert.equal(again.retryOf, id);
  await next.must('skip', { id: again.id, reason: 'duplicate' });
  await untilVerdict(a, again.id, 'skipped');
  await a.close();
  await next.close();
  await seoul.restart();
  await busan.restart();
  await cluster.reconnect(seoul, busan);
  const savedList = await seoul.cli(['thread', '--json']);
  assert.equal(savedList.code, 0, savedList.stderr);
  const [summary] = JSON.parse(savedList.stdout).tasks;
  assert.equal(summary.task, root.id);
  assert.equal(summary.attempts, 2);
  assert.equal(summary.messages, 4);
  assert.equal(summary.open, 1, 'one unanswered followup still needs attention');
  const saved = await seoul.cli(['thread', retry.id, '--json']);
  assert.equal(saved.code, 0, saved.stderr);
  const report = JSON.parse(saved.stdout);
  assert.deepEqual(report.attempts, [id, retry.id]);
  assert.deepEqual(report.entries.map(e => e.id), [id, answer.id, followup.id, retry.id]);
  assert.deepEqual(report.entries[0].artifact, artifact);
  assert.deepEqual(scanForLeaks(saved.stdout, ['PRIVATE']), []);
  assert.ok((await seoul.cli(['thread', id])).stdout.includes(artifact.run));
  const taskView = JSON.parse((await seoul.cli(['result', '--task', answer.id, '--json'])).stdout);
  assert.equal(taskView.operation, id);
  assert.deepEqual(taskView.attempts.map(item => item.id), [id, retry.id]);
  const gen = (await busan.peer('seoul')).session.gen;
  const queued = await seoul.cli(['retry', retry.id, '--json']);
  assert.equal(queued.code, 0, queued.stderr);
  assert.equal(JSON.parse(queued.stdout).task, id);
  await untilUnread(busan, 3);
  assert.equal((await busan.peer('seoul')).session.gen, gen, 'CLI retry does not create a new agent session');
  assert.equal((await seoul.cli(['result', id, '--task', id])).code, 64);
  assert.equal((await seoul.cli(['result', '--task', id, '--operation', 'other'])).code, 64);
  assert.equal((await busan.cli(['result', '--task', id])).code, 3);
  await seoul.admin('forget', { peer: 'busan' });
  assert.deepEqual(JSON.parse((await seoul.cli(['thread', '--json'])).stdout).tasks, []);
  assert.equal((await seoul.cli(['thread', id])).code, 3);
  assert.equal((await seoul.cli(['retry', id])).code, 3);
});

test('lost receipts recover the reported artifact before an offline retry is allowed', async t => {
  const cluster = testCluster('tasks-sync');
  t.after(() => cluster.close());
  const seoul = await cluster.node('seoul');
  const busan = await cluster.node('busan', { faults: 'drop-receipts' });
  await cluster.pair(seoul, busan);
  assert.equal((await seoul.peer('busan')).tasks, true);
  const a = await seoul.agent();
  const b = await busan.agent();
  const { id } = (await a.must('send', request)).data;
  await untilUnread(busan, 1);
  await b.must('inbox');
  await b.must('apply', { id, artifact });
  await b.close();
  await untilVerdict(a, id, 'awaiting-arrival');
  const noReceipt = await a.call('retry', { id });
  assert.equal(noReceipt.ok, false);
  assert.match(noReceipt.text, /automatic resend/);
  await busan.restart();
  await cluster.reconnect(seoul, busan);
  const received = await untilVerdict(a, id, 'applied');
  assert.deepEqual(received.artifact, artifact);
  await busan.stop();
  await settle(async () => (await seoul.peer('busan')).link.state === 'down', 'busan offline');
  const queued = await a.must('retry', { id });
  assert.match(queued.text, /kept and sent/);
  const retry = queued.data;
  assert.equal(retry.state, 'queued');
  assert.equal((await a.call('retry', { id })).ok, false);
  assert.equal((await seoul.cli(['retry', retry.id])).code, 3);
  await busan.start();
  await cluster.reconnect(seoul, busan);
  await untilUnread(busan, 1);
  const next = await busan.agent();
  const batch = (await next.must('inbox')).data.changes;
  assert.deepEqual(batch.map(c => [c.id, c.task, c.retryOf]), [[retry.id, id, id]]);
  for (const client of [a, next]) {
    const report = (await client.must('thread', { id: retry.id })).data;
    assert.deepEqual(report.entries[0].artifact, artifact);
    assert.deepEqual(report.attempts, [id, retry.id]);
  }
});

test('another worker still holds an attempt, failed tests and skip reasons stay visible', async t => {
  const { a, b, busan } = await pair(t);
  const { id } = (await a.must('send', request)).data;
  await untilUnread(busan, 1);
  await b.must('inbox');
  await untilVerdict(a, id, 'read-awaiting-outcome');
  const { data: retry } = await a.must('retry', { id });
  await untilUnread(busan, 1);
  const another = await busan.agent();
  const read = await another.must('inbox');
  assert.match(read.text, /Another session/);
  assert.deepEqual(read.data.changes[0].heldByOtherSession, [id]);
  const held = (await another.must('thread', { id })).data.entries;
  assert.deepEqual(held.map(item => item.heldBy), ['another-session', 'this-session']);
  await another.must('skip', { id: retry.id, reason: 'already-running' });
  await b.must('apply', { id, artifact: { run: 'ci-7', tests: 'failed' } });
  await untilVerdict(a, id, 'applied');
  await untilVerdict(a, retry.id, 'skipped');
  for (const client of [a, b]) {
    const [task] = (await client.must('thread')).data.tasks;
    assert.equal(task.failedTests, 1);
    assert.equal(task.skipped, 1);
    const detail = await client.must('thread', { id });
    assert.equal(detail.data.entries[1].reason, 'already-running');
    assert.match(detail.text, /already-running/);
  }
  await b.must('apply', { id });
  const twice = await untilVerdict(a, id, 'applied-more-than-once');
  assert.equal(twice.artifact, undefined);
  for (const client of [a, b]) {
    const latest = (await client.must('thread', { id })).data.entries[0];
    assert.equal(latest.state, twice.verdict);
    assert.equal(latest.artifact, undefined, 'do not present an earlier artifact as the latest one');
  }
  await a.must('send', { to: 'busan', kind: 'patch', text: body });
  await untilUnread(busan, 1);
  await another.must('inbox');
  await another.close();
  await untilUnread(busan, 1);
  const returned = await b.must('inbox');
  assert.equal(returned.data.changes[0].resumed, true);
  assert.match(returned.text, /Reopened/);
});

test('a live observation never closes a task on an old ticket or a concurrent retry', async t => {
  const { seoul, busan, a, b } = await pair(t);
  const { id } = (await a.must('send', request)).data;
  await untilUnread(busan, 1);
  await b.must('inbox');
  const at = new Date().toISOString();
  await b.must('apply', { id });
  await untilVerdict(a, id, 'applied');
  const check = read => checkTask({ home: seoul.home, id, source: 'target', read });
  const snapshot = () => JSON.stringify({
    schema: 'crowstamp.observation/1', operation: id, receiver: 'busan', source: 'target',
    window: { complete: true, from: new Date(Date.parse(at) - 60000).toISOString(), to: new Date(Date.now() + 10000).toISOString() },
    commits: [{ id: 'entry-1', operation: id, attempt: id, at }]
  });
  let saved;
  const checked = await check(({ ticket, operation, receiver }) => {
    assert.ok(ticket);
    assert.equal(operation, id);
    assert.equal(receiver, 'busan');
    saved = { ticket, observation: snapshot() };
    return saved;
  });
  assert.equal(checked.verdict, 'committed-once');
  assert.deepEqual((await check(() => saved)).reasons, ['observation-request-mismatch']);
  const file = () => seoul.cli(['result', '--task', id, '--source', 'target', '--observed', '-', '--json'], { input: snapshot() });
  assert.equal((await file()).code, 0);
  const changed = await check(async ({ ticket }) => {
    await a.must('retry', { id });
    return { ticket, observation: snapshot() };
  });
  assert.deepEqual(changed.reasons, ['attempts-changed']);
  const pending = await file();
  assert.equal(pending.code, 2);
  assert.equal(JSON.parse(pending.stdout).verdict, 'not-established');
  assert.deepEqual((await check(({ ticket }) => {
    assert.equal(ticket, null);
    return { ticket, observation: snapshot() };
  })).reasons, ['attempt-open']);
});
