// An answer that a person carries by hand. In 0.1.3 the answering side gave up
// after about 30 seconds, so a reply code pasted later than that never
// connected. The end-to-end pairing test waits that long for real; here a
// failed attempt is made by closing the connection under the link.
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { after, test } from 'node:test';
import { selfSigned } from '../../src/cert.js';
import { Link, stopRtc } from '../../src/link.js';

after(() => stopRtc());

const opened = link => new Promise((resolve, reject) => {
  link.once('open', resolve);
  link.once('close', reason => reject(new Error(`closed: ${reason}`)));
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const line = (sdp, name) => new RegExp(`^a=${name}:(.*?)\\s*$`, 'm').exec(sdp)?.[1];

test('the certificate is self-signed, valid now and different each time', () => {
  const made = [selfSigned(), selfSigned()].map(({ cert, key }) => {
    const x509 = new X509Certificate(cert);
    assert.ok(x509.verify(x509.publicKey));
    assert.ok(Date.parse(x509.validFrom) < Date.now() && Date.parse(x509.validTo) > Date.now());
    assert.match(key, /BEGIN PRIVATE KEY/);
    return x509;
  });
  assert.notEqual(made[0].fingerprint256, made[1].fingerprint256);
  assert.notEqual(made[0].serialNumber, made[1].serialNumber);
});

test('a patient answer lets the offering side start; any other answer is as before', async () => {
  for (const [patient, setup] of [[true, 'passive'], [false, 'active']]) {
    const a = new Link({ gen: 1 });
    const b = new Link({ gen: 1, patient });
    try {
      const both = Promise.all([opened(a), opened(b)]);
      const answer = await b.createAnswer(await a.createOffer());
      assert.equal(line(answer.sdp, 'setup'), setup);
      a.acceptAnswer(answer);
      await both;
    } finally {
      a.close();
      b.close();
    }
  }
});

test('when an attempt fails, the answer already handed out still connects', async () => {
  const a = new Link({ gen: 1 });
  const b = new Link({ gen: 1, patient: true });
  try {
    const both = Promise.all([opened(a), opened(b)]);
    const answer = await b.createAnswer(await a.createOffer());
    for (let i = 0; i < 2; i += 1) {
      const before = b.pc;
      before.close();
      await sleep(700);
      assert.ok(b.pc && b.pc !== before, 'a new attempt is under way');
      assert.equal(b.state, 'connecting');
    }
    const again = b.pc.localDescription();
    for (const name of ['fingerprint', 'ice-ufrag', 'ice-pwd']) assert.equal(line(again.sdp, name), line(answer.sdp, name), name);
    a.acceptAnswer(answer);
    await both;
    const frame = new Promise(resolve => a.once('frame', resolve));
    assert.ok(b.send({ t: 'receipt', id: 'seoul#1' }));
    assert.deepEqual(await frame, { t: 'receipt', id: 'seoul#1' });
  } finally {
    a.close();
    b.close();
  }
});

test('once the other side got through, the answer is used up: a connection that ends then is not started over', async () => {
  const a = new Link({ gen: 1 });
  const b = new Link({ gen: 1, patient: true });
  try {
    a.acceptAnswer(await b.createAnswer(await a.createOffer()));
    const end = new Promise(resolve => b.once('close', resolve));
    while (!b.reached) await sleep(5);
    a.close();
    await end;
    await sleep(500);
    assert.equal(b.state, 'closed');
  } finally {
    a.close();
    b.close();
  }
});

test('a patient answer ends at its time limit or when it is closed, and does not start over after that', async () => {
  const a = new Link({ gen: 1 });
  const timed = new Link({ gen: 1, patient: true, connectTimeoutMs: 600 });
  const closed = new Link({ gen: 1, patient: true });
  try {
    const offer = await a.createOffer();
    const reason = new Promise(resolve => timed.once('close', resolve));
    await timed.createAnswer(offer);
    assert.equal(await reason, 'connect-timeout');
    await closed.createAnswer(offer);
    closed.pc.close();
    await sleep(50);
    closed.close('node-stopped');
    await sleep(500);
    assert.deepEqual([closed.state, closed.closeReason, closed.pc], ['closed', 'node-stopped', null]);
  } finally {
    a.close();
    timed.close();
    closed.close();
  }
});
