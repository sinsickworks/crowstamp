// Real nodes on loopback. Vary only the advertised task capability, so a
// checkout needs no older package, npm registry or external test service.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { waitFor } from '../../src/cluster.js';
import { formatReport } from '../../src/format.js';
import { connectControl } from '../../src/ipc.js';
import { CrowstampNode } from '../../src/node.js';
import { Store } from '../../src/store.js';

const request = { to: 'busan', kind: 'task', text: 'synthetic' };

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'crowstamp-task-compat-'));
  const nodes = new Set();
  const controls = [];
  t.after(async () => {
    for (const client of controls) client.close();
    for (const node of nodes) await node.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const start = async label => {
    const store = new Store(join(dir, label));
    if (!store.exists()) store.init({ label });
    const node = await new CrowstampNode(store.home, { faults: new Set() }).start();
    nodes.add(node);
    return node;
  };
  const control = async node => {
    const client = await connectControl(node.home, 'agent');
    controls.push(client);
    return client;
  };
  const pair = async (a, b, tasks) => {
    const invitation = await b.invite();
    const [{ link }] = b.invites.values();
    const hello = link.makeHello;
    link.makeHello = () => ({ ...hello(), tasks });
    await b.accept((await a.accept(invitation.code)).code);
    await waitFor(() => b.links.get(a.self.id) === link && a.links.get(b.self.id)?.peerHello, { what: 'pair' });
    assert.equal(a.links.get(b.self.id).tasks, tasks !== undefined);
    return link;
  };
  const stop = async node => { await node.stop(); nodes.delete(node); };
  return { start, stop, control, pair, a: await start('seoul'), b: await start('busan') };
}

test('a task sent to a legacy peer cannot be retried even after both nodes upgrade and restart', async t => {
  const f = await fixture(t);
  await f.pair(f.a, f.b, undefined);
  const client = await f.control(f.a);
  const task = await client.call('send', request);
  assert.match(task.warning, /plain messages/);
  await waitFor(() => f.a.receipts.has(task.id));
  await assert.rejects(client.call('retry', { id: task.id }), /older peer/);
  await f.stop(f.a);
  await f.stop(f.b);
  const a = await f.start('seoul');
  const b = await f.start('busan');
  await f.pair(a, b, 2);
  const sender = await f.control(a);
  const thread = await sender.call('thread', { id: task.id });
  assert.equal(thread.entries[0].legacyTask, true);
  await assert.rejects(sender.call('retry', { id: task.id }), /older peer/);
  const next = await sender.call('send', request);
  assert.equal(next.id, 'seoul#2');
  await waitFor(() => a.receipts.has(next.id));
  assert.equal((await sender.call('retry', { id: next.id })).id, 'seoul#3');
});

test('an offline request is retried automatically and a new attempt waits for a capable link', async t => {
  const { a, b, control, pair } = await fixture(t);
  const old = await pair(a, b, 1);
  const client = await control(a);
  old.close('test-offline');
  await waitFor(() => !a.links.size && !b.links.size);
  const { id } = await client.call('send', request);
  await assert.rejects(client.call('retry', { id }), /automatic resend/);
  assert.equal(a.changes.size, 1);
  const back = await pair(a, b, 1);
  await waitFor(() => a.receipts.has(id));
  back.close('test-offline');
  await waitFor(() => !a.links.size && !b.links.size);
  const retry = await client.call('retry', { id });
  assert.equal(retry.state, 'queued');
  await pair(a, b, undefined);
  const report = await client.call('delivery', { id: retry.id });
  assert.equal(report.deliveries[0].requiresUpgrade, true);
  assert.match(formatReport(report, { detail: true }), /held until busan upgrades/);
  assert.doesNotMatch(formatReport(report, { detail: true }), /not connected|no open link/);
  assert.equal(b.changes.has(retry.id), false);
  await pair(a, b, 1);
  await waitFor(() => a.receipts.has(retry.id));
  assert.equal(b.changes.get(retry.id).retryOf, id);
  const oldSession = await control(b);
  assert.throws(() => b.agentInbox(oldSession.info.session, {}, false), /Restart the MCP client/);
  assert.equal((await oldSession.call('inbox')).changes.length, 2);
});

test('a bad replay item and an unknown artifact do not discard later receipts or prevent restart', async t => {
  const { a, b, control, pair, stop, start } = await fixture(t);
  const link = await pair(a, b, 1);
  b.faults.add('drop-receipts');
  const client = await control(a);
  const { id } = await client.call('send', request);
  const second = await client.call('send', request);
  await waitFor(() => b.incoming.size === 2);
  const artifact = { run: 'future', unknown: 'PRIVATE' };
  const at = Date.now();
  link.send({ t: 'sync', receipts: [
    { id, stage: 'read', session: 1, ref: 100, at },
    { id, stage: 'applied', session: 1, ref: 101, at, artifact },
    { id: 'invalid', stage: 'unknown', ref: 102, at },
    { id: second.id, stage: 'read', session: 1, ref: 103, at },
    { id: second.id, stage: 'applied', session: 1, ref: 104, at }
  ] });
  await waitFor(() => a.receipts.get(second.id)?.has('applied'));
  const report = await client.call('delivery');
  assert.deepEqual(report.deliveries.map(d => d.verdict), ['applied', 'applied']);
  assert.doesNotMatch(JSON.stringify(a.evidence), /PRIVATE/);
  link.send({ t: 'change', id: 'busan#1', seq: 1, kind: 'task', task: id, retryOf: id, refs: [id], text: 'changed' });
  await waitFor(() => a.evidence.filter(e => e.kind === 'frame-rejected').length >= 2);
  assert.equal(a.changes.has('busan#1'), false);
  await stop(b);
  b.store.appendEvidence({ kind: 'applied', n: b.n + 1, session: 2, change: id, at, artifact });
  const again = await start('busan');
  assert.equal(again.incoming.get(id).status, 'applied');
  assert.doesNotMatch(JSON.stringify(again.incoming.get(id)), /PRIVATE/);
});
