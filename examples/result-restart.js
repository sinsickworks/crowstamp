#!/usr/bin/env node
// The receiving agent says "applied". How often did its work reach the database?
// Two temporary nodes on this machine, a worker that pays invoices in SQLite and
// is killed at the worst moment, an observer that reads the ledger afterwards,
// and "crowstamp result" for each case. Synthetic data only, no AI model, no
// account, nothing outside this machine.
//
//   node examples/result-restart.js [--json]
//
// Needs Node.js 22.13 or later, for node:sqlite.

import { execFile, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { connectControl } from '../src/index.js';
import { Cluster, waitFor } from '../src/cluster.js';

const { DatabaseSync } = await import('node:sqlite').catch(() => {
  console.error('This example needs Node.js 22.13 or later, for node:sqlite.');
  process.exit(3);
});
const SELF = fileURLToPath(import.meta.url);
const OBSERVER = path.join(path.dirname(SELF), 'observe-sqlite.js');

// ---------------------------------------------------------------- the worker

/**
 * The payment and its ledger entry are one transaction: both land, or neither.
 * The entry names the operation and the change that asked for it. With `guard`,
 * the same transaction first looks for an entry of that operation.
 * Returns the change whose payment stands.
 */
function pay(db, operation, change, { guard, rollback }) {
  db.exec('BEGIN IMMEDIATE');
  const earlier = guard ? db.prepare('SELECT change_id FROM ledger WHERE operation = ?').get(operation) : undefined;
  if (!earlier) {
    db.prepare("UPDATE account SET balance = balance - 10 WHERE name = 'shop'").run();
    db.prepare('INSERT INTO ledger (operation, change_id) VALUES (?, ?)').run(operation, change);
  }
  db.exec(rollback ? 'ROLLBACK' : 'COMMIT');
  return earlier?.change_id ?? change;
}

/** One agent session: read the inbox, pay, report. `crash` kills this process after the commit and before the report. */
async function work({ home, file, crash, ...how }) {
  const control = await connectControl(home, 'agent');
  await control.call('wait', { seconds: 20 });
  const { changes } = await control.call('inbox');
  const db = new DatabaseSync(file);
  for (const { id, text } of changes) {
    const [, operation] = /^pay (invoice-\d+)$/.exec(text) ?? [];
    if (!operation) {
      await control.call('skip', { id, reason: 'not-understood' });
      continue;
    }
    const paidFor = pay(db, operation, id, how);
    if (crash) process.kill(process.pid, 'SIGKILL');
    if (paidFor === id) await control.call('apply', { id });
    else await control.call('skip', { id, reason: 'duplicate' });
  }
  db.close();
  await control.call('checkpoint');
  control.close();
}

if (process.argv[2] === '--worker') {
  await work(JSON.parse(process.argv[3]));
  process.exit(0);
}

// ----------------------------------------------------------------- the cases

// Each change is followed by the worker sessions that handle it.
const guard = true;
const crash = true;
const CASES = [
  { name: 'the transaction was rolled back', changes: [[{ rollback: true }]], expected: 'not-committed' },
  { name: 'committed and reported', changes: [[{}]], expected: 'committed-once' },
  { name: 'killed before the report, then retried', changes: [[{ crash }, {}]], expected: 'committed-more-than-once' },
  { name: '  the same with a guard', changes: [[{ crash, guard }, { guard }]], expected: 'committed-once' },
  { name: 'sent again as a new change', changes: [[{}], [{}]], expected: 'committed-more-than-once' },
  { name: '  the same with a guard', changes: [[{ guard }], [{ guard }]], expected: 'committed-once' },
  { name: 'killed before the report, not retried yet', changes: [[{ crash }]], expected: 'not-established' }
];

const asJson = process.argv.includes('--json');
const say = text => asJson || console.log(text);
const dir = mkdtempSync(path.join(tmpdir(), 'crowstamp-result-'));
const file = path.join(dir, 'orders.db');
const cluster = new Cluster(dir);
const results = [];
let balance;
let entries;

const worker = (home, how) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [SELF, '--worker', JSON.stringify({ home, file, ...how })], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
  child.once('error', reject);
  child.once('exit', code => (code === 0 || how.crash ? resolve() : reject(new Error(`the worker ended with code ${code}`))));
});

