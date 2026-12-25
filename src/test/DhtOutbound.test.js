'use strict';

// Local replicas only. No public bootstrap.
const assert = require('node:assert/strict');
const test = require('node:test');
const { createOutboundDht } = require('../lib/DhtOutbound');
const { once } = require('node:events');
const { identity } = require('../lib/CellRegistration');
const { CellDhtContactExchange } = require('../lib/CellDhtContactExchange');
const { verifyCellLocator } = require('../lib/CellDhtLocator');
const { verifyMutable } = require('../lib/DhtDiscoveryRuntime');

const loopback = '127.0.0.1';

async function outbound(t, DHT, ...seeds) {
  const ports = seeds.map(seed => seed.address().port);
  const client = createOutboundDht(DHT, { verify: verifyMutable, timeout: 500,
    allow: (host, dest) => host === loopback && ports.includes(dest) });
  t.after(() => new Promise(resolve => client.destroy(resolve)));
  for (const port of ports) {
    const joined = once(client, 'node');
    client.addNode({ host: loopback, port });
    await joined;
  }
  assert.equal(client.address().port, 0);
  return client;
}

test('connected DHT clients publish and refresh a signed Main locator through one local BEP 44 replica',
  { timeout: 15000 }, async t => {
    const { default: DHT } = await import('bittorrent-dht');
    const seed = new DHT({ bootstrap: false, verify: verifyMutable });
    t.after(() => new Promise(resolve => seed.destroy(resolve)));
    const messages = [];
    seed._rpc.on('query', query => messages.push([String(query.q), query.ro]));
    const listening = once(seed, 'listening');
    seed.listen(0, loopback);
    await listening;
    const signer = identity();
    let seq = 0;
    const cursor = { reserve: async () => ++seq, accept: item => verifyCellLocator(item,
      { cellKey: signer.publicKey, kind: 'main', minimumSeq: seq }) };
    const contact = async () => new CellDhtContactExchange({ dht: await outbound(t, DHT, seed),
      kind: 'main', cellKey: signer.publicKey, cursor, timeoutMs: 4000 });
    const main = await contact();
    const cell = await contact();
    for (const host of ['192.0.2.1', '192.0.2.2']) {
      const result = await main.publish({ privateKey: signer.privateKey, host, port: 443 });
      assert.equal(result.accepted, 1);
      const hint = await cell.lookup();
      assert.equal(hint.host, host);
      assert.equal(hint.seq, seq);
      assert.equal(hint.port, 443);
    }
    assert.ok(messages.some(([type]) => type === 'put'));
    assert.ok(messages.some(([type]) => type === 'get'));
    assert.ok(messages.every(([, ro]) => ro === 1));
  });

test('a second replica retains the locator after loss of the first, clients ignore incoming ping',
  { timeout: 15000 }, async t => {
    const { default: DHT } = await import('bittorrent-dht');
    const replicas = [];
    for (let i = 0; i < 2; i++) {
      const seed = new DHT({ bootstrap: false, verify: verifyMutable, timeout: 500 });
      t.after(() => seed.destroyed ? undefined : new Promise(resolve => seed.destroy(resolve)));
      const listening = once(seed, 'listening');
      seed.listen(0, loopback);
      await listening;
      replicas.push(seed);
    }
    const signer = identity();
    const cursor = { reserve: async () => 1, accept: item => verifyCellLocator(item,
      { cellKey: signer.publicKey, kind: 'main' }) };
    const contact = async (...nodes) => new CellDhtContactExchange({
      dht: await outbound(t, DHT, ...nodes), kind: 'main', cellKey: signer.publicKey, cursor });
    const request = once(replicas[1]._rpc, 'query');
    const main = await contact(...replicas);
    const [, source] = await request;
    const put = await main.publish({ privateKey: signer.privateKey, host: '192.0.2.9', port: 55000 });
    assert.equal(put.accepted, 2);
    await new Promise(resolve => replicas[0].destroy(resolve));
    const cell = await contact(replicas[1]);
    assert.equal((await cell.lookup()).port, 55000);
    const error = await new Promise(resolve => replicas[1]._rpc.socket.query(
      { host: loopback, port: source.port }, { q: 'ping', a: { id: replicas[1].nodeId } }, resolve));
    assert.equal(error?.code, 'ETIMEDOUT');
  });
