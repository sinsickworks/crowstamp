#!/usr/bin/env node
// Checks what a peer reported about a handoff ("commit X, run Y, tests
// passed") against two things on this machine: a Git repository you name and a
// test record that did not come from the peer. It only reads. It runs no code
// or command from the report, the record or the repository, and fetches nothing.
//
//   node examples/verify-handoff.js --repo <dir> --report <file> --record <file>
//                                   [--require-head] [--json]
//
// The report is the peer's claim, as plain JSON with exactly these fields:
//
//   { "commit": "<full lowercase commit ID>", "run": "ci-42", "tests": "passed" }
//
// The record says what really happened in that run. You or a system you trust
// writes it, never the peer:
//
//   { "schema": "crowstamp.test-record/1", "source": "our-ci",
//     "commit": "<full commit ID the run tested>", "run": "ci-42",
//     "tests": "passed", "clean": true }
//
//   source  a short name for who ran the tests
//   run     the ID that this source gave the run, up to 32 letters, digits, "_", "-"
//   tests   "passed" or "failed", from the exit code of the test command
//   clean   true only if the tested files were exactly that commit, for example
//           a fresh checkout where "git status --porcelain" printed nothing
//
// To get there:
//
//   1. Fetch the peer's commit yourself, for example: git -C <dir> fetch origin
//   2. Copy the result of run ci-42 from your CI into the record. Keep the file
//      outside the repository, where a peer's commit cannot supply it.
//   3. Run this check. Running the peer's tests yourself runs the peer's code:
//      do that only where you would run it anyway.
//
// Exit codes: 0 the report is confirmed and the tests passed, 1 the report is
// contradicted or the tests failed, 2 not enough to tell, 3 an input could not
// be used, 64 wrong options. --require-head also needs the repository's HEAD to
// be that commit.
//
// Limits. It cannot tell who wrote the record, only that it is not inside the
// repository. It trusts the "clean" field. The commit exists here, which does
// not mean that it is on a branch, was reviewed or is safe. HEAD can match while
// files in the working folder differ; that is not checked, because asking Git
// can run programs that the repository's configuration names. "Passed" covers
// what those tests cover. Git must be on PATH; Git's own ownership check
// (safe.directory) stays on.

import { execFile } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const USAGE = 'usage: verify-handoff.js --repo <dir> --report <file> --record <file> [--require-head] [--json]';
const EXIT = { pass: 0, fail: 1, pending: 2, error: 3, usage: 64 };
const MAX_BYTES = 16 * 1024;
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const TESTS = /^(?:passed|failed)$/;
const RUN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const REPORT = { commit: COMMIT, run: RUN, tests: TESTS };
const RECORD = { schema: /^crowstamp\.test-record\/1$/, source: /^[a-z][a-z0-9-]{0,31}$/, ...REPORT, clean: 'boolean' };

/** An input that cannot be used. Messages never repeat what a file holds. */
class InputError extends Error {}

function readInput(file, what, fields) {
  let bytes;
  try {
    if (!statSync(file).isFile()) throw new Error('not a file');
    bytes = readFileSync(file);
  } catch {
    throw new InputError(`Could not read the ${what}.`);
  }
  if (bytes.length > MAX_BYTES) throw new InputError(`The ${what} is larger than 16 KiB.`);
  let text;
  let value;
  try {
    // Windows PowerShell writes redirected output as UTF-16. The decoder drops a byte order mark.
    text = new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8', { fatal: true }).decode(bytes);
    value = JSON.parse(text);
  } catch {
    throw new InputError(`The ${what} is not JSON.`);
  }
  const names = Object.keys(fields);
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== names.length || !names.every(name => Object.hasOwn(value, name))) {
    throw new InputError(`The ${what} must have exactly these fields: ${names.join(', ')}.`);
  }
  for (const [name, rule] of Object.entries(fields)) {
    if (rule === 'boolean' ? typeof value[name] !== 'boolean' : typeof value[name] !== 'string' || !rule.test(value[name])) {
      throw new InputError(`The ${what} has no valid "${name}".`);
    }
  }
  // JSON.parse keeps the last of two equal names in silence. Every name is counted here, however it
  // is escaped; text that looks like a name inside a dropped value only adds to the count.
  if ((text.match(/"[^"]*"\s*:/g) ?? []).length !== names.length) throw new InputError(`The ${what} names a field twice.`);
  return value;
}

/** The real path of the repository folder, which has to be a local one. */
function repositoryAt(dir) {
  const network = file => /^[\\/]{2}(?![.?][\\/][A-Za-z]:)/.test(file);
  try {
    const full = path.resolve(dir);
    if (network(full)) throw new Error('network path');
    const real = realpathSync.native(full);
    if (network(real) || !statSync(real).isDirectory()) throw new Error('not a local folder');
    return real;
  } catch {
    throw new InputError('--repo is not a folder on this machine.');
  }
}

function git(repo, args, input = '') {
  // Variables such as GIT_DIR would point Git at another repository than the one named.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  Object.assign(env, {
    GIT_NO_LAZY_FETCH: '1', // a partial clone would download a missing commit
    GIT_ALLOW_PROTOCOL: 'none', // the same, for a Git that does not know the line above
    GIT_NO_REPLACE_OBJECTS: '1', // "git replace" can put another object behind an ID
    GIT_CEILING_DIRECTORIES: path.dirname(repo), // this folder, not a repository around it
    GIT_OPTIONAL_LOCKS: '0'
  });
  return new Promise((resolve, reject) => {
    // Windows may look for a program in the current folder first, and that could
    // be the peer's checkout. Start from the folder of the running Node.js.
    const options = { cwd: path.dirname(process.execPath), env, windowsHide: true, timeout: 30_000, maxBuffer: 64 * 1024 };
    const child = execFile('git', ['-C', repo, ...args], options, (error, stdout) => {
      if (error?.code === 'ENOENT') reject(new InputError('Git was not found on PATH.'));
      else if (error && typeof error.code !== 'number') reject(new InputError('Git did not finish.'));
      else resolve({ code: error?.code ?? 0, stdout: stdout.trim() });
    });
    child.stdin.on('error', () => {}); // Git ended without reading: its exit code says so.
    child.stdin.end(input);
  });
}

