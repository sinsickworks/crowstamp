import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FrameOrder, GAP_MS, MAX_AHEAD, MAX_HELD_BYTES, STALL_MS } from '../../src/order.js';
import { MAX_BODY, MAX_FRAME } from '../../src/protocol.js';

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const delivered = [];
  const failures = [];
  const order = new FrameOrder({
    write: packet => Boolean(writes.push(packet)),
    deliver: frame => delivered.push(frame.i),
    fail: reason => failures.push(reason)
  });
  t.after(() => order.close());
  const put = (i, size = 20) => order.receive([i, { t: 'test', i }], size);
  return { order, put, writes, delivered, failures, tick: ms => t.mock.timers.tick(ms) };
}

test('a reversed full window drains in order once, including duplicates, and coalesces ACKs', t => {
  const { order, put, delivered, writes, failures, tick } = setup(t);
  for (let i = MAX_AHEAD + 1; i >= 2; i--) put(i);
  put(2);
  tick(GAP_MS - 1);
  assert.equal(order.held.size, MAX_AHEAD);
  assert.deepEqual(delivered, []);
  assert.deepEqual(writes, []);
  put(1);
  put(1);
  assert.equal(order.bytes, 0);
  assert.equal(order.held.size, 0);
  assert.deepEqual(delivered, Array.from({ length: MAX_AHEAD + 1 }, (_, i) => i + 1));
  tick(STALL_MS);
  assert.deepEqual(writes, [[0, MAX_AHEAD + 1]]);
  assert.deepEqual(failures, []);
});

test('a persistent hole closes once, frees held data and prevents delivery after close', t => {
  const { order, put, failures, delivered, tick } = setup(t);
  put(1);
  put(4);
  tick(GAP_MS - 1);
  put(3);
  put(4);
  tick(1);
  put(2);
  tick(STALL_MS);
  assert.deepEqual(delivered, [1]);
  assert.deepEqual(failures, ['order-gap']);
  assert.equal(order.held.size, 0);
  assert.equal(order.bytes, 0);
  assert.equal(order.send({ t: 'test' }), false);
});

test('the byte budget is independent of the frame count, and duplicates cost nothing', t => {
  const { order, put, failures, delivered } = setup(t);
  for (let i = 0; i < MAX_HELD_BYTES / MAX_FRAME; i++) put(2 + i, MAX_FRAME);
  put(2, MAX_FRAME);
  assert.equal(order.bytes, MAX_HELD_BYTES);
  put(MAX_AHEAD, 20);
  assert.deepEqual(failures, ['order-overflow']);
  assert.equal(order.bytes, 0);
  assert.deepEqual(delivered, []);
});

test('too far ahead, a huge index cannot create a sparse buffer', t => {
  const { put, failures } = setup(t);
  put(MAX_AHEAD + 2);
  assert.deepEqual(failures, ['order-overflow']);
});

test('missing final frame is detected without later traffic, stale ACKs cannot postpone it', t => {
  const { order, failures, tick, writes } = setup(t);
  const body = { t: 'change', seq: 37 };
  order.send(body);
  order.send(body);
  assert.deepEqual(writes, [[1,body],[2,body]]);
  tick(STALL_MS - 1);
  order.receive([0, 1]);
  tick(STALL_MS - 1);
  assert.deepEqual(failures, []);
  order.receive([0, 1]);
  tick(1);
  assert.deepEqual(failures, ['order-stalled']);
});

test('ACKs never need ACKs, older ACKs are harmless, future ACKs fail', t => {
  const { order, failures, tick, writes } = setup(t);
  order.send({ t: 'one' });
  order.send({ t: 'two' });
  order.receive([0, 2]);
  order.receive([0, 1]);
  tick(STALL_MS * 2);
  assert.equal(writes.length, 2);
  assert.deepEqual(failures, []);
  order.receive([0, 3]);
  assert.deepEqual(failures, ['order-invalid-ack']);
});

test('order state belongs to one link and its timers die with it', t => {
  const { order, put, tick, writes, failures } = setup(t);
  put(1);
  put(3);
  order.send({ t: 'test' });
  order.close();
  tick(2 * STALL_MS);
  assert.deepEqual(failures, []);
  assert.equal(writes.length, 1);
  assert.equal(order.bytes, 0);
});

test('invalid envelopes never pass as data, and the largest index fits the frame budget', () => {
  const f = { t: 'a' };
  for (const packet of [f, [1], [1, f, f], [-1, f], ['1', f], [1.5, f], [Number.MAX_SAFE_INTEGER + 1, f],
    [1, null], [1, []], [1, { t: 'hello' }], [0, 0], [0, -1], [0, f]]) {
    const reasons = [];
    const order = new FrameOrder({ write: assert.fail, deliver: assert.fail, fail: code => reasons.push(code) });
    order.receive(packet, 50);
    assert.equal(reasons.length, 1, JSON.stringify(packet));
  }
  assert.equal(JSON.stringify([Number.MAX_SAFE_INTEGER, 'x'.repeat(MAX_BODY - 2)]).length, MAX_FRAME);
});
