import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { parseArgs } from 'node:util';
import { ControlError } from '../../src/ipc.js';
import { runSetup, SETUP_OPTIONS } from '../../src/setup.js';
import { BIN } from '../../src/setup-node.js';
import { Store } from '../../src/store.js';

class UsageError extends Error {}
const SAFETY = '11111 22222 33333';
const COMMON = {
  home: { type: 'string' }, label: { type: 'string' }, json: { type: 'boolean' }, wait: { type: 'string' }, peer: { type: 'string' },
  relay: { type: 'string' }, 'no-relay': { type: 'boolean' }, stun: { type: 'string', multiple: true }, 'no-stun': { type: 'boolean' },
  turn: { type: 'string' }, 'no-turn': { type: 'boolean' }
};

/** A node that exists only as answers to admin calls. It runs from the start unless told otherwise. */
function fakeNode({ running = true } = {}) {
  const node = {
    running, calls: [], peers: [],
    spawned: [],
    async admin(home, method, params) {
      if (!node.running) throw new ControlError('not-running', 'The Crowstamp node is not running.');
      node.calls.push(method === 'accept' ? `accept ${params.code}` : method === 'forget' ? `forget ${params.peer}` : method);
      if (method === 'status') return { node: 'seoul', peers: [] };
      if (method === 'peers') return node.peers;
      if (method === 'invite') return { code: 'INVITE', node: 'seoul', expiresInMinutes: 30 };
      if (method === 'forget') return { peer: params.peer, forgotten: true };
      if (method === 'accept') {
        if (params.code === 'their-invite') return { kind: 'reply', code: 'REPLY', peer: 'busan', safety: SAFETY };
        if (params.code === 'their-reply') return { kind: 'paired', peer: 'busan', safety: SAFETY };
        throw new ControlError('failed', 'This is not a Crowstamp code.');
      }
      throw new Error(`unexpected ${method}`);
    },
    link: { gen: 1, state: 'open' },
    waitForLink: async () => node.link,
    /** Stands in for child_process.spawn. */
    spawnNode(command, args, options) {
      const child = Object.assign(new EventEmitter(), { unref() { child.unreferenced = true; }, kill() { child.killed = true; } });
      node.spawned.push({ command, args, options, child });
      node.onSpawn?.(child);
      return child;
    }
  };
  return node;
}

function tempHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'crowstamp-setup-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return join(dir, 'home');
}

/**
 * Runs setup in this process. script is a list of [prompt, answer] for a
 * person at a terminal; an answer of null closes the input, like Ctrl+D.
 */
async function setup(home, argv, { node = fakeNode(), script, stdin = '', linkPair, probe, ...test } = {}) {
  const { values, positionals } = parseArgs({ args: argv, options: { ...COMMON, ...SETUP_OPTIONS }, allowPositionals: true });
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  let unread = '';
  const steps = [...(script ?? [])];
  output.setEncoding('utf8').on('data', chunk => {
    text += chunk;
    unread += chunk;
    if (!steps.length || !steps[0][0].test(unread)) return;
    unread = '';
    const [, answer] = steps.shift();
    setImmediate(() => (answer === null ? input.end() : input.write(`${answer}\n`)));
  });
  if (!script) input.end(stdin);
  const code = await runSetup({
    home, values, args: positionals, admin: node.admin, waitForLink: node.waitForLink, UsageError, linkPair, probe,
    stunList: list => list.flatMap(value => (value === 'default' ? ['stun:default.invalid:3478'] : [value])),
    turnService: value => value,
    oneOf: (all, name) => { if (all[name] && all[`no-${name}`]) throw new UsageError('not both'); }
  }, { env: { PATH: '' }, input, output, interactive: Boolean(script), spawnNode: node.spawnNode, ...test });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(steps.map(([prompt]) => prompt), [], `prompts never shown; output was:\n${text}`);
  return { code, text, report: values.json ? JSON.parse(text) : null };
}

const contents = home => Object.fromEntries(readdirSync(home).sort().map(name => [name, readFileSync(join(home, name), 'utf8')]));

