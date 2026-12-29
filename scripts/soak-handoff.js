#!/usr/bin/env node
// Reuse the same two homes and a real WebRTC link across idle periods. Each
// task has two distinct attempts. Close each first worker, restart a node
// with a retry queued and check the index across page boundaries.
//   node scripts/soak-handoff.js --rounds 60
//   node scripts/soak-handoff.js --rounds 120 --interval 120
// The interval is in seconds between round starts. Output is JSON Lines.
// This script never starts a model or contacts a public service.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { Cluster, waitFor } from '../src/cluster.js';

const { values } = parseArgs({ options: {
  rounds: { type: 'string', default: '12' },
  interval: { type: 'string', default: '0' }
} });
const rounds = Number(values.rounds);
const interval = Number(values.interval);
assert(Number.isInteger(rounds) && rounds > 0 && rounds <= 500, 'Choose 1 to 500 rounds');
assert(Number.isInteger(interval) && interval >= 0 && interval <= 3600, 'Use 0 to 3600 seconds');
const started = Date.now();
const log = data => console.log(JSON.stringify({ at: new Date().toISOString(), ...data }));
const dir = mkdtempSync(join(tmpdir(), 'crowstamp-soak-'));
const cluster = new Cluster(dir);
let db;
let restarts = 0;
let returns = 0;
let round = 0;
try {
  db = new DatabaseSync(join(dir, 'counter.db'));
  db.exec('CREATE TABLE ledger(task TEXT PRIMARY KEY, request TEXT UNIQUE); CREATE TABLE counter(n INTEGER); INSERT INTO counter VALUES(0)');
  const lookup = db.prepare('SELECT request FROM ledger WHERE task=?');
  const insert = db.prepare('INSERT INTO ledger VALUES(?,?)');
  const count = db.prepare('SELECT n FROM counter');
  const a = await cluster.node('seoul');
  const b = await cluster.node('busan');
  const pair = await cluster.pair(a, b);
  assert.equal(pair.safety.seoul, pair.safety.busan);
  const sender = await a.agent();
  let worker = await b.agent();
  const pending = n => waitFor(async () => (await b.admin('status')).inbox.unread === n, { what: 'receiver backlog' });
  log({ stage: 'paired', rounds, interval });
  for (round = 1; round <= rounds; round++) {
    const start = Date.now();
    const task = (await sender.must('send', { to: 'busan', kind: 'task', text: 'Increment the sample counter once.' })).data;
    assert.equal(task.task, task.id);
    await pending(1);
    const first = (await worker.must('inbox')).data.changes;
    assert.deepEqual(first.map(item => item.id), [task.id]);
    db.exec('BEGIN IMMEDIATE');
    insert.run(task.id, first[0].id);
    db.exec('UPDATE counter SET n=n+1; COMMIT');
    await worker.close();
    await pending(1);
    returns++;
    const restart = round % 10 === 0;
    if (restart) {
      await b.stop();
      await waitFor(async () => (await a.peer('busan')).link.state === 'down', { what: 'link down' });
    }
    const retry = (await sender.must('retry', { id: task.id })).data;
    if (restart) {
      assert.equal(retry.state, 'queued');
      await b.start();
      await cluster.reconnect(a, b);
      restarts++;
    }
    await pending(2);
    worker = await b.agent({ modern: round % 2 === 0 });
    const items = (await worker.must('inbox')).data.changes;
    assert.deepEqual(items.map(item => item.id), [task.id, retry.id]);
    assert.equal(items[0].resumed, true);
    assert.equal(items[1].retryOf, task.id);
    const run = 'counter-' + round;
    for (const item of items) {
      const committed = lookup.get(item.task);
      assert.equal(committed.request, task.id);
      if (committed.request === item.id) {
        assert.equal(count.get().n, round);
        await worker.must('apply', { id: item.id, artifact: { run, tests: 'passed' } });
      } else await worker.must('skip', { id: item.id, reason: 'duplicate' });
    }
    await worker.must('send', { to: 'seoul', replyTo: retry.id, text: 'Checked.' });
    await worker.must('checkpoint');
    await sender.must('wait', { seconds: 10 });
    const [answer] = (await sender.must('inbox')).data.changes;
    assert.equal(answer.replyTo, retry.id);
    await sender.must('apply', { id: answer.id });
    await sender.must('checkpoint');
    const thread = (await sender.must('thread', { id: answer.id })).data;
    assert.deepEqual(thread.attempts, [task.id, retry.id]);
    assert.equal(thread.entries[0].artifact.run, run);
    assert.deepEqual(thread.entries.map(item => item.state), ['applied', 'skipped', 'applied']);
    if (round % 10 === 0 || round === rounds) {
      const found = new Set();
      let offset = 0;
      do {
        const page = (await sender.must('thread', { offset })).data;
        for (const item of page.tasks) {
          assert.equal(item.open, 0);
          assert.equal(item.attempts, 2);
          assert.equal(item.messages, 3);
          found.add(item.task);
        }
        offset = page.next;
      } while (offset !== null);
      assert.equal(found.size, round);
    }
    log({ stage: 'round', round, counter: count.get().n, restarts, returns, ms: Date.now() - start });
    if (round < rounds) await sleep(Math.max(0, interval * 1000 - (Date.now() - start)));
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ledger').get().n, rounds);
  assert.equal(count.get().n, rounds);
} catch (error) {
  log({ stage: 'failed', round, code: error.code ?? error.name });
  throw error;
} finally {
  db?.close();
  await cluster.close();
}
log({ stage: 'passed', rounds, restarts, returns, ms: Date.now() - started });
