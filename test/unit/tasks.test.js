import assert from 'node:assert/strict';
import { test } from 'node:test';
import { artifactOf, attemptsOf, PAGE_SIZE, taskMetadata, threadReport } from '../../src/tasks.js';
import { judgeTaskFile } from '../../src/after-reports.js';
import { attemptFacts, MAX_ATTEMPTS } from '../../src/result.js';
import { scenario } from '../helpers/view.js';

const id = 'seoul#1';
const root = { id, task: id, peer: 'a', dir: 'in', text: 'PRIVATE', kind: 'task', refs: [] };
const retry = { ...root, id: 'seoul#2', retryOf: id, refs: [id] };
const answer = { ...root, id: 'busan#1', kind: 'answer', dir: 'out', replyTo: id, refs: [id] };
const invalid = { code: 'invalid' };

test('a retry must match the root peer, direction and body, with an explicit parent', () => {
  const changes = new Map([[id, root], [answer.id, answer]]);
  assert.deepEqual(taskMetadata(new Map(), root), { task: id });
  assert.deepEqual(taskMetadata(changes, retry), { task: id, retryOf: id });
  assert.deepEqual(taskMetadata(changes, answer), { task: id, replyTo: id });
  for (const item of [
    { ...retry, peer: 'b' }, { ...retry, dir: 'out' }, { ...retry, text: 'DIFFERENT' },
    { ...retry, refs: [] }, { ...retry, retryOf: 'seoul#99' },
    { ...retry, retryOf: answer.id, refs: [answer.id] },
    { ...answer, dir: 'in' }, { ...answer, task: answer.id },
    { ...answer, peer: 'b' }, { ...answer, retryOf: id }, { ...answer, refs: [] },
    { ...retry, task: undefined }, { ...retry, task: null }
  ]) assert.throws(() => taskMetadata(changes, item), invalid);
  assert.deepEqual(taskMetadata(changes, { ...retry, task: undefined, retryOf: undefined }), {});
});

test('the result limit also bounds retries, leaving answers available', () => {
  const changes = new Map([[id, root]]);
  for (let i = 2; i <= MAX_ATTEMPTS; i++) {
    const item = { ...retry, id: `seoul#${i}` };
    taskMetadata(changes, item);
    changes.set(item.id, item);
  }
  assert.equal(attemptsOf(changes, root).length, MAX_ATTEMPTS);
  assert.throws(() => taskMetadata(changes, { ...retry, id: 'seoul#99' }), invalid);
  assert.deepEqual(taskMetadata(changes, answer), { task: id, replyTo: id });
});

test('artifact references admit only full Git object IDs and bounded run summaries', () => {
  for (const value of [null, [], {}, { path: '../' }, { commit: 'a'.repeat(39) },
    { run: 'x'.repeat(33) }, { run: 'a.b' }, { run: 'raven1-abcdefgh' }, { run: 'a', tests: 'ok' }, { tests: 'passed' },
    { commit: 'A'.repeat(64) }, { commit: 'a'.repeat(40), tests: 'passed' }, { run: 'run', shell: 'any' }
  ]) assert.throws(() => artifactOf(value), invalid);
  assert.deepEqual(artifactOf(undefined), {});
  for (const artifact of [{ commit: 'a'.repeat(40) }, { commit: '1'.repeat(64) }, { run: 'job_42', tests: 'failed' }]) {
    assert.deepEqual(artifactOf(artifact), { artifact });
  }
});

test('thread pages omit message bodies and expose no unrelated refs or peers', () => {
  const changes = new Map([[id, root]]);
  const outgoing = { ...root, id: 'busan#1', kind: 'answer', replyTo: id, dir: 'out', refs: [id] };
  changes.set(outgoing.id, outgoing);
  for (let i = 2; i <= PAGE_SIZE; i++) {
    const c = { ...root, id: `seoul#${i}`, kind: 'answer', replyTo: outgoing.id, refs: [outgoing.id] };
    changes.set(c.id, c);
  }
  changes.set('seoul#701', { ...root, id: 'seoul#701', task: undefined, refs: [id] });
  changes.set('third#1', { ...root, id: 'third#1', peer: 'b' });
  const view = { changes, peers: new Map([['a', { label: 'seoul' }]]), self: { label: 'busan' }, evidence: [], links: new Map() };
  const page = offset => threadReport(view, new Map(), id, offset);
  const first = page(0);
  assert.equal(first.entries.length, PAGE_SIZE);
  assert.deepEqual(first.attempts, [id]);
  assert.equal(first.next, PAGE_SIZE);
  assert.doesNotMatch(JSON.stringify(first), /PRIVATE/);
  const last = page(first.next);
  assert.deepEqual(last.entries.map(item => item.id), [`seoul#${PAGE_SIZE}`]);
  assert.equal(last.next, null);
  assert.throws(() => page(-1), invalid);
  assert.throws(() => page(0.5), invalid);
});

test('thread index puts the latest local activity first and counts all unsettled messages', () => {
  const changes = new Map();
  const incoming = new Map();
  for (let i = 1; i <= PAGE_SIZE + 1; i++) {
    const task = 'seoul#' + i;
    changes.set(task, { ...root, id: task, task });
    incoming.set(task, { status: 'applied' });
  }
  changes.set(answer.id, answer);
  const view = { changes, peers: new Map([['a', { label: 'seoul' }]]), self: { label: 'busan' }, evidence: [], links: new Map() };
  const first = threadReport(view, incoming);
  assert.equal(first.next, PAGE_SIZE);
  assert.equal(first.tasks[0].task, id);
  assert.equal(first.tasks[0].open, 1);
  assert.equal(first.tasks[1].open, 0);
  assert.doesNotMatch(JSON.stringify(first), /PRIVATE/);
  const second = threadReport(view, incoming, undefined, first.next);
  assert.deepEqual(second.tasks.map(t => t.task), ['seoul#2']);
  assert.equal(second.next, null);
});

test('a new retry or a changed outcome during a file read invalidates that snapshot', () => {
  const s = scenario().send(1).arrived(1).read(1, 1);
  const facts = () => ({ ...attemptFacts(s.view(), [id]), operation: id });
  const before = facts();
  s.applied(1, 1);
  const settled = facts();
  const another = { ...settled, attempts: [...settled.attempts, { ...settled.attempts[0], id: 'seoul#2' }] };
  for (const next of [settled, another]) {
    const report = judgeTaskFile(before, next, { source: 'target', revision: null, observation: null });
    assert.equal(report.verdict, 'not-established');
    assert.deepEqual(report.unresolved, [{ code: 'attempts-changed' }]);
  }
});
