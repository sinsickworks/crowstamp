import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { scanForLeaks } from '../../src/privacy.js';
import { createRelay } from '../../src/relay.js';
import { fixedSession, settle, task, testCluster, untilVerdict } from '../helpers/e2e.js';

const evidence = node => readFileSync(join(node.home, 'evidence.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
const listen = (server, port) => new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
const shutdown = server => new Promise(resolve => {
  server.close(resolve);
  server.closeAllConnections();
});

test('doctor distinguishes a failed relay from a lost link, then reports real recovery and replay', { timeout: 90_000 }, async t => {
  const relay = createRelay();
  const cluster = testCluster('doctor');
  t.after(async () => {
    await cluster.close();
    if (relay.listening) await shutdown(relay);
  });
  await listen(relay, 0);
  const port = relay.address().port;
  const config = { relay: 'http://127.0.0.1:' + port };
  const a = await cluster.node('seoul', config);
  const b = await cluster.node('busan', config);
  const { safety } = await cluster.pair(a, b);
  const privateValues = [a.home, b.home, config.relay, safety.seoul, 'Synthetic task',
    readFileSync(join(a.home, 'control.token'), 'utf8').trim()];
  async function check(code) {
    const result = await a.cli(['doctor', '--json']);
    assert.equal(result.code, code, result.stdout + result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(scanForLeaks(result.stdout, privateValues), []);
    return JSON.parse(result.stdout);
  }
  const initial = await check(0);
  assert.equal(initial.relay, 'ok');
  assert.equal(initial.peers[0].state, 'open');
  assert.ok(initial.peers[0].lastConnectedAt);
  assert.equal(initial.peers[0].lastFailure, null);
  assert.equal(initial.peers[0].frameOrder, true);
  assert.equal((await a.admin('status')).agentSessions, 0);

  // Reconfiguration on disk does not change the live node until it restarts.
  assert.equal((await a.cli(['config', '--no-relay'])).code, 0);
  await shutdown(relay);
  const isolated = await check(2);
  assert.equal(isolated.relay, 'unreachable');
  assert.equal(isolated.peers[0].state, 'open');
  const sender = await a.agent();
  const live = await sender.must('send', task(1));
  assert.equal(live.data.state, 'sent');
  const receiver = await b.agent();
  await receiver.must('wait', { seconds: 10 });
  assert.deepEqual(await fixedSession(receiver), [live.data.id]);
  await untilVerdict(sender, live.data.id, 'applied');
  await receiver.close();
  await b.stop();

  const schedules = () => evidence(a).filter(event => event.kind === 'reconnect-scheduled');
  await settle(() => schedules().length >= 1, 'first recovery timer');
  const queued = await sender.must('send', task(2));
  assert.equal(queued.data.state, 'queued');
  await settle(() => schedules().length >= 4, 'relay backoff across a maintenance sweep');
  assert.deepEqual(schedules().slice(0, 4).map(event => event.delayMs), [1000, 2000, 4000, 8000]);
  const attempts = evidence(a).filter(event => event.kind === 'reconnect-attempt');
  assert.equal(attempts.length, 3);
  for (const [index, attempt] of attempts.entries()) {
    assert.ok(attempt.at >= schedules()[index].retryAt - 50, 'the sweep must respect the retry delay');
  }
  const down = await check(2);
  const peer = down.peers[0];
  assert.equal(peer.state, 'backoff');
  assert.equal(peer.lastConnectedAt, initial.peers[0].lastConnectedAt);
  assert.equal(peer.lastFailure.reason, 'relay-unreachable');
  assert.equal(peer.lastRelayAttemptAt, attempts.at(-1).at);
  assert.equal(peer.nextRetryAt, schedules().at(-1).retryAt);
  const human = await a.cli(['doctor']);
  assert.equal(human.code, 2);
  assert.match(human.stdout, /busan: backoff[\s\S]*relay-unreachable[\s\S]*Next relay attempt/);
  assert.deepEqual(scanForLeaks(human.stdout, privateValues), []);

  // Authorized inbound offers can repair the link during the local wait.
  await listen(relay, port);
  await b.start();
  await a.linkTo('busan', { after: 1, timeoutMs: 40_000 });
  await b.linkTo('seoul', { after: 1 });
  const recovered = await check(0);
  assert.ok(recovered.peers[0].lastConnectedAt > peer.lastConnectedAt);
  assert.deepEqual(recovered.peers[0].lastFailure, peer.lastFailure);
  assert.equal(recovered.peers[0].nextRetryAt, null);
  const next = await b.agent();
  await next.must('wait', { seconds: 10 });
  assert.deepEqual(await fixedSession(next), [queued.data.id]);
  assert.deepEqual(await fixedSession(next), []);
  assert.equal((await untilVerdict(sender, queued.data.id, 'applied')).status, 'pass');
  await next.close();
  await sender.close();

  await a.restart();
  const manual = await check(2);
  assert.equal(manual.relay, 'off');
  assert.equal(manual.peers[0].state, 'down');
  assert.equal(manual.peers[0].lastConnectedAt, recovered.peers[0].lastConnectedAt);
  assert.deepEqual(manual.peers[0].lastFailure, peer.lastFailure);
  assert.equal(manual.peers[0].nextRetryAt, null);
  assert.match(manual.advice.join(' '), /crowstamp connect busan/);
});