test('wrong options are refused before anything is created', async t => {
  const home = tempHome(t);
  for (const argv of [
    ['--json'], ['--label', 'Seoul'], ['--label', 'seoul', '--pair', 'maybe'], ['--label', 'seoul', 'extra'],
    ['--label', 'seoul', '--pair', 'invite', 'code'], ['--label', 'seoul', '--pair', 'link'], ['--label', 'seoul', '--pair', 'join', '--json'],
    ['--label', 'seoul', '--pair', 'invite', '--no-start'], ['--label', 'seoul', '--wait=-1'], ['--label', 'seoul', '--wait', 'soon'],
    ['--label', 'seoul', '--relay', 'ftp://x'], ['--label', 'seoul', '--stun', 'stun:a:1', '--no-stun'], ['--label', 'seoul', '--peer', 'busan'],
    ['--label', 'seoul', '--pair', 'accept']
  ]) {
    const node = fakeNode();
    await assert.rejects(setup(home, argv, { node }), UsageError, argv.join(' '));
    assert.equal(existsSync(home), false, argv.join(' '));
    assert.deepEqual([node.calls, node.spawned], [[], []]);
  }
});

test('a fresh home gets a node that runs on its own, and a second run changes nothing', async t => {
  const home = tempHome(t);
  const node = fakeNode({ running: false });
  node.onSpawn = () => { node.running = true; };
  const first = await setup(home, ['--label', 'seoul', '--json'], { node });
  assert.equal(first.code, 0);
  assert.deepEqual(first.report.node, { label: 'seoul', home, created: true, state: 'started' });
  assert.deepEqual([first.report.status, first.report.pairing, first.report.clients, first.report.errors], ['pass', { mode: 'none', state: 'none' }, [], []]);
  const [{ command, args, options, child }] = node.spawned;
  assert.deepEqual([command, args], [process.execPath, [BIN, 'up', '--home', home]]);
  assert.deepEqual([options.detached, options.stdio, options.windowsHide, options.cwd], [true, 'ignore', true, home]);
  assert.equal(child.unreferenced, true);

  const before = contents(home);
  for (const argv of [['--json'], ['--json', '--label', 'seoul', '--stun', 'default']]) {
    const again = await setup(home, argv, { node });
    assert.equal(again.code, 0);
    assert.deepEqual(again.report.node, { label: 'seoul', home, created: false, state: 'running' });
  }
  assert.equal(node.spawned.length, 1);
  await assert.rejects(setup(home, ['--label', 'busan'], { node }), /already has a node called "seoul"/);
  await assert.rejects(setup(home, ['--no-stun', '--turn', 'bu-ble'], { node }), /other settings \(stun, turn\)/);
  assert.deepEqual(contents(home), before);
});

test('--no-start leaves the node stopped', async t => {
  const node = fakeNode({ running: false });
  const { code, report } = await setup(tempHome(t), ['--label', 'seoul', '--no-start', '--json'], { node });
  assert.deepEqual([code, report.node.state, node.spawned.length], [0, 'stopped', 0]);
  assert.match(report.next[0], /crowstamp up --home/);
});

test('a home that lost its identity, is damaged or is a file is never written to', async t => {
  const lost = tempHome(t);
  mkdirSync(lost);
  writeFileSync(join(lost, 'state.json'), '{"seq":41}');
  const torn = tempHome(t);
  new Store(torn).init({ label: 'seoul' });
  writeFileSync(join(torn, 'identity.json'), '{"label":');
  const noToken = tempHome(t);
  new Store(noToken).init({ label: 'seoul' });
  unlinkSync(join(noToken, 'control.token'));
  for (const [home, expected] of [[lost, 'home-in-use'], [torn, 'home-damaged'], [noToken, 'home-damaged']]) {
    const before = contents(home);
    const node = fakeNode();
    const { code, report } = await setup(home, ['--label', 'seoul', '--json', '--codex'], { node });
    assert.equal(code, 3);
    assert.deepEqual(report.errors.map(error => [error.step, error.code]), [['node', expected]]);
    assert.deepEqual([contents(home), node.calls, report.clients], [before, [], []]);
  }
  const file = tempHome(t);
  writeFileSync(file, 'text');
  assert.equal((await setup(file, ['--label', 'seoul', '--json'])).report.errors[0].code, 'home-not-a-folder');
  assert.equal(readFileSync(file, 'utf8'), 'text');
});

