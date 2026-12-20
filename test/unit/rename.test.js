import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  CrowstampNode, RavenNode, createCrowstampServer, createRavenServer,
  defaultHome, serveCrowstamp, serveRaven
} from '@sinsickworks/crowstamp';

test('old imports still refer to the same node and MCP server', () => {
  assert.equal(RavenNode, CrowstampNode);
  assert.equal(createRavenServer, createCrowstampServer);
  assert.equal(serveRaven, serveCrowstamp);
});

test('a rename alone never changes the home that holds keys and history', t => {
  for (const key of ['RAVEN_HOME', 'CROWSTAMP_HOME']) {
    const old = process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
    delete process.env[key];
  }
  assert.equal(defaultHome(), path.join(os.homedir(), '.raven'));
  process.env.RAVEN_HOME = 'original';
  assert.equal(defaultHome(), path.resolve('original'));
  process.env.CROWSTAMP_HOME = 'explicit';
  assert.equal(defaultHome(), path.resolve('explicit'));
});

test('existing clone-based MCP paths and the new CLI reach the same entry point', () => {
  const help = file => execFileSync(process.execPath,
    [path.resolve(import.meta.dirname, '../../bin', file), '--help'], { encoding: 'utf8' });
  const current = help('crowstamp.js');
  assert.match(current, /^crowstamp /);
  assert.equal(help('raven.js'), current);
});
