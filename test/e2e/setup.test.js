// The real command with real background nodes and WebRTC on this machine, in
// temporary homes. STUN is off, and no agent client is named or started.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cli, waitFor } from '../../src/cluster.js';
import { connectControl } from '../../src/ipc.js';

async function admin(home, method, params) {
  const control = await connectControl(home, 'admin');
  try {
    return await control.call(method, params);
  } finally {
    control.close();
  }
}

/** Temporary homes whose background nodes are stopped at the end, whatever happened. */
function homes(t, ...names) {
  const dir = mkdtempSync(join(tmpdir(), 'crowstamp setup-'));
  const list = names.map(name => join(dir, name));
  t.after(async () => {
    for (const home of list) {
      await admin(home, 'stop').catch(() => {});
      await waitFor(() => admin(home, 'status').then(() => false, error => ['not-running', 'no-node'].includes(error.code)), { what: 'the node to stop' });
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  });
  return list;
}

async function setup(home, args, { code = 0, input } = {}) {
  // cli() resolves when the output streams close, so it would time out here
  // if the background node had inherited them.
  const result = await cli(['setup', '--home', home, '--json', ...args], { input, timeoutMs: 45_000 });
  assert.equal(result.code, code, result.stdout + result.stderr);
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
}

test('setup starts a node that outlives the command, and a second run keeps node and identity', { timeout: 120_000 }, async t => {
  const [home] = homes(t, 'seoul');
  const first = await setup(home, ['--label', 'seoul', '--no-stun']);
  assert.deepEqual(first.node, { label: 'seoul', home, created: true, state: 'started' });
  assert.equal((await admin(home, 'status')).node, 'seoul');
  const identity = readFileSync(join(home, 'identity.json'), 'utf8');

  const second = await setup(home, []);
  assert.deepEqual(second.node, { label: 'seoul', home, created: false, state: 'running' });
  assert.equal(readFileSync(join(home, 'identity.json'), 'utf8'), identity);

  // After a stop, setup is also the way to start the same node again.
  assert.equal((await cli(['stop', '--home', home])).code, 0);
  await waitFor(() => admin(home, 'status').then(() => false, error => error.code === 'not-running'), { what: 'the node to stop' });
  assert.equal((await setup(home, [])).node.state, 'started');
  assert.equal(readFileSync(join(home, 'identity.json'), 'utf8'), identity);
});

test('two fresh homes pair through setup alone and carry a message', { timeout: 120_000 }, async t => {
  const [seoul, busan] = homes(t, 'seoul', 'busan');
  const invited = await setup(seoul, ['--label', 'seoul', '--no-stun', '--pair', 'invite'], { code: 2 });
  const replied = await setup(busan, ['--label', 'busan', '--no-stun', '--pair', 'accept'], { code: 2, input: `${invited.pairing.code}\n` });
  assert.equal(replied.pairing.peer, 'seoul');
  const paired = await setup(seoul, ['--pair', 'accept'], { input: replied.pairing.code });
  assert.equal(paired.pairing.state, 'connected');
  assert.equal(paired.pairing.peer, 'busan');
  assert.equal(paired.pairing.safety, replied.pairing.safety);
  assert.equal(paired.pairing.verified, false, 'no program can compare the numbers for the person');

  const probe = await cli(['probe', 'busan', '--home', seoul, '--json']);
  assert.equal(probe.code, 0, probe.stdout + probe.stderr);
  assert.equal(JSON.parse(probe.stdout).ok, true);

  const used = await setup(seoul, ['--pair', 'accept'], { code: 3, input: replied.pairing.code });
  assert.deepEqual([used.status, used.errors[0].step], ['error', 'pairing']);
  assert.equal((await admin(seoul, 'peers')).length, 1);
});
