// TURN settings and credentials. Nothing here leaves this machine: the
// credential service is a function, and the TURN server is a UDP socket on
// loopback that only notes that it was asked.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import dgram from 'node:dgram';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { CrowstampNode } from '../../src/node.js';
import { Store } from '../../src/store.js';
import { TurnClient, turnServersFrom } from '../../src/turn.js';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const ROOT = path.join(REPO, 'test-results');
const dirs = [];
const temp = () => {
  mkdirSync(ROOT, { recursive: true });
  const dir = mkdtempSync(path.join(ROOT, 'turn-'));
  dirs.push(dir);
  return dir;
};
after(() => dirs.forEach(dir => rmSync(dir, { recursive: true, force: true })));

const USER = 'synthetic-user';
const SECRET = 'synthetic-credential';
const DEFAULTS = ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'];
const body = (...urls) => ({ iceServers: [{ urls: ['stun:stun.example.org:3478'] }, { urls, username: USER, credential: SECRET }] });
const answer = (value, ok = true) => async () => ({ ok, json: async () => value });
const cli = (home, ...args) => new Promise(resolve => {
  execFile(process.execPath, [path.join(REPO, 'bin', 'crowstamp.js'), ...args, '--home', home], (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
});
const config = home => JSON.parse(readFileSync(path.join(home, 'config.json'), 'utf8'));

test('only TURN over UDP with credentials is used, two servers at most', () => {
  const servers = turnServersFrom(body(
    'turn:a.example.org:3478?transport=udp', 'turn:a.example.org:80?transport=tcp', 'turns:a.example.org:443?transport=tcp',
    'turn:b.example.org', 'turn:c.example.org:443?transport=udp'
  ));
  assert.deepEqual(servers, [
    { hostname: 'a.example.org', port: 3478, username: USER, password: SECRET, relayType: 'TurnUdp' },
    { hostname: 'b.example.org', port: 3478, username: USER, password: SECRET, relayType: 'TurnUdp' }
  ]);
  const junk = [
    null, 'x', {}, { iceServers: 'x' }, { iceServers: [null, 1, {}] }, { iceServers: [{ urls: 'turn:a.example.org' }] },
    body(7, null, 'turn:', 'turn:a.example.org:0', 'turn:a.example.org:70000', 'turn:a b:3478')
  ];
  for (const value of junk) assert.deepEqual(turnServersFrom(value), []);
});

test('credentials are reused for a while; a failure is reported, not thrown, and not retried at once', async () => {
  let now = 1_000_000;
  let calls = 0;
  let errors = 0;
  let reply = answer(body('turn:a.example.org'));
  const client = new TurnClient({
    service: 'bu-ble',
    now: () => now,
    onError: () => { errors += 1; },
    fetchImpl: (...args) => { calls += 1; return reply(...args); }
  });
  const [first, second] = await Promise.all([client.servers(), client.servers()]);
  assert.equal(first.length, 1);
  assert.equal(second, first);
  await client.servers();
  assert.equal(calls, 1);

  now += 31 * 60 * 1000;
  const failures = [
    async () => { throw new Error('offline'); },
    answer({ error: 'rate-limited' }, false),
    async () => ({ ok: true, json: async () => { throw new SyntaxError('html'); } })
  ];
  for (const failure of failures) {
    reply = failure;
    const before = calls;
    assert.deepEqual(await client.servers(), []);
    assert.deepEqual(await client.servers(), []);
    assert.equal(calls, before + 1);
    now += 31 * 1000;
  }
  assert.equal(errors, 3);
  reply = answer(body('turn:a.example.org'));
  assert.equal((await client.servers()).length, 1);
  assert.throws(() => new TurnClient({ service: 'toString' }), /Unknown TURN service/);
});

test('a new node uses STUN and no TURN unless told otherwise, and the settings can be changed', async () => {
  const dir = temp();
  const home = name => path.join(dir, name);
  const made = await cli(home('a'), 'init', '--label', 'seoul');
  assert.equal(made.code, 0);
  assert.match(made.stdout, /STUN is on .*--no-stun/);
  assert.deepEqual(config(home('a')), { relay: null, stun: DEFAULTS, turn: null });
  await cli(home('b'), 'init', '--label', 'seoul', '--no-stun');
  assert.deepEqual(config(home('b')), { relay: null, stun: [], turn: null });
  const both = await cli(home('c'), 'init', '--label', 'seoul', '--stun', 'stun:stun.example.org:3478', '--turn', 'bu-ble');
  assert.match(both.stdout, /TURN is on \(bu-ble\).*cannot read them/);
  assert.deepEqual(config(home('c')), { relay: null, stun: ['stun:stun.example.org:3478'], turn: 'bu-ble' });

  await cli(home('c'), 'config', '--no-turn', '--stun', 'default');
  assert.deepEqual(config(home('c')), { relay: null, stun: DEFAULTS, turn: null });
  const refused = [['--turn', 'turn:example.org'], ['--turn', 'bu-ble', '--no-turn'], ['--stun', 'default', '--no-stun'], ['--stun', 'turn:example.org']];
  for (const args of refused) assert.notEqual((await cli(home('c'), 'config', ...args)).code, 0, args.join(' '));
  assert.deepEqual(config(home('c')), { relay: null, stun: DEFAULTS, turn: null });
});

test('a node made before TURN existed keeps its settings and never asks for credentials', async () => {
  const store = new Store(path.join(temp(), 'node'));
  store.init({ label: 'seoul' });
  store.saveConfig({ relay: null, stun: [] });
  let calls = 0;
  const turnFetch = () => { calls += 1; return answer(body())(); };
  const node = await new CrowstampNode(store.home, { faults: new Set(), turnFetch }).start();
  try {
    assert.equal('turn' in await node.invite(), false);
    assert.deepEqual([calls, node.status().stun, node.status().turn], [0, false, false]);
  } finally {
    await node.stop();
  }
});

test('with TURN on, a connection asks the TURN server for an address; without credentials the result says so', async () => {
  let asked = 0;
  const server = dgram.createSocket('udp4');
  // 0x0003 is a TURN Allocate request; 0x2112a442 is the STUN magic cookie.
  server.on('message', message => {
    if (message.length >= 20 && message.readUInt16BE(0) === 0x0003 && message.readUInt32BE(4) === 0x2112a442) asked += 1;
  });
  await new Promise(resolve => server.bind(0, '127.0.0.1', resolve));
  const store = new Store(path.join(temp(), 'node'));
  store.init({ label: 'seoul', turn: 'bu-ble' });
  let reply = answer(body(`turn:127.0.0.1:${server.address().port}?transport=udp`));
  const node = await new CrowstampNode(store.home, { faults: new Set(), turnFetch: (...args) => reply(...args) }).start();
  try {
    assert.equal((await node.invite()).turn, 'ready');
    assert.ok(asked > 0, 'the TURN server was asked');
    for (const name of ['config.json', 'state.json', 'evidence.jsonl', 'peers.json'].filter(item => existsSync(store.file(item)))) {
      const saved = readFileSync(store.file(name), 'utf8');
      assert.equal(saved.includes(SECRET) || saved.includes(USER), false, name);
    }

    let errors = 0;
    node.on('turn-error', () => { errors += 1; });
    node.turn.until = 0;
    reply = async () => { throw new Error('offline'); };
    const invite = await node.invite();
    assert.equal(invite.turn, 'unavailable');
    assert.match(invite.code, /^raven1-/);
    assert.equal(errors, 1);
  } finally {
    await node.stop();
    server.close();
  }
});
