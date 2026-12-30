import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cli } from '../../src/cluster.js';
import { batchArguments, findCommand, registerClient, sameServer, serverCommand } from '../../src/setup-clients.js';
import { BIN } from '../../src/setup-node.js';

const WINDOWS = process.platform === 'win32';

// Stand-ins for the two clients, never the real ones. Their output was copied
// from codex-cli 0.180.0 and Claude Code 2.1.358. Like the real ones, codex
// replaces an entry on "add" and claude refuses to.
const CLIENT = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [dir, client, ...args] = process.argv.slice(2);
const file = join(dir, client + '.json');
const mode = existsSync(join(dir, 'mode')) ? readFileSync(join(dir, 'mode'), 'utf8') : '';
appendFileSync(join(dir, 'calls.jsonl'), JSON.stringify({ client, args, cwd: process.cwd(), pid: process.pid }) + '\\n');
const entries = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
const end = (code, out, err) => { if (out) console.log(out); if (err) console.error(err); process.exit(code); };
if (mode === 'hang') { setInterval(() => {}, 1000); await new Promise(() => {}); }
if (args[1] === 'get') {
  if (mode === 'garbage') end(0, 'something new');
  if (mode === 'broken') end(1, '', 'Error: could not parse the configuration');
  const entry = entries[args[2]];
  if (client === 'codex') {
    if (!entry) end(1, '', "Error: No MCP server named '" + args[2] + "' found.");
    end(0, JSON.stringify({ name: args[2], enabled: entry.enabled !== false, transport: { type: 'stdio', command: entry.command, args: entry.args, env: null } }, null, 2), 'WARNING: something else');
  }
  if (!entry) end(1, '', 'No MCP server named "' + args[2] + '". Configured servers: other');
  end(0, [args[2] + ':', '  Scope: User config (available in all your projects)', '  Status: - Not checked', '  Type: stdio', '  Command: ' + entry.command, '  Args: ' + entry.args.join(' '), '', 'To remove this server, run: claude mcp remove ' + args[2] + ' -s user'].join('\\n'));
}
if (args[1] === 'add') {
  if (mode === 'refuse') end(1, '', 'Error: permission denied');
  if (mode === 'pretend') end(0, 'Added.');
  const split = args.indexOf('--');
  const name = args[split - 1];
  if (client === 'claude' && entries[name]) end(1, '', 'MCP server ' + name + ' already exists in user config');
  entries[name] = { command: args[split + 1], args: args.slice(split + 2) };
  writeFileSync(file, JSON.stringify(entries));
  end(0, 'Added.');
}
end(2, '', 'unexpected command');
`;

/** A folder with fake codex and claude commands. Its name has characters a shell would act on. */
function fakeClients(t, names = ['codex', 'claude']) {
  const dir = mkdtempSync(join(tmpdir(), 'crowstamp setup & clients-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const script = join(dir, 'client.mjs');
  writeFileSync(script, CLIENT);
  for (const name of names) {
    if (WINDOWS) writeFileSync(join(dir, `${name}.cmd`), `@"${process.execPath}" "${script}" "${dir}" ${name} %*\r\n`);
    else {
      writeFileSync(join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${script}" "${dir}" ${name} "$@"\n`);
      chmodSync(join(dir, name), 0o755);
    }
  }
  const { Path, PATH, ...rest } = process.env;
  return {
    dir,
    home: join(dir, 'node home'),
    env: { ...rest, PATH: dir },
    mode: value => writeFileSync(join(dir, 'mode'), value),
    put: (client, entry) => writeFileSync(join(dir, `${client}.json`), JSON.stringify({ crowstamp: entry })),
    entry: client => (existsSync(join(dir, `${client}.json`)) ? JSON.parse(readFileSync(join(dir, `${client}.json`), 'utf8')).crowstamp : null),
    calls: () => (existsSync(join(dir, 'calls.jsonl')) ? readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [])
  };
}