async function checkRepository(repo, commit, requireHead) {
  if ((await git(repo, ['rev-parse', '--git-dir'])).code !== 0) {
    throw new InputError('Git cannot read a repository in --repo. Name its top folder, and try "git status" there to see why.');
  }
  const { code, stdout } = await git(repo, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], `${commit}\n`);
  if (code !== 0) throw new InputError('Git could not look up the commit.');
  // Git also takes short IDs and branch names, so what it found must be the reported ID itself.
  const checks = [stdout === `${commit} commit` ? { check: 'commit', status: 'pass', reason: 'in-repository' }
    : stdout.startsWith(`${commit} `) && !stdout.endsWith(' missing') ? { check: 'commit', status: 'fail', reason: 'not-a-commit' }
      : { check: 'commit', status: 'pending', reason: 'not-in-repository' }];
  if (requireHead) {
    const head = await git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    const same = head.code === 0 && head.stdout === commit;
    checks.push({ check: 'head', status: same ? 'pass' : 'fail', reason: same ? 'head-is-commit' : 'head-is-not-commit' });
  }
  return checks;
}

/** A record about another run says nothing about this report. One about the same run can contradict it. */
function checkRecord(report, record) {
  const result = (status, reason) => ({ check: 'tests', status, reason });
  if (record.run !== report.run) return result('pending', 'record-of-another-run');
  if (record.commit !== report.commit) return result('fail', 'run-tested-another-commit');
  if (record.tests !== report.tests) return result('fail', 'result-differs');
  if (!record.clean) return result('pending', 'tested-files-not-clean');
  return result('pass', 'result-matches');
}

const TEXT = {
  'in-repository': 'the commit exists in this repository',
  'not-a-commit': 'the ID belongs to something else than a commit',
  'not-in-repository': 'the commit is not in this repository; fetch it yourself, then check again',
  'head-is-commit': 'HEAD is this commit',
  'head-is-not-commit': 'HEAD is not this commit',
  'record-of-another-run': 'the record is about another run',
  'run-tested-another-commit': 'the record says that this run tested another commit',
  'result-differs': 'the record has the opposite result',
  'tested-files-not-clean': 'the record says that the tested files were not exactly this commit',
  'result-matches': 'the record has the same result for this run and commit'
};
const VERDICT = {
  confirmed: 'CONFIRMED: the tests passed',
  'confirmed-failure': 'CONFIRMED, AND THE TESTS FAILED',
  contradicted: 'CONTRADICTED',
  'not-established': 'NOT ESTABLISHED'
};

async function main() {
  let values;
  try {
    ({ values } = parseArgs({
      options: { repo: { type: 'string' }, report: { type: 'string' }, record: { type: 'string' }, 'require-head': { type: 'boolean' }, json: { type: 'boolean' } }
    }));
  } catch {
    values = {};
  }
  if (!values.repo || !values.report || !values.record) {
    console.error(USAGE);
    return EXIT.usage;
  }
  try {
    const repo = repositoryAt(values.repo);
    const report = readInput(values.report, 'report', REPORT);
    const record = readInput(values.record, 'test record', RECORD);
    const inside = path.relative(repo, realpathSync.native(values.record));
    if (inside !== '..' && !inside.startsWith(`..${path.sep}`) && !path.isAbsolute(inside)) {
      throw new InputError('The test record is inside the repository, where the peer\'s commit could have put it. Keep it somewhere else.');
    }
    const checks = [...await checkRepository(repo, report.commit, values['require-head']), checkRecord(report, record)];
    const has = status => checks.some(check => check.status === status);
    const verdict = has('fail') ? 'contradicted' : has('pending') ? 'not-established' : report.tests === 'passed' ? 'confirmed' : 'confirmed-failure';
    const status = { confirmed: 'pass', 'not-established': 'pending' }[verdict] ?? 'fail';
    const { source } = record;
    if (values.json) {
      console.log(JSON.stringify({ schema: 'crowstamp.handoff/1', status, verdict, reported: report, source, checks }, null, 2));
    } else {
      console.log(`${VERDICT[verdict]}\n  reported: run ${report.run} ${report.tests} on ${report.commit}\n  record from: ${source}`);
      for (const { check, status: mark, reason } of checks) console.log(`  ${mark.padEnd(7)} ${check.padEnd(6)} ${TEXT[reason]}`);
    }
    return EXIT[status];
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    console.error(`verify-handoff: ${error.message}`);
    return EXIT.error;
  }
}

process.exitCode = await main();
