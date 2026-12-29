import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../examples/verify-handoff.js', import.meta.url));
let dir;
let repo;
let first;
let second;

// Only repositories made here, with no user or system configuration.
const gitEnv = extra => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const who = { NAME: 'Test', EMAIL: 'test@example.invalid' };
  for (const [key, value] of Object.entries(who)) Object.assign(env, { [`GIT_AUTHOR_${key}`]: value, [`GIT_COMMITTER_${key}`]: value });
  return { ...env, GIT_CONFIG_GLOBAL: path.join(dir, 'no-config'), GIT_CONFIG_NOSYSTEM: '1', ...extra };
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

function commit(where, text) {
  writeFileSync(path.join(where, 'file.txt'), text);
  git(where, 'add', 'file.txt');
  git(where, 'commit', '-q', '-m', text);
  return git(where, 'rev-parse', 'HEAD');
}

let files = 0;
function write(value, folder = dir) {
  const file = path.join(folder, `input-${files += 1}.json`);
  writeFileSync(file, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
  return file;
}
const reportOf = (extra = {}) => ({ commit: second, run: 'ci-42', tests: 'passed', ...extra });
const recordOf = (extra = {}) => ({ schema: 'crowstamp.test-record/1', source: 'our-ci', commit: second, run: 'ci-42', tests: 'passed', clean: true, ...extra });

function check({ report = reportOf(), record = recordOf(), where = repo, args = [], cwd, env } = {}) {
  const argv = [SCRIPT, '--repo', where, '--report', write(report), '--record', write(record), '--json', ...args];
  return new Promise(resolve => {
    execFile(process.execPath, argv, { cwd, env: env ?? process.env, windowsHide: true, timeout: 30_000 }, (error, stdout, stderr) => {
      const out = stdout ? JSON.parse(stdout) : null;
      resolve({ code: error ? error.code : 0, out, stderr, verdict: out?.verdict, reasons: out?.checks.map(item => item.reason) });
    });
  });
}

/** Checks that only read can run side by side, a few at a time. */
async function checkAll(inputs) {
  const results = [];
  for (let at = 0; at < inputs.length; at += 6) results.push(...await Promise.all(inputs.slice(at, at + 6).map(check)));
  return results;
}

const snapshot = where => readdirSync(where, { recursive: true }).sort().map(name => {
  const file = path.join(where, name);
  const { mtimeMs, size } = statSync(file);
  return [name, mtimeMs, size];
});

before(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'crowstamp handoff-'));
  writeFileSync(path.join(dir, 'no-config'), '');
  repo = path.join(dir, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  first = commit(repo, 'one');
  second = commit(repo, 'two');
});
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test('a report is confirmed only by the commit and an independent record, and the repository is not touched', async () => {
  const was = snapshot(repo);
  const { code, out, stderr } = await check({ args: ['--require-head'] });
  assert.deepEqual([code, stderr], [0, '']);
  assert.deepEqual(out, {
    schema: 'crowstamp.handoff/1', status: 'pass', verdict: 'confirmed', reported: reportOf(), source: 'our-ci',
    checks: [
      { check: 'commit', status: 'pass', reason: 'in-repository' },
      { check: 'head', status: 'pass', reason: 'head-is-commit' },
      { check: 'tests', status: 'pass', reason: 'result-matches' }
    ]
  });
  assert.deepEqual(snapshot(repo), was);
});

test('a failure that both sides report is confirmed, but never exits 0', async () => {
  const { code, verdict } = await check({ report: reportOf({ tests: 'failed' }), record: recordOf({ tests: 'failed' }) });
  assert.deepEqual([code, verdict], [1, 'confirmed-failure']);
  const text = spawnSync(process.execPath, [SCRIPT, '--repo', repo, '--report', write(reportOf({ tests: 'failed' })), '--record', write(recordOf({ tests: 'failed' }))], { encoding: 'utf8' });
  assert.match(text.stdout, /^CONFIRMED, AND THE TESTS FAILED\n/);
});

