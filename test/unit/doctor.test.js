import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cli } from '../../src/cluster.js';
import { formatDoctor, readDoctor, updateHistory, VERSION } from '../../src/doctor.js';
import { ControlError, serveControl } from '../../src/ipc.js';
import { Recovery } from '../../src/recovery.js';
import { probeRelay } from '../../src/relay.js';
import { Store } from '../../src/store.js';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'crowstamp-doctor-'));
  const store = new Store(join(dir, 'sensitive-folder'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return store;
}

test('doctor reports missing, stopped and damaged homes without creating files or exposing paths', async t => {
  const store = setup(t);
  const run = async (...args) => {
    const result = await cli(['doctor', '--home', store.home, ...args]);
    assert.doesNotMatch(result.stdout + result.stderr, /sensitive-folder/);
    return result;
  };
  const empty = await run('--json');
  assert.equal(empty.code, 3);
  assert.equal(JSON.parse(empty.stdout).control, 'no-node');
  assert.equal(existsSync(store.home), false);
  assert.equal((await run('--relay', 'http://127.0.0.1')).code, 64);
  assert.equal((await run('extra')).code, 64);
  store.init({ label: 'seoul' });
  const stopped = await run();
  assert.equal(stopped.code, 3);
  assert.match(stopped.stdout, /not-running[\s\S]*crowstamp up/);
  unlinkSync(store.file('control.token'));
  const damaged = await run('--json');
  assert.equal(JSON.parse(damaged.stdout).control, 'home-error');
  assert.equal(damaged.stderr, '');
});

test('doctor limits authenticated calls, handles older nodes and filters response fields', async t => {
  const store = setup(t);
  store.init({ label: 'seoul' });
  const secret = store.token();
  const url = 'http://127.0.0.1/' + secret;
  const peer = { name: 'busan', safety: secret, link: { state: 'open' }, state: 'open', lastFailure: { reason: url, at: 12, error: secret } };
  let mode = 'legacy';
  const server = await serveControl(store.home, secret, {
    open: role => ({ role, hello: { node: 'seoul' } }),
    call: ({ role }, method) => {
      if (role !== 'admin') throw new Error('expected admin');
      if (mode === 'stall') return new Promise(() => {});
      if (mode === 'legacy') {
        if (method === 'doctor') throw new ControlError('forbidden', url);
        if (method === 'status') return { node: 'seoul', relay: true, peers: [peer] };
      }
      if (mode === 'error') throw new ControlError(secret, url);
      return { node: 'seoul', version: mode, relay: 'ok', peers: [peer], url };
    },
    close() {}
  });
  try {
    const check = async () => {
      const report = await readDoctor(store.home);
      const output = JSON.stringify(report) + formatDoctor(report);
      assert.ok(!output.includes(secret));
      assert.doesNotMatch(output, /127\.0\.0\.1|safety|sensitive-folder/);
      return report;
    };
    const legacy = await check();
    assert.equal(legacy.status, 'pending');
    assert.equal(legacy.control, 'ok');
    assert.equal(legacy.nodeVersion, null);
    assert.equal(legacy.relay, 'unknown');
    assert.equal(legacy.peers[0].state, 'open');
    assert.match(legacy.advice[0], /Restart the node/);
    mode = '0.1.9';
    const mismatch = await check();
    assert.equal(mismatch.nodeVersion, '0.1.9');
    assert.equal(mismatch.status, 'pending');
    mode = VERSION;
    const current = await check();
    assert.equal(current.status, 'pass');
    assert.equal(current.peers[0].lastFailure.reason, 'unknown');
    mode = 'error';
    assert.equal((await check()).control, 'control-error');
    mode = 'stall';
    assert.equal((await readDoctor(store.home, { timeoutMs: 300 })).control, 'not-answering');
  } finally {
    await server.close();
  }
});

test('health probe is bounded, follows no redirects and never touches the mailbox', async t => {
  let mode = 'ok';
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url, method: req.method, headers: req.headers });
    if (mode === 'stall') return res.write('{');
    if (mode === 'redirect') return res.writeHead(302, { location: '/other' }).end();
    if (mode === 'large') return res.end(JSON.stringify({ ok: true, padding: 'x'.repeat(1024) }));
    if (mode === 'broken') return res.end('private details');
    res.end(JSON.stringify({ ok: mode === 'ok' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/relay/';
  assert.equal(await probeRelay(null), 'off');
  for (const [fixture, expected] of Object.entries({
    ok: 'ok', redirect: 'http-error', large: 'invalid-response', broken: 'invalid-response', unhealthy: 'invalid-response', stall: 'timeout'
  })) {
    mode = fixture;
    assert.equal(await probeRelay(url, mode === 'stall' ? 300 : 2000), expected);
  }
  assert.equal(requests.length, 6);
  for (const { url: target, method, headers } of requests) {
    assert.equal(target, '/relay/v1/health');
    assert.equal(method, 'GET');
    assert.doesNotMatch(JSON.stringify(headers), /x-raven|authorization|cookie/i);
  }
});

test('connection history ignores deliberate closes and isolates each pairing', () => {
  const history = new Map();
  for (const event of [
    { peer: 'a', kind: 'link-open', at: 1 },
    { peer: 'b', kind: 'link-open', at: 2 },
    { peer: 'a', kind: 'link-closed', at: 3, reason: 'channel-error' },
    { peer: 'a', kind: 'reconnect-attempt', at: 4 },
    { peer: 'a', kind: 'link-open', at: 5 },
    { peer: 'a', kind: 'link-closed', at: 6, reason: 'superseded' },
    { peer: 'b', kind: 'unpaired', at: 7 },
    { peer: 'b', kind: 'paired', at: 8 },
    { peer: 'a', kind: 'link-closed', at: 9, reason: 'node-stopped' }
  ]) updateHistory(history, event);
  assert.deepEqual(history.get('a'), { lastConnectedAt: 5, lastRelayAttemptAt: 4, lastFailure: { at: 3, reason: 'channel-error' } });
  assert.equal(history.has('b'), false);
});

test('per-peer backoff caps at one minute and cancels on takeover, reset and shutdown', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const recovery = new Recovery();
  const calls = [];
  const schedule = id => recovery.schedule(id, 100, () => calls.push(id));
  for (const [i, seconds] of [1, 2, 4, 8, 16, 32, 60, 60].entries()) {
    const delayMs = seconds * 1000;
    assert.deepEqual(schedule('a'), { delayMs, failures: i + 1, retryAt: 100 + delayMs });
    t.mock.timers.tick(delayMs - 1);
    assert.equal(calls.length, i);
    assert.equal(recovery.waiting('a'), 100 + delayMs);
    t.mock.timers.tick(1);
    assert.equal(recovery.waiting('a'), null);
    assert.equal(calls.length, i + 1);
  }
  schedule('a');
  recovery.cancel('a');
  assert.equal(schedule('a').delayMs, 60_000);
  recovery.cancel('a', true);
  assert.equal(schedule('a').delayMs, 1000);
  assert.equal(schedule('b').delayMs, 1000);
  recovery.cancel('a', true);
  t.mock.timers.tick(1000);
  assert.deepEqual(calls.slice(8), ['b']);
  schedule('a');
  schedule('b');
  recovery.stop();
  t.mock.timers.tick(90_000);
  assert.equal(calls.length, 9);
});