for (const client of ['codex', 'claude']) {
  test(`${client}: adds the server once, with paths intact, and leaves it alone the next time`, async t => {
    const fake = fakeClients(t);
    const { home, env } = fake;
    assert.deepEqual(await registerClient(client, { home, env }), { client, state: 'added' });
    assert.deepEqual(fake.entry(client), { command: process.execPath, args: [BIN, 'mcp', '--home', home] });
    const add = fake.calls().find(call => call.args[1] === 'add');
    assert.deepEqual(add.args.slice(0, add.args.indexOf('--')), client === 'codex' ? ['mcp', 'add', 'crowstamp'] : ['mcp', 'add', '--scope', 'user', 'crowstamp']);
    assert.deepEqual(await registerClient(client, { home, env }), { client, state: 'unchanged' });
    assert.equal(fake.calls().filter(call => call.args[1] === 'add').length, 1);
    // Claude Code starts servers to check them in trusted folders, so it must not run in the person's own.
    for (const { cwd } of fake.calls()) {
      assert.notEqual(resolve(cwd), resolve(process.cwd()));
      assert.equal(existsSync(cwd), false, 'the temporary folder is removed');
    }
  });

  test(`${client}: never adds over another server, or when the answer is not clear`, async t => {
    const fake = fakeClients(t);
    const { home, env } = fake;
    const other = { command: 'node', args: [BIN, 'mcp', '--home', join(fake.dir, 'another home')] };
    fake.put(client, other);
    const conflict = await registerClient(client, { home, env });
    assert.equal(conflict.state, 'conflict');
    assert.match(conflict.message, new RegExp(`${client} mcp remove crowstamp`));
    assert.doesNotMatch(conflict.message, /another home/);
    for (const mode of ['garbage', 'broken']) {
      fake.mode(mode);
      assert.equal((await registerClient(client, { home, env })).state, 'failed', mode);
    }
    assert.deepEqual(fake.entry(client), other);
    assert.ok(fake.calls().every(call => call.args[1] === 'get'));
  });

  test(`${client}: reports "added" only when the client confirms it`, async t => {
    const fake = fakeClients(t);
    for (const [mode, code] of [['refuse', 1], ['pretend', 0]]) {
      fake.mode(mode);
      const result = await registerClient(client, { home: fake.home, env: fake.env });
      assert.equal(result.state, 'failed');
      assert.match(result.message, new RegExp(`exit code ${code}`));
    }
  });
}

test('a client that never answers is stopped, and nothing is added', async t => {
  const fake = fakeClients(t);
  fake.mode('hang');
  const started = Date.now();
  const result = await registerClient('codex', { home: fake.home, env: fake.env, timeoutMs: 1_500 });
  assert.equal(result.state, 'failed');
  assert.ok(Date.now() - started < 15_000);
  const calls = fake.calls();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[1], 'get');
  assert.equal(existsSync(calls[0].cwd), false, 'the client released its working directory');
  assert.throws(() => process.kill(calls[0].pid, 0), { code: 'ESRCH' });
});

test('a missing client and a disabled entry are named as such', async t => {
  const fake = fakeClients(t, ['codex']);
  const { home, env } = fake;
  assert.equal((await registerClient('claude', { home, env })).state, 'not-found');
  fake.put('codex', { command: process.execPath, args: [BIN, 'mcp', '--home', home], enabled: false });
  const result = await registerClient('codex', { home, env });
  assert.equal(result.state, 'unchanged');
  assert.match(result.message, /turned off/);
});

test('a copy in the npx cache is not registered', async t => {
  const fake = fakeClients(t);
  const copy = join(fake.dir, '_npx', 'a1', 'package');
  mkdirSync(copy, { recursive: true });
  const root = fileURLToPath(new URL('../../', import.meta.url));
  cpSync(join(root, 'src'), join(copy, 'src'), { recursive: true });
  cpSync(join(root, 'package.json'), join(copy, 'package.json'));
  const cached = await import(pathToFileURL(join(copy, 'src', 'setup-clients.js')).href);
  const result = await cached.registerClient('codex', { home: fake.home, env: fake.env });
  assert.equal(result.state, 'failed');
  assert.match(result.message, /npm install -g/);
  assert.deepEqual(fake.calls(), []);
});

