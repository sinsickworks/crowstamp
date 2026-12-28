#!/usr/bin/env node
// An observer for "crowstamp result": reads what an SQLite ledger recorded for
// one operation and prints it as crowstamp.observation/1. It runs on its own,
// opens the database read-only, and asks neither an agent nor Crowstamp what
// happened. Copy it and change the queries to fit your store.
//
//   node examples/observe-sqlite.js --db <file> --operation invoice-42 > observed.json
//   crowstamp result seoul#1 --operation invoice-42 --observed observed.json
//
// The tables are the ones examples/result-restart.js creates. Every field of a
// commit comes from its own row, never from the command line, and the ledger
// itself says whose it is and since when it has kept every commit.
//
// Needs Node.js 22.13 or later, for node:sqlite.

import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { db: { type: 'string' }, operation: { type: 'string' } } });
if (!values.db || !values.operation) {
  console.error('usage: observe-sqlite.js --db <file> --operation <key>');
  process.exit(64);
}
const { DatabaseSync } = await import('node:sqlite').catch(() => {
  console.error('This example needs Node.js 22.13 or later, for node:sqlite.');
  process.exit(3);
});
const db = new DatabaseSync(values.db, { readOnly: true });
db.exec('PRAGMA busy_timeout = 5000');

function read() {
  // Take the end first: whatever was committed by then is in the snapshot read after it.
  const to = new Date().toISOString();
  db.exec('BEGIN');
  const about = db.prepare('SELECT receiver, source, started_at FROM ledger_info').get();
  // AUTOINCREMENT never reuses a number and a rollback leaves no gap, so a
  // lower count means that entries were deleted.
  const kept = db.prepare('SELECT count(*) AS n FROM ledger').get().n;
  const issued = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'ledger'").get()?.seq ?? 0;
  // An entry without an operation may belong to this one, so it is listed too.
  const rows = db.prepare('SELECT entry, operation, change_id, revision, at FROM ledger WHERE operation = ? OR operation IS NULL ORDER BY entry').all(values.operation);
  db.exec('COMMIT');
  return { to, about, complete: kept === issued, rows };
}

// A commit can land between the end and the snapshot. Read again instead of leaving it out.
let seen = read();
for (let tries = 1; tries < 5 && seen.rows.some(row => row.at > seen.to); tries += 1) seen = read();
db.close();

console.log(JSON.stringify({
  schema: 'crowstamp.observation/1',
  receiver: seen.about.receiver,
  source: seen.about.source,
  operation: values.operation,
  window: { from: seen.about.started_at, to: seen.to, complete: seen.complete },
  commits: seen.rows.map(row => ({ id: String(row.entry), operation: row.operation, attempt: row.change_id, revision: row.revision, at: row.at }))
}, null, 2));
