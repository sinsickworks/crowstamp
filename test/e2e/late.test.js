// People take time to carry a code. The WebRTC library gives an answering side
// about 30 seconds, and in 0.1.3 a code pasted later than that never
// connected. These wait longer than that for real, side by side.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { settle, testCluster } from '../helpers/e2e.js';

const LATE_MS = 40_000;
const clusters = [];
after(() => Promise.all(clusters.map(cluster => cluster.close())));

const pasteLate = code => new Promise(resolve => setTimeout(() => resolve({ input: code }), LATE_MS));
const code = result => {
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout).code;
};

async function two(name) {
  const cluster = testCluster(name);
  clusters.push(cluster);
  return { cluster, seoul: await cluster.node('seoul'), busan: await cluster.node('busan') };
}

test('codes pasted 40 seconds later still connect', { concurrency: true }, async t => {
  await Promise.all([
    t.test('the reply code of a pairing', async () => {
      const { seoul, busan } = await two('late-pairing');
      const reply = code(await busan.cli(['accept', '--json'], { input: code(await seoul.cli(['invite', '--json'])) }));
      const done = await seoul.cli(['accept', '--json'], await pasteLate(reply));
      assert.equal(done.code, 0, done.stderr);
      assert.equal(JSON.parse(done.stdout).link?.state, 'open');
      await busan.linkTo('seoul');
    }),
    t.test('the answer code of a reconnection', async () => {
      const { cluster, seoul, busan } = await two('late-connect');
      const before = (await cluster.pair(seoul, busan)).link.gen;
      await seoul.restart();
      await settle(async () => (await busan.peer('seoul')).link.state === 'down', 'busan to see the link go');
      const answer = code(await busan.cli(['accept', '--json'], { input: code(await seoul.cli(['connect', 'busan', '--json'])) }));
      const done = await seoul.cli(['accept', '--json'], await pasteLate(answer));
      assert.equal(done.code, 0, done.stderr);
      const { link } = JSON.parse(done.stdout);
      assert.equal(link?.state, 'open');
      assert.ok(link.gen > before);
    })
  ]);
});