test('a contradiction fails, and missing evidence is pending', async () => {
  const cases = [
    [{ record: recordOf({ tests: 'failed' }) }, 1, 'contradicted', 'result-differs'],
    [{ report: reportOf({ tests: 'failed' }) }, 1, 'contradicted', 'result-differs'],
    [{ record: recordOf({ commit: first }) }, 1, 'contradicted', 'run-tested-another-commit'],
    [{ record: recordOf({ run: 'ci-41' }) }, 2, 'not-established', 'record-of-another-run'],
    [{ record: recordOf({ run: 'CI-42' }) }, 2, 'not-established', 'record-of-another-run'],
    [{ record: recordOf({ clean: false }) }, 2, 'not-established', 'tested-files-not-clean'],
    [{ record: recordOf({ clean: false, tests: 'failed' }) }, 1, 'contradicted', 'result-differs']
  ];
  const results = await checkAll(cases.map(([input]) => input));
  results.forEach((result, index) => assert.deepEqual([result.code, result.verdict, result.reasons.at(-1)], cases[index].slice(1)));
});

test('HEAD matters only when it is asked for', async () => {
  const older = { report: reportOf({ commit: first }), record: recordOf({ commit: first }) };
  assert.equal((await check(older)).code, 0);
  const strict = await check({ ...older, args: ['--require-head'] });
  assert.deepEqual([strict.code, strict.reasons[1]], [1, 'head-is-not-commit']);
  const empty = path.join(dir, 'empty');
  mkdirSync(empty);
  git(empty, 'init', '-q');
  assert.deepEqual((await check({ where: empty, args: ['--require-head'] })).reasons.slice(0, 2), ['not-in-repository', 'head-is-not-commit']);
});

test('only the reported ID itself counts, not what Git would take for it', async () => {
  const both = id => ({ report: reportOf({ commit: id }), record: recordOf({ commit: id }) });
  assert.deepEqual((await check(both('1'.repeat(40)))).reasons, ['not-in-repository', 'result-matches']);
  const tree = await check(both(git(repo, 'rev-parse', 'HEAD^{tree}')));
  assert.deepEqual([tree.code, tree.reasons[0]], [1, 'not-a-commit']);

  // A branch can be named like a 64-digit ID.
  const name = 'a'.repeat(64);
  git(repo, 'branch', name);
  assert.equal((await check(both(name))).reasons[0], 'not-in-repository');
  git(repo, 'branch', '-D', name);

  // "git replace" can make an ID that is not there resolve to a commit that is.
  const ghost = '2'.repeat(40);
  git(repo, 'update-ref', `refs/replace/${ghost}`, second);
  assert.equal((await check(both(ghost))).reasons[0], 'not-in-repository');
  git(repo, 'update-ref', '-d', `refs/replace/${ghost}`);
});

test('a SHA-256 repository needs the full 64 digits', async t => {
  const wide = path.join(dir, 'sha256');
  mkdirSync(wide);
  try {
    git(wide, 'init', '-q', '--object-format=sha256');
  } catch {
    return t.skip('this Git has no SHA-256 repositories');
  }
  const id = commit(wide, 'one');
  assert.equal(id.length, 64);
  assert.equal((await check({ where: wide, report: reportOf({ commit: id }), record: recordOf({ commit: id }) })).code, 0);
  const short = id.slice(0, 40);
  assert.equal((await check({ where: wide, report: reportOf({ commit: short }), record: recordOf({ commit: short }) })).reasons[0], 'not-in-repository');
});

