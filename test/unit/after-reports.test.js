// A development experiment. No external reader, running node or wall clock.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkAfterReports } from '../../scripts/after-reports.js';
import { EXIT } from '../../src/judge.js';
import { scanForLeaks } from '../../src/privacy.js';
import { attemptFacts, judgeResult, ObservationError, parseObservation } from '../../src/result.js';
import { scenario } from '../helpers/view.js';

const operation = 'invoice-42';
const source = 'orders-db';
const date = seconds => new Date(Date.UTC(2026, 11, 16, 9) + seconds * 1000).toISOString();
const commit = (id, attempt = 'seoul#1') => ({ id, operation, attempt, at: date(4) });
const snapshot = (commits, extra = {}) => JSON.stringify({
  schema: 'crowstamp.observation/1', receiver: 'busan', source, operation, commits,
  window: { from: date(-60), to: date(40), complete: true }, ...extra
});
const first = () => scenario().send(1).arrived(1).read(1, 1).applied(1, 1);
const factsFor = s => () => {
  const view = s.view(Date.parse(date(120)));
  return attemptFacts(view, [...view.changes.keys()]);
};
const probe = (facts, read) => checkAfterReports({ facts, read, operation, source });

test('replay the Windows and Linux run from the recorded facts and SQLite observations', async () => {
  const file = new URL('../../evidence/result-20261229.jsonl', import.meta.url);
  const samples = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(samples.length, 19);
  assert.deepEqual(scanForLeaks(samples), []);
  for (const { run, stage, operation, facts, observation, verdict, exit } of samples) {
    const name = `${run} ${operation} ${stage}`;
    const text = JSON.stringify(observation);
    const report = judgeResult({ ...facts, operation, source, observation: parseObservation(text) });
    assert.equal(report.verdict, verdict, name);
    assert.equal(EXIT[report.status], exit, name);
    // Replay the judge's inputs only. The simulated reader below is not
    // another live database read or a test of the network.
    const result = await checkAfterReports({
      operation, source, facts: () => facts, read: ({ ticket }) => ({ ticket, observation: text })
    });
    assert.equal(result.verdict, verdict, name);
    if (run === 'clock' && stage === 'real earlier file') {
      // Repeat the injected 30-second offset without editing the fixture.
      const shifted = structuredClone(observation);
      shifted.window.to = new Date(Date.parse(shifted.window.to) + 30_000).toISOString();
      const old = JSON.stringify(shifted);
      const timed = judgeResult({ ...facts, operation, source, observation: parseObservation(old) });
      assert.equal(timed.verdict, shifted.commits.length ? 'committed-once' : 'not-committed');
      const replay = await checkAfterReports({
        operation, source, facts: () => facts, read: () => ({ ticket: 'prior-request', observation: old })
      });
      assert.deepEqual(replay.reasons, ['observation-request-mismatch']);
    }
  }
});

test('a previous response cannot settle a resend even if its time covers both reports', async () => {
  for (const earlier of [[], [commit('1')]]) {
    const s = first();
    const facts = factsFor(s);
    let saved;
    const original = await probe(facts, request => {
      assert.ok(request.ticket);
      saved = { ticket: request.ticket, observation: snapshot(earlier) };
      return saved;
    });
    assert.equal(original.verdict, earlier.length ? 'committed-once' : 'not-committed');
    s.send(2).arrived(2).read(2, 2).applied(2, 2);
    // Model a reader that was ahead when it took the old snapshot.
    const timed = judgeResult({ ...facts(), operation, source, observation: parseObservation(saved.observation) });
    assert.equal(timed.verdict, original.verdict);
    const replay = await probe(facts, request => {
      assert.notEqual(request.ticket, saved.ticket);
      return saved;
    });
    assert.deepEqual(replay, { status: 'pending', verdict: 'not-established', reasons: ['observation-request-mismatch'] });
    const fresh = await probe(facts, ({ ticket }) => ({
      ticket, observation: snapshot([...earlier, { ...commit('2', 'seoul#2'), at: date(9) }])
    }));
    assert.equal(fresh.verdict, earlier.length ? 'committed-more-than-once' : 'committed-once');
    assert.ok(!JSON.stringify(fresh).includes(saved.ticket));
  }
});

test('with an open retry, an arrival during the read cannot settle one or erase two', async () => {
  for (const count of [0, 1, 2]) {
    const s = first().send(2);
    const result = await probe(factsFor(s), ({ ticket }) => {
      assert.equal(ticket, null);
      s.arrived(2);
      return { ticket, observation: snapshot([commit('1'), commit('2')].slice(0, count)) };
    });
    if (count === 2) assert.equal(result.verdict, 'committed-more-than-once');
    else assert.deepEqual(result.reasons, ['attempt-open']);
  }
});

test('the last outcome arriving during a read requires another read', async () => {
  const s = first().send(2).arrived(2).read(2, 2);
  const facts = factsFor(s);
  const observation = snapshot([commit('1')]);
  const early = await probe(facts, ({ ticket }) => {
    assert.equal(ticket, null);
    s.skipped(2, 2, 'duplicate');
    return { ticket, observation };
  });
  assert.equal(early.verdict, 'not-established');
  const retry = await probe(facts, ({ ticket }) => {
    assert.ok(ticket);
    return { ticket, observation: snapshot([commit('1')]) };
  });
  assert.equal(retry.verdict, 'committed-once');
});

test('a new attempt or another report during the read invalidates a single commit', async () => {
  for (const change of [s => s.send(2), s => s.applied(1, 1)]) {
    const s = first();
    const report = await probe(factsFor(s), ({ ticket }) => {
      change(s);
      return { ticket, observation: snapshot([commit('1')]) };
    });
    assert.deepEqual(report.reasons, ['attempts-changed']);
  }
});

test('a ticket cannot repair a broken observation, wrong store or incomplete window', async () => {
  const facts = factsFor(first());
  const check = observation => probe(facts, ({ ticket }) => ({ ticket, observation }));
  for (const bad of [null, '{}', snapshot([], { source: 'other' }), snapshot([], { receiver: 'other' })]) {
    await assert.rejects(() => check(bad), ObservationError);
  }
  const window = { from: date(-60), to: date(40), complete: false };
  assert.deepEqual((await check(snapshot([], { window }))).reasons, ['window-incomplete']);
  assert.deepEqual((await check(snapshot([], { window: { ...window, complete: true, to: date(4) } }))).reasons, ['window-ends-early']);
  assert.equal((await probe(facts, () => ({ observation: snapshot([]) }))).status, 'pending');
  assert.equal((await probe(facts, () => null)).status, 'pending');
});

test('trust boundary: a reader can still attach a new ticket to old data', async () => {
  const stale = snapshot([commit('1')]);
  const s = first().send(2).arrived(2).read(2, 2).applied(2, 2);
  // Deliberately violate the reader contract. The exchange alone cannot
  // detect the missing second commit, even with a current ticket.
  const result = await probe(factsFor(s), ({ ticket }) => ({ ticket, observation: stale }));
  assert.equal(result.verdict, 'committed-once');
});
