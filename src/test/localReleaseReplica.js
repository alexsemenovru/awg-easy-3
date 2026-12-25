'use strict';
const { once } = require('node:events');
const { verifyMutable } = require('../lib/DhtDiscoveryRuntime');

async function localReplica() {
  const { default: DHT } = await import('bittorrent-dht');
  const seed = new DHT({ bootstrap: false, verify: verifyMutable });
  const listening = once(seed, 'listening');
  seed.listen(0, '127.0.0.1');
  await listening;
  return seed;
}

module.exports = { localReplica };