test('a partial clone is not asked to download a missing commit', async () => {
  git(repo, 'config', 'uploadpack.allowFilter', 'true');
  git(repo, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  const partial = path.join(dir, 'partial');
  git(dir, 'clone', '-q', '--depth', '1', '--no-checkout', '--filter=blob:none', pathToFileURL(repo).href, partial);
  const older = { where: partial, report: reportOf({ commit: first }), record: recordOf({ commit: first }) };
  assert.equal((await check(older)).reasons[0], 'not-in-repository');
  assert.equal((await check(older)).reasons[0], 'not-in-repository', 'the first check did not fetch it either');
  // The same question, asked without the precautions, does download it.
  assert.equal(git(partial, 'cat-file', '-t', first), 'commit');
  assert.equal((await check(older)).code, 0);
});

test('the named folder decides, not a repository around it or the environment', async () => {
  const inner = path.join(repo, 'inner');
  mkdirSync(inner);
  const nested = await check({ where: inner });
  assert.deepEqual([nested.code, nested.out], [3, null]);
  assert.match(nested.stderr, /top folder/);
  rmSync(inner, { recursive: true });
  const other = path.join(dir, 'other');
  mkdirSync(other);
  git(other, 'init', '-q');
  assert.equal((await check({ where: other, env: { ...process.env, GIT_DIR: path.join(repo, '.git') } })).reasons[0], 'not-in-repository');
  // A linked worktree and a relative path are fine.
  const linked = path.join(dir, 'linked');
  git(repo, 'worktree', 'add', '-q', '--detach', linked, first);
  assert.equal((await check({ where: '.', cwd: linked })).code, 0);
  assert.equal((await check({ where: '//server.invalid/share' })).code, 3);
});

test('nothing in the repository is run: hooks, configured programs or a planted git', async () => {
  const trap = path.join(dir, 'trap');
  mkdirSync(trap);
  git(trap, 'init', '-q');
  const id = commit(trap, 'one');
  const mark = path.join(dir, 'ran').replaceAll('\\', '/');
  const command = `echo ran > "${mark}"`;
  for (const name of ['core.fsmonitor', 'core.pager', 'core.sshCommand', 'alias.cat-file', 'alias.rev-parse']) git(trap, 'config', name, name.startsWith('alias') ? `!${command}` : command);
  if (process.platform === 'win32') copyFileSync(path.join(process.env.SystemRoot, 'System32', 'hostname.exe'), path.join(trap, 'git.exe'));
  const { NoDefaultCurrentDirectoryInExePath, ...env } = process.env;
  const result = await check({ where: '.', cwd: trap, env, report: reportOf({ commit: id }), record: recordOf({ commit: id }), args: ['--require-head'] });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(existsSync(mark), false);
});

test('a record inside the repository is refused, because the peer could have committed it', async () => {
  const file = write(recordOf(), repo);
  const run = () => spawnSync(process.execPath, [SCRIPT, '--repo', repo, '--report', write(reportOf()), '--record', file], { encoding: 'utf8' });
  const result = run();
  assert.deepEqual([result.status, result.stdout], [3, '']);
  assert.match(result.stderr, /inside the repository/);
  rmSync(file);
  assert.equal(run().status, 3);
});

test('malformed inputs are refused without repeating what they hold', async () => {
  const secret = 'do-not-print-this';
  const bad = [
    { report: '{' }, { report: '[]' }, { report: 'null' }, { report: { ...reportOf(), note: secret } }, { report: { commit: second, run: 'ci-42' } },
    { report: reportOf({ commit: second.slice(0, 12) }) }, { report: reportOf({ commit: second.toUpperCase() }) }, { report: reportOf({ commit: `${second}\n` }) },
    { report: reportOf({ commit: '--all' }) }, { report: reportOf({ run: `${secret} $(x)` }) }, { report: reportOf({ run: 'a'.repeat(33) }) },
    { report: reportOf({ run: 42 }) }, { report: reportOf({ tests: secret }) }, { report: recordOf() }, { report: Buffer.from([0x7b, 0xc3, 0x28, 0x7d]) },
    { report: `{"commit":"${first}","commit":"${second}","run":"ci-42","tests":"passed"}` },
    { report: `{"commit":"${first}","comm\\u0069t":"${second}","run":"ci-42","tests":"passed"}` },
    // Escaped quotes in a value that JSON.parse drops must not upset the count of the names.
    { report: `{"commit":"\\":\\"x\\":","commit":"${second}","run":"ci-42","tests":"passed"}` },
    { report: `${JSON.stringify(reportOf())}${' '.repeat(17_000)}` },
    { record: reportOf() }, { record: recordOf({ clean: 'true' }) }, { record: recordOf({ source: secret.toUpperCase() }) }, { record: recordOf({ schema: 'crowstamp.test-record/2' }) }
  ];
  (await checkAll(bad)).forEach((result, index) => {
    assert.deepEqual([result.code, result.out], [3, null], JSON.stringify(bad[index]));
    assert.doesNotMatch(result.stderr, /do-not-print-this|input-\d/i);
  });
  // Windows PowerShell's ">" writes UTF-16 with a byte order mark.
  assert.equal((await check({ record: Buffer.from(`\ufeff${JSON.stringify(recordOf())}`, 'utf16le') })).code, 0);
});

test('missing options and unreadable files have their own exit codes', async () => {
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  assert.equal(run().status, 64);
  assert.equal(run('--repo', repo, '--report', write(reportOf())).status, 64);
  assert.equal(run('--repo', repo, '--fetch').status, 64);
  assert.equal(run('--repo', repo, '--report', path.join(dir, 'nothing'), '--record', write(recordOf())).status, 3);
  assert.equal(run('--repo', path.join(dir, 'nothing'), '--report', write(reportOf()), '--record', write(recordOf())).status, 3);
  assert.equal(readFileSync(SCRIPT, 'utf8').includes('fetch('), false);
});