test('a node that cannot be started is reported, and an unknown listener is left alone', async t => {
  const argv = ['--label', 'seoul', '--json', '--pair', 'invite'];
  const dies = fakeNode({ running: false });
  dies.onSpawn = child => setImmediate(() => child.emit('exit', 3));
  const died = await setup(tempHome(t), argv, { node: dies });
  assert.deepEqual([died.code, died.report.errors[0].code, died.report.node.state], [3, 'start-failed', 'stopped']);

  const slow = fakeNode({ running: false });
  const late = await setup(tempHome(t), argv, { node: slow, startTimeoutMs: 300 });
  assert.equal(late.report.errors[0].code, 'start-timeout');
  assert.equal(slow.spawned[0].child.killed, true);

  // Someone else started the node first: ours ends, but a node answers.
  const raced = fakeNode({ running: false });
  raced.onSpawn = child => setImmediate(() => { child.emit('exit', 3); raced.running = true; });
  assert.equal((await setup(tempHome(t), ['--label', 'seoul', '--json'], { node: raced })).report.node.state, 'running');

  const stranger = fakeNode();
  stranger.admin = async () => { throw new ControlError('unverified-node', 'not this node'); };
  const refused = await setup(tempHome(t), argv, { node: stranger });
  assert.deepEqual([refused.code, refused.report.errors[0].code, stranger.spawned.length], [3, 'unverified-node', 0]);
});

test('scripts can invite and accept, and get codes and safety numbers as JSON', async t => {
  const home = tempHome(t);
  const invited = await setup(home, ['--label', 'seoul', '--json', '--pair', 'invite']);
  assert.equal(invited.code, 2);
  assert.deepEqual(invited.report.pairing, { mode: 'invite', state: 'waiting', code: 'INVITE', expiresInMinutes: 30 });

  const replied = await setup(home, ['--json', '--pair', 'accept'], { stdin: 'their-invite\n' });
  assert.equal(replied.code, 2);
  assert.deepEqual(replied.report.pairing, { mode: 'accept', state: 'waiting', peer: 'busan', safety: SAFETY, verified: false, code: 'REPLY' });

  const paired = await setup(home, ['--json', '--pair', 'accept', 'their-reply']);
  assert.equal(paired.code, 0);
  assert.deepEqual(paired.report.pairing, { mode: 'accept', state: 'connected', peer: 'busan', safety: SAFETY, verified: false, link: { gen: 1, state: 'open' } });
  assert.match(paired.report.next.join('\n'), /Compare the safety number/);

  const offline = fakeNode();
  offline.link = null;
  const opening = await setup(home, ['--json', '--pair', 'accept', 'their-reply'], { node: offline });
  assert.deepEqual([opening.code, opening.report.pairing.state], [2, 'opening']);

  const bad = await setup(home, ['--json', '--pair', 'accept', 'junk']);
  assert.deepEqual([bad.code, bad.report.pairing.state, bad.report.errors[0].step], [3, 'failed', 'pairing']);
  // Plain output has the code on a line of its own.
  const plain = await setup(home, ['--no-input', '--pair', 'invite']);
  assert.ok(plain.text.split('\n').includes('INVITE'));
});