test('sameServer accepts the forms in the README and no others', () => {
  const home = resolve('somewhere', 'a home');
  const usual = join(homedir(), '.raven');
  assert.ok(sameServer({ command: 'node', args: `${BIN} mcp --home ${home}` }, home));
  assert.ok(sameServer({ command: 'crowstamp', args: `mcp --home ${home}` }, home));
  assert.ok(sameServer({ command: 'node', args: `${BIN} mcp` }, usual));
  assert.ok(sameServer({ command: 'crowstamp', args: 'mcp' }, usual));
  assert.ok(!sameServer({ command: 'crowstamp', args: 'mcp' }, home));
  assert.ok(!sameServer({ command: 'node', args: `${BIN} mcp` }, home));
  assert.ok(!sameServer({ command: 'node', args: `${BIN}.old mcp --home ${home}` }, home));
  assert.ok(!sameServer({ command: 'python', args: `${BIN} mcp --home ${home}` }, home));
  assert.ok(!sameServer({ command: 'node', args: `${BIN} mcp --home ${home} --extra` }, home));
  assert.ok(!sameServer({ command: '', args: '' }, home));
  if (WINDOWS) assert.ok(sameServer({ command: 'NODE.EXE', args: `${BIN.replaceAll('\\', '/').toUpperCase()} mcp --home ${home.toUpperCase()}` }, home));
});

test('commands are looked up on PATH only, and node keeps a path that upgrades do not remove', t => {
  const fake = fakeClients(t);
  assert.equal(findCommand('codex', fake.env), join(fake.dir, WINDOWS ? 'codex.cmd' : 'codex'));
  assert.equal(findCommand('codex', { PATH: '.' }), null);
  assert.equal(findCommand('codex', {}), null);
  assert.deepEqual(serverCommand(fake.home, {}), [process.execPath, BIN, 'mcp', '--home', fake.home]);
  assert.ok(readdirSync(fake.dir).length > 0);
});

test('batch arguments keep spaces, & and a final backslash, and refuse what cmd.exe would change', () => {
  assert.deepEqual(batchArguments('C:\\a b\\codex.cmd', ['add', 'C:\\x & y\\']), ['/d', '/v:off', '/s', '/c', '""C:\\a b\\codex.cmd" "add" "C:\\x & y\\\\""']);
  for (const bad of ['%PATH%', 'a"b', 'a\nb']) assert.throws(() => batchArguments('codex.cmd', [bad]), { code: 'unsafe-path' });
});

test('setup touches no client unless told to, and one refused client does not stop the other', async t => {
  const fake = fakeClients(t);
  const setup = async (...options) => {
    const result = await cli(['setup', '--home', fake.home, '--label', 'seoul', '--no-stun', '--no-start', '--json', ...options], { env: { PATH: fake.dir } });
    assert.equal(result.stderr, '');
    return { code: result.code, report: JSON.parse(result.stdout) };
  };
  const plain = await setup();
  assert.equal(plain.code, 0);
  assert.deepEqual(plain.report.clients, []);
  assert.deepEqual(fake.calls(), []);

  const other = { command: 'other', args: [] };
  fake.put('codex', other);
  const both = await setup('--codex', '--claude');
  assert.equal(both.code, 3);
  assert.equal(both.report.status, 'error');
  assert.deepEqual(both.report.clients.map(({ client, state }) => [client, state]), [['codex', 'conflict'], ['claude', 'added']]);
  assert.deepEqual(both.report.errors.map(({ step, code }) => [step, code]), [['codex', 'conflict']]);
  assert.deepEqual(fake.entry('codex'), other);

  const again = await setup('--claude');
  assert.equal(again.code, 0);
  assert.equal(again.report.clients[0].state, 'unchanged');
});
