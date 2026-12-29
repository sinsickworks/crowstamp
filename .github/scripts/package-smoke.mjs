// Checks the package as an installer gets it, not the clone: packs it,
// installs the tarball into an empty project, then runs the installed command
// and library there, including a node that starts and stops. Dependencies come
// from the npm registry or cache. Nothing is published.
//
//   node .github/scripts/package-smoke.mjs

import assert from 'node:assert/strict';
import { execFileSync, execSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const work = mkdtempSync(path.join(os.tmpdir(), 'crowstamp-pack-'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let node = null;

try {
  const [packed] = JSON.parse(execSync(`npm pack --json --pack-destination "${work}"`, { cwd: root, encoding: 'utf8' }));
  const files = packed.files.map(file => file.path);
  for (const file of ['setup', 'setup-node', 'setup-clients', 'setup-prompt', 'pair-link', 'tasks', 'after-reports', 'handoff-demo']) {
    assert.ok(files.includes(`src/${file}.js`), `Missing ${file}.js`);
  }
  for (const needed of ['package.json', 'bin/crowstamp.js', 'bin/raven.js', 'src/index.js', 'src/demo.js', 'src/cluster.js', 'src/order.js', 'src/doctor.js', 'src/recovery.js', 'src/result.js', 'examples/result-restart.js', 'examples/observe-sqlite.js', 'README.md', 'CHANGELOG.md', 'LICENSE']) {
    assert.ok(files.includes(needed), `${needed} is missing from the package`);
  }
  for (const file of files) {
    assert.ok(!/^(test|scripts|evidence|node_modules|\.github)\//.test(file), `${file} should not be in the package`);
  }
  console.log(`packed ${packed.name}@${packed.version}: ${files.length} files`);

  const project = path.join(work, 'project');
  mkdirSync(project);
  writeFileSync(path.join(project, 'package.json'), '{ "name": "crowstamp-pack-check", "private": true, "type": "module" }\n');
  execSync(`npm install --no-audit --no-fund "${path.join(work, packed.filename)}"`, { cwd: project, stdio: 'inherit' });

  // The command, through the shim npm installs for it.
  assert.equal(execSync('npx --no-install crowstamp --version', { cwd: project, encoding: 'utf8' }).trim(), pkg.version);
  console.log(`crowstamp --version: ${pkg.version}`);

  const demo = JSON.parse(execSync('npx --no-install crowstamp demo --json', {
    cwd: project, encoding: 'utf8', timeout: 120_000
  }));
  assert.equal(demo.ok, true);
  assert.equal(demo.status, 'pass');
  assert.equal(demo.frameOrder, true);
  assert.equal(demo.deliveries[1].before.verdict, 'unread-at-checkpoint');
  assert.equal(demo.deliveries[2].after.counts.duplicatesSkipped, 1);
  assert.equal(demo.changesGivenAfterResend, 1);
  console.log('installed demo: missed inbox recovered and resend deduplicated');

  // The restart example, from the installed package: real nodes, a killed worker and SQLite.
  if (await import('node:sqlite').then(() => true, () => false)) {
    assert.ok(files.includes('examples/verify-handoff.js'));
    const handoff = JSON.parse(execSync('npx --no-install crowstamp demo --handoff --json', {
      cwd: project, encoding: 'utf8', timeout: 120_000
    }));
    assert.equal(handoff.before.verdict, 'not-established');
    assert.equal(handoff.after.verdict, 'committed-once');
    assert.equal(handoff.counter, 1);
    assert.equal(handoff.thread.attempts.length, 2);
    console.log('installed task demo: two attempts, one counter increment');
    const example = path.join('node_modules', ...pkg.name.split('/'), 'examples', 'result-restart.js');
    const { ok, results } = JSON.parse(execFileSync(process.execPath, [example, '--json'], { cwd: project, encoding: 'utf8', timeout: 120_000 }));
    assert.equal(ok, true);
    assert.deepEqual(results.map(one => one.report.verdict), ['not-committed', 'committed-once', 'committed-more-than-once', 'committed-once',
      'committed-more-than-once', 'committed-once', 'not-established']);
    console.log(`installed result example: ${results.length} cases as expected`);
  } else console.log('installed result example: skipped, this Node.js has no node:sqlite');

  // The library, by its package name.
  const wanted = ['connectControl', 'CrowstampNode', 'RavenNode', 'createCrowstampServer', 'createRavenServer', 'serveCrowstamp', 'serveRaven', 'createRelay', 'judge', 'whyNotApplied', 'parseObservation', 'judgeResult', 'checkTask', 'checkAfterReports', 'formatResult', 'EXIT'];
  const probe = `const m = await import(${JSON.stringify(pkg.name)}); console.log(${JSON.stringify(wanted)}.filter(name => !(name in m)).join(','));`;
  const missing = execFileSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: project, encoding: 'utf8' }).trim();
  assert.equal(missing, '', `missing exports: ${missing}`);
  console.log(`import '${pkg.name}': ${wanted.length} exports found`);

  // A node from the installed package: this loads the WebRTC binary too.
  const bin = path.join(project, 'node_modules', ...pkg.name.split('/'), 'bin', 'crowstamp.js');
  const home = path.join(work, 'home');
  const crowstamp = (...args) => execFileSync(process.execPath, [bin, ...args, '--home', home], { encoding: 'utf8' });
  crowstamp('init', '--label', 'packcheck', '--no-stun');
  node = spawn(process.execPath, [bin, 'up', '--home', home], { stdio: 'ignore' });
  const exited = new Promise(resolve => node.once('exit', resolve));
  let status = null;
  for (let attempt = 0; attempt < 80 && !status; attempt += 1) {
    await sleep(250);
    try {
      status = JSON.parse(crowstamp('status', '--json'));
    } catch {
      assert.equal(node.exitCode, null, 'the node ended before it answered');
    }
  }
  assert.equal(status?.node, 'packcheck', 'the node did not answer "crowstamp status" within 20 seconds');
  const setup = JSON.parse(crowstamp('setup', '--json', '--no-input'));
  assert.equal(setup.node.state, 'running');
  assert.equal(setup.node.created, false);
  assert.deepEqual(setup.clients, []);
  const check = JSON.parse(crowstamp('doctor', '--json'));
  assert.equal(check.status, 'pass');
  assert.equal(check.nodeVersion, pkg.version);
  assert.equal(check.cliVersion, pkg.version);
  assert.equal(check.node, 'packcheck');
  assert.equal(check.relay, 'off');
  assert.deepEqual(check.peers, []);
  crowstamp('stop');
  assert.equal(await exited, 0);
  node = null;
  console.log('crowstamp up, status, doctor and stop: ok');
} finally {
  node?.kill();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