try {
  const setup = new DatabaseSync(file);
  setup.exec(`
    CREATE TABLE account (name TEXT PRIMARY KEY, balance INTEGER NOT NULL);
    INSERT INTO account VALUES ('shop', 1000);
    CREATE TABLE ledger (
      entry INTEGER PRIMARY KEY AUTOINCREMENT,
      operation TEXT, change_id TEXT, revision TEXT,
      at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE ledger_info (receiver TEXT NOT NULL, source TEXT NOT NULL, started_at TEXT NOT NULL);
    INSERT INTO ledger_info VALUES ('busan', 'orders-db', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  `);
  setup.close();
  const opened = Date.now();
  const seoul = await cluster.node('seoul');
  const busan = await cluster.node('busan');
  await cluster.pair(seoul, busan);
  const sender = await seoul.agent();
  // An observation has to begin two seconds before the first change, and this ledger is brand new.
  await sleep(Math.max(0, opened + 2_100 - Date.now()));

  for (const [index, { name, changes, expected }] of CASES.entries()) {
    const operation = `invoice-${index + 1}`;
    const ids = [];
    for (const sessions of changes) {
      ids.push((await sender.must('send', { to: 'busan', kind: 'task', text: `pay ${operation}` })).data.id);
      for (const how of sessions) await worker(busan.home, how);
    }
    results.push({ name: name.trim(), operation, changes: ids, expected });
  }

  // First ask without an observation: the answer says which window one has to cover.
  const check = async ({ operation, changes }, observation) => {
    const { stdout, stderr } = await seoul.cli(['result', ...changes, '--operation', operation, '--json', ...(observation ? ['--observed', '-'] : [])], { input: observation });
    if (!stdout) throw new Error(stderr.trim());
    return JSON.parse(stdout);
  };
  const windows = await Promise.all(results.map(one => (one.expected === 'not-established' ? null
    : waitFor(async () => (await check(one)).required.to, { what: `the report on ${one.operation}` }))));
  await sleep(Math.max(0, ...windows.filter(Boolean).map(to => Date.parse(to) - Date.now())));

  say('case                                        delivery                          commits  crowstamp result');
  for (const [index, one] of results.entries()) {
    const { stdout } = await promisify(execFile)(process.execPath, [OBSERVER, '--db', file, '--operation', one.operation]);
    one.report = await check(one, stdout);
    const reported = one.report.attempts.map(attempt => `${attempt.id} ${attempt.delivery.verdict}`).join(', ');
    say(`${CASES[index].name.padEnd(43)} ${reported.padEnd(33)} ${String(one.report.commits.length).padEnd(8)} ${one.report.status.toUpperCase()} ${one.report.verdict}`);
  }

  // The balance is a second witness: ten for every entry, or the ledger is not telling the truth.
  const db = new DatabaseSync(file, { readOnly: true });
  balance = db.prepare("SELECT balance FROM account WHERE name = 'shop'").get().balance;
  entries = db.prepare('SELECT count(*) AS n FROM ledger').get().n;
  db.close();
  say(`\nThe account paid ${1000 - balance} for ${results.length} invoices of 10, in ${entries} ledger entries.`);
} finally {
  await cluster.close();
}

const ok = results.every(one => one.report?.verdict === one.expected) && 1000 - balance === entries * 10;
if (asJson) console.log(JSON.stringify({ ok, balance, entries, results }, null, 2));
else if (!ok) console.log('Not what this example expects.');
process.exitCode = ok ? 0 : 1;
