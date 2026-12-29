// A reproducible task handoff using two real local nodes, scripted MCP clients
// and an independent SQLite database. The original session exits after its
// transaction and before it calls apply. No external tools or services.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { checkTask } from './after-reports.js';
import { Cluster, ROOT, waitFor } from './cluster.js';
import { assertNoLeaks } from './privacy.js';
import { formatThread } from './tasks.js';

export async function runHandoff({ json }) {
  const { DatabaseSync } = await import('node:sqlite').catch(() => {
    throw new Error('The handoff demo needs Node.js 22.13 or newer for node:sqlite.');
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'crowstamp-handoff-'));
  if (!json) console.log('Starting two local nodes and a temporary SQLite ledger...');
  const cluster = new Cluster(dir);
  const file = path.join(dir, 'example.db');
  let db;
  try {
    db = new DatabaseSync(file);
    db.exec(`CREATE TABLE ledger_info(receiver TEXT, source TEXT, started_at TEXT);
      CREATE TABLE ledger(entry INTEGER PRIMARY KEY AUTOINCREMENT, operation TEXT UNIQUE,
      change_id TEXT, revision TEXT, at TEXT);
      CREATE TABLE counter(n INTEGER);
      INSERT INTO counter VALUES(0);`);
    db.prepare('INSERT INTO ledger_info VALUES (?, ?, ?)').run('busan', 'demo-db', new Date().toISOString());
    const seoul = await cluster.node('seoul');
    const busan = await cluster.node('busan');
    const pairing = await cluster.pair(seoul, busan);
    assert.equal(pairing.safety.seoul, pairing.safety.busan);
    const sender = await seoul.agent();
    const worker = await busan.agent();
    // Give the new ledger the same clock margin as a real check.
    const { started_at } = db.prepare('SELECT started_at FROM ledger_info').get();
    await sleep(Math.max(0, Date.parse(started_at) + 2100 - Date.now()));
    const { id } = (await sender.must('send', { to: 'busan', kind: 'task', text: 'Increment the example counter once.' })).data;
    const verify = () => checkTask({
      home: seoul.home, id, source: 'demo-db',
      // The reader opens a new connection for every request. The ticket alone
      // cannot prove a reader did this, or that a replica has caught up.
      read: async ({ ticket, operation }) => {
        const { stdout } = await promisify(execFile)(process.execPath, [
          '--no-warnings', path.join(ROOT, 'examples', 'observe-sqlite.js'), '--db', file, '--operation', operation
        ], { windowsHide: true, timeout: 15000 });
        return { ticket, observation: stdout };
      }
    });
    await worker.must('wait', { seconds: 10 });
    const [first] = (await worker.must('inbox')).data.changes;
    assert.equal(first.task, id);
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT INTO ledger(operation, change_id, at) VALUES (?, ?, ?)').run(first.task, first.id, new Date().toISOString());
    db.exec('UPDATE counter SET n = n + 1; COMMIT');
    await worker.close();
    await waitFor(async () => (await busan.admin('status')).inbox.unread === 1, { what: 'unfinished task to return' });
    const before = await verify();
    assert.equal(before.verdict, 'not-established');
    const retry = (await sender.must('retry', { id })).data;
    await waitFor(async () => (await busan.admin('status')).inbox.unread === 2, { what: 'new attempt' });
    const replacement = await busan.agent();
    const pending = (await replacement.must('inbox')).data.changes;
    assert.equal(pending[0].resumed, true);
    assert.equal(pending[1].retryOf, id);
    for (const change of pending) {
      const record = db.prepare('SELECT change_id FROM ledger WHERE operation = ?').get(change.task);
      if (record.change_id === change.id) {
        assert.equal(db.prepare('SELECT n FROM counter').get().n, 1);
        await replacement.must('apply', { id, artifact: { run: 'counter-1', tests: 'passed' } });
      } else {
        await replacement.must('skip', { id: change.id, reason: 'duplicate' });
      }
    }
    await replacement.must('send', { to: 'seoul', replyTo: retry.id, text: 'Counter is one.' });
    await replacement.must('checkpoint');
    await sender.must('wait', { seconds: 10 });
    const [answer] = (await sender.must('inbox')).data.changes;
    assert.equal(answer.replyTo, retry.id);
    await sender.must('apply', { id: answer.id });
    await sender.must('checkpoint');
    const thread = (await sender.must('thread', { id: answer.id })).data;
    assert.deepEqual(thread.attempts, [id, retry.id]);
    const plan = JSON.parse((await seoul.cli(['result', '--task', id, '--json'])).stdout);
    assert.ok(plan.required.to);
    await sleep(Math.max(0, Date.parse(plan.required.to) + 50 - Date.now()));
    const after = await verify();
    const counter = db.prepare('SELECT n FROM counter').get().n;
    assert.equal(counter, 1);
    assert.equal(after.verdict, 'committed-once');
    const report = assertNoLeaks({ schema: 'crowstamp.demo-handoff/1', before, thread, after, counter });
    if (json) console.log(JSON.stringify(report, null, 2));
    else {
      console.log('The first session closed after a write and before its report.');
      console.log(`Before recovery: ${before.verdict}. The next session checked the ledger before acting.`);
      console.log(formatThread(thread));
      console.log(`After recovery: ${after.verdict} in the SQLite snapshot. Counter = ${counter}.`);
    }
    return 0;
  } finally {
    db?.close();
    await cluster.close();
  }
}
