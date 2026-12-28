// Real WebRTC and a loopback relay. Intercept only the test sender's data
// writes so that a receipt, a reordered pair and a lost change are deterministic.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { waitFor } from '../../src/cluster.js';
import { connectControl } from '../../src/ipc.js';
import { CrowstampNode } from '../../src/node.js';
import { createRelay } from '../../src/relay.js';
import { Store } from '../../src/store.js';
import { openingNote } from '../../src/format.js';

test('order faults: hold a burst, recover on a new link, then bound retries and allow manual repair', { timeout: 90_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'crowstamp-order-'));
  const relay = createRelay();
  const nodes = [];
  let agent;
  t.after(async () => {
    agent?.close();
    for (const node of nodes) await node.stop();
    relay.closeAllConnections();
    await new Promise(resolve => relay.close(resolve));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
  async function start(label) {
    const store = new Store(join(dir, label));
    store.init({ label, relay: 'http://127.0.0.1:' + relay.address().port });
    const node = await new CrowstampNode(store.home).start();
    nodes.push(node);
    return node;
  }
  const a = await start('sender');
  const b = await start('receiver');
  const sender = () => a.links.get(b.self.id);
  const receiver = () => b.links.get(a.self.id);
  const ready = async old => waitFor(() => sender()?.order && receiver()?.order && receiver() !== old
    && sender().peerHello && receiver().peerHello, { what: 'two new ordered links' });
  const arrivals = () => b.evidence.filter(e => e.kind === 'arrived').map(e => e.change);
  const send = () => agent.call('send', { to: 'receiver', kind: 'task', text: 'synthetic' });
  await a.accept((await b.accept((await a.invite()).code)).code);
  await ready();
  agent = await connectControl(a.home, 'agent');
  const outbound = sender().order;
  const write = outbound.write;
  let held;
  outbound.write = packet => {
    if (!held && packet[1]?.t === 'change') {
      held = packet;
      return true;
    }
    return write(packet);
  };
  const one = await send();
  const two = await send();
  await waitFor(() => receiver().order.held.size === 1, { what: 'second frame buffered' });
  assert.deepEqual(arrivals(), []);
  write(held);
  write(held);
  await waitFor(() => arrivals().length === 2, { what: 'ordered flush' });
  assert.deepEqual(arrivals(), [one.id, two.id]);
  await waitFor(() => a.evidence.filter(e => e.kind === 'receipt' && e.stage === 'arrived').length === 2,
    { what: 'first two receipts' });

  const original = receiver();
  original.order.gapMs = 150;
  held = null;
  const three = await send();
  const four = await send();
  await ready(original);
  await waitFor(() => arrivals().length >= 4, { what: 'replay after the hole' });
  assert.deepEqual(arrivals(), [one.id, two.id, three.id, four.id]);
  assert.equal(original.closeReason, 'order-gap');
  const event = b.evidence.find(e => e.kind === 'link-closed' && e.reason === 'order-gap');
  assert.equal(event.expected, held[0]);
  assert.equal(original.order.held.size, 0);

  // One automatic attempt already took place. Even if the other node
  // offers a fresh connection each time, it must not bypass the limit.
  for (let i = 1; i <= 3; i++) {
    const previous = receiver();
    sender().channel.sendMessage(JSON.stringify([previous.order.next + 1000, { t: 'test' }]));
    await waitFor(() => previous.closeReason === 'order-overflow', { what: 'overflow' });
    if (i < 3) await ready(previous);
  }
  await waitFor(() => b.peerList()[0].link.paused, { what: 'recovery paused' });
  assert.deepEqual(b.evidence.filter(e => e.kind === 'order-retry').map(e => e.remaining), [2, 1, 0]);
  assert.match(openingNote('sender', b.peerList()[0].link), /crowstamp connect sender/);
  const [paused] = (await b.diagnose()).peers;
  assert.equal(paused.state, 'paused');
  assert.equal(paused.lastFailure.reason, 'order-overflow');
  assert.equal(paused.nextRetryAt, null);
  const pending = await b.connect('sender');
  await b.accept((await a.accept(pending.code)).code);
  await ready();
  assert.equal(b.orderRetries.has(a.self.id), false);
  assert.equal((await b.diagnose()).peers[0].state, 'open');
  assert.equal(b.peerList()[0].link.state, 'open');
  assert.equal(b.evidence.some(e => e.kind === 'internal-error'), false);

  await t.test('a lost relay response after delivery leaves the new link open', async () => {
    const gate = Promise.withResolvers();
    const pending = [];
    for (const node of nodes) {
      const post = node.relay.post.bind(node.relay);
      node.relay.post = async (...args) => {
        await post(...args);
        pending.push(node);
        await gate.promise;
        throw new Error('synthetic lost HTTP response');
      };
    }
    const prior = receiver();
    const latestRetry = () => b.evidence.findLast(e => e.kind === 'reconnect-scheduled');
    try {
      prior.close('channel-error');
      assert.equal(latestRetry().delayMs, 1000, 'manual repair reset the wait');
      await ready(prior);
      await waitFor(() => pending.includes(a) && pending.includes(b), { what: 'the relay to accept both posts' });
    } finally {
      gate.resolve();
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sender()?.state, 'open');
    assert.equal(receiver()?.state, 'open');
    const five = await send();
    await waitFor(() => arrivals().includes(five.id), { what: 'message on the repaired link' });
    assert.equal((await b.diagnose()).peers[0].nextRetryAt, null);

    receiver().openedAt -= 60_000;
    receiver().close('channel-error');
    assert.equal(latestRetry().delayMs, 1000, 'a stable link reset the wait');
    b.forget('sender');
    assert.equal(b.recovery.waiting(a.self.id), null);
    assert.deepEqual((await b.diagnose()).peers, []);
  });
});