test('a person is asked for a name, a reply code and the safety number, then offered a test message', async t => {
  const home = tempHome(t);
  const node = fakeNode();
  const probed = [];
  const { code, text } = await setup(home, [], {
    node,
    probe: async params => { probed.push(params); return { peer: params.peer, ok: true, id: 'seoul#1' }; },
    script: [
      [/Name for this node/, 'My PC'], [/Name for this node/, 'seoul'], [/Choose 1-3/, 'nonsense'], [/Choose 1-3/, '2'],
      [/Paste their reply code/, 'junk'], [/not a Crowstamp code[\s\S]*Paste their reply code/, 'their-reply'],
      [/"same" or "different"/, 'yes'], [/"same" or "different"/, 'same'], [/short test message[\s\S]*\[y\/N\]/, 'y']
    ]
  });
  assert.equal(code, 0, text);
  assert.equal(new Store(home).load().identity.label, 'seoul');
  assert.deepEqual(probed, [{ home, peer: 'busan' }]);
  assert.match(text, /seoul#1 arrived at busan[\s\S]*Setup is done\./);
});

test('different safety numbers unpair the other node, and no test message is offered', async t => {
  const node = fakeNode();
  const { code, text } = await setup(tempHome(t), ['--label', 'seoul', '--pair', 'accept'], {
    node, probe: () => assert.fail('must not send'),
    script: [[/Paste the code/, 'their-invite'], [/Press Enter once busan/, ''], [/"same" or "different"/, 'different']]
  });
  assert.equal(code, 3);
  assert.ok(node.calls.includes('forget busan'));
  assert.match(text, /numbers differ/);
  assert.doesNotMatch(text, /forget busan/);
});

test('leaving things for later is not an error, and neither sends nor claims anything', async t => {
  const node = fakeNode();
  const probe = () => assert.fail('must not send');
  const home = tempHome(t);
  const skipped = await setup(home, ['--label', 'seoul'], { node, probe, script: [[/Choose 1-3/, '']] });
  assert.equal(skipped.code, 0);
  const later = await setup(home, ['--pair', 'accept'], { node, probe, script: [[/Paste the code/, 'their-reply'], [/"same" or "different"/, '']] });
  assert.equal(later.code, 0);
  assert.match(later.text, /Next: Compare the safety number with busan/);
  const waiting = await setup(home, ['--pair', 'invite'], { node, probe, script: [[/Paste their reply/, '']] });
  assert.equal(waiting.code, 2);
});

test('closing the input ends setup at once and keeps what was done', async t => {
  const home = tempHome(t);
  const unnamed = await setup(home, [], { script: [[/Name for this node/, null]] });
  assert.equal(unnamed.code, 2);
  assert.equal(existsSync(home), false);
  const { code, text } = await setup(home, ['--label', 'seoul'], { script: [[/Choose 1-3/, null]] });
  assert.equal(code, 2);
  assert.match(text, /Setup was stopped/);
  assert.ok(new Store(home).exists());
  // Also while nothing is being asked, such as waiting for the other person.
  const waiting = await setup(home, ['--pair', 'link'], { linkPair: ({ write }) => { write('waiting'); return new Promise(() => {}); }, script: [[/waiting/, null]] });
  assert.equal(waiting.code, 2);
});

test('link and join go through linkPair, and only verified: true replaces the safety question', async t => {
  const home = tempHome(t);
  const seen = [];
  const linkPair = verified => async ({ ask, write, cancelled, ...rest }) => {
    write('a private link');
    seen.push({ ...rest, answer: await ask('Your turn: '), cancelled: cancelled instanceof Promise });
    return { peer: 'busan', safety: SAFETY, link: { gen: 1 }, verified };
  };
  const probe = async ({ peer }) => ({ peer, ok: false, id: 'seoul#1' });
  const done = await setup(home, ['--label', 'seoul', '--pair', 'link'], { linkPair: linkPair(true), probe, script: [[/a private link\nYour turn/, 'ok'], [/short test message/, 'y']] });
  assert.equal(done.code, 2, 'a test message without a receipt is pending');
  assert.doesNotMatch(done.text, /"same" or "different"/);
  await setup(home, ['--pair', 'join'], { linkPair: linkPair('yes'), script: [[/Your turn/, 'ok'], [/"same" or "different"/, '']] });
  assert.deepEqual(seen, ['link', 'join'].map(role => ({ home, role, answer: 'ok', cancelled: true })));
  const failed = await setup(home, ['--pair', 'join'], { linkPair: async () => { throw new Error('link expired'); }, script: [] });
  assert.equal(failed.code, 3);
  assert.match(failed.text, /Problem: link expired/);
});
