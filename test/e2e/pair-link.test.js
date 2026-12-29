import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pairViaLink, parseLink, probe } from '../../src/pair-link.js';
import { randomId } from '../../src/identity.js';
import { scanForLeaks } from '../../src/privacy.js';
import { testCluster } from '../helpers/e2e.js';

// No network service. The nodes, their signed codes and the data channel are real.
// The switch sees an opaque packet in each direction and has no access to the URL fragment.
function service({ corrupt = false } = {}) {
  const roomId = randomId(18);
  const ownerToken = randomId(32);
  const trace = [];
  let owner, guest, armed;
  class Socket extends EventTarget {
    constructor(url) {
      super();
      assert.equal(url, `wss://bu-ble.com/ws?room=${roomId}`);
      this.readyState = 1;
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    tell(frame) {
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) })));
    }
    send(text) {
      trace.push(text);
      const { type, id, packet, ...rest } = JSON.parse(text);
      if (type === 'join') {
        assert.equal(rest.ownerToken, ownerToken);
        owner = this;
        return this.tell({ type: 'room-info', role: 'host', roomId });
      }
      if (this === owner && type === 'dev-invite') {
        armed = id;
        return this.tell({ type: 'dev-ready', id });
      }
      if (type === 'dev-offer' && armed && armed === id && !guest) {
        guest = this;
        owner.tell({ type, id, packet: corrupt ? 'bad' + packet : packet });
      } else if (this === owner && type === 'dev-answer' && guest && id === armed) {
        armed = null;
        guest.tell({ type, id, packet });
      } else this.tell({ type: 'dev-unavailable' });
    }
    close() {
      this.readyState = 3;
      if (this === owner && armed && guest) guest.tell({ type: 'dev-unavailable' });
      if (this === owner) armed = null;
    }
  }
  const request = async (url, options) => {
    assert.equal(url, 'https://bu-ble.com/api/mint');
    assert.equal(options.method, 'POST');
    return Response.json({ roomId, ownerToken });
  };
  return { Socket, request, trace };
}

async function exchange(a, b, settings = {}) {
  const server = service(settings);
  const link = Promise.withResolvers();
  const numbers = [];
  const admin = (home, method, params) => (home === a.home ? a : b).admin(method, params);
  const waitForLink = (home, peer, _, after) => (home === a.home ? a : b).linkTo(peer, { after });
  const run = (node, role) => pairViaLink({
    ...server, home: node.home, role, admin, waitForLink,
    ask: async message => message.startsWith('Paste') ? link.promise : settings.decline && role === 'link' ? 'no' : 'yes',
    write: line => {
      if (line.startsWith('crowstamp://')) link.resolve(line);
      if (line.startsWith('Safety number:')) numbers.push(line);
    }
  });
  const results = await Promise.allSettled([run(a, 'link'), run(b, 'join')]);
  return { server, run, results, numbers, url: await link.promise };
}

test('private invitation, one use, human comparison and a real arrival in both directions', { timeout: 45000 }, async t => {
  const cluster = testCluster('pair-link');
  t.after(() => cluster.close());
  const a = await cluster.node('alpha');
  const b = await cluster.node('beta');
  const { results, numbers, url, server, run } = await exchange(a, b);
  for (const result of results) {
    if (result.status !== 'fulfilled') throw result.reason;
    assert.equal(result.value.link.state, 'open');
    assert.deepEqual(scanForLeaks(result.value), []);
  }
  assert.equal(numbers.length, 2);
  assert.equal(numbers[0], numbers[1]);
  assert.ok(numbers[0].includes(results[0].value.safety));
  assert.ok(scanForLeaks(url).includes('url'));
  const { end, secret, sign } = parseLink(url);
  assert.throws(() => parseLink(url, end), /expired/);
  assert.throws(() => parseLink(url.replace('bu-ble/', 'other/')), /Expected/);
  for (const value of [secret, sign, 'raven1-', 'alpha', 'beta', 'candidate:']) {
    assert.ok(!server.trace.join(' ').includes(value));
  }
  await assert.rejects(run(b, 'join'), /unavailable/);
  const check = await a.cli(['probe', 'beta', '--json']);
  assert.equal(check.code, 0, check.stderr);
  assert.deepEqual(JSON.parse(check.stdout), { peer: 'beta', ok: true, id: 'alpha#1' });
  assert.equal((await b.admin('status')).inbox.unread, 1);
  assert.equal((await probe({ home: b.home, peer: 'alpha' })).ok, true);
  assert.equal((await a.admin('status')).inbox.unread, 1);
  await assert.rejects(probe({ home: a.home, peer: 'missing' }), /No open link/);
});

test('no peer is added when host declines or an opaque packet is damaged', { timeout: 45000 }, async t => {
  const cluster = testCluster('pair-reject');
  t.after(() => cluster.close());
  const a = await cluster.node('left');
  const b = await cluster.node('right');
  for (const settings of [{ decline: true }, { corrupt: true }]) {
    const { results } = await exchange(a, b, settings);
    assert.match(results[0].reason.message, settings.corrupt ? /authenticate/ : /cancelled/);
    assert.match(results[1].reason.message, /unavailable/);
    assert.equal((await a.admin('peers')).length, 0);
    assert.equal((await b.admin('peers')).length, 0);
  }
});
