'use strict';

const path = require('node:path');
const net = require('node:net');
const { Worker, workerData, parentPort } = require('node:worker_threads');
const { createOutboundDht } = require('./DhtOutbound');
const { DhtContactCache } = require('./DhtContactCache');
const { targetForRelease, releaseItem, decodeItem, releaseSalt, validateNotice } = require('./MainRelease');
const { BOOTSTRAP, verifyMutable } = require('./DhtDiscoveryRuntime');

const special = new net.BlockList();
for (const range of ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8',
  '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24',
  '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24',
  '203.0.113.0/24', '224.0.0.0/3']) {
  const [base, bits] = range.split('/');
  special.addSubnet(base, Number(bits));
}
function publicAddress(host) {
  return net.isIPv4(host) && !special.check(host);
}

// Test networks are explicit and isolated. Bad configuration must never
// fall through to Internet bootstrap or expose a private address.
function directoryPolicy(mode) {
  if (mode === 'public') return { seeds: BOOTSTRAP, address: publicAddress,
    allow: (host, port) => publicAddress(host) && port >= 1024 };
  const lab = host => net.isIPv4(host) && /^(192\.0\.2|198\.51\.100|203\.0\.113)\./.test(host)
    && !/\.(0|255)$/.test(host);
  if (typeof mode !== 'string' || !mode.startsWith('lab:')) throw new Error('DHT disabled');
  const seeds = mode.slice(4).split(',').map(value => {
    const [host, raw, extra] = value.split(':');
    if (extra !== undefined || !(lab(host) || host === '127.0.0.1')
      || !/^\d{4,5}$/.test(raw) || +raw > 65535 || +raw < 1024) throw new Error('Invalid lab replica');
    return { host, port: +raw };
  });
  if (seeds.length > 4) throw new Error('Too many lab replicas');
  return { seeds, address: lab, allow: (host, port) => seeds.some(s => s.host === host && s.port === port) };
}

// Only send the signed public value to the worker. No signing key, Cell
// identity, arbitrary target or externally supplied bootstrap address.
async function exchange({ mode, directory, trust, notice }) {
  const policy = directoryPolicy(mode);
  const target = targetForRelease(trust);
  if (notice && !policy.address(validateNotice(notice, trust, Date.now()).release.host)) {
    throw new Error('Unpublishable address');
  }
  const { default: DHT } = await import('bittorrent-dht');
  const cache = new DhtContactCache(path.join(directory, 'nodes'));
  const contacts = (await cache.read()).filter(x => mode === 'public' && policy.allow(x.host, x.port));
  const client = createOutboundDht(DHT, { allow: policy.allow, verify: verifyMutable,
    timeout: mode === 'public' ? 2000 : 500, bootstrap: [...policy.seeds, ...contacts.slice(0, 8)] });
  client.on('error', () => {});
  client.on('warning', () => {});
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('DHT bootstrap timed out')), 12000);
      client.once('ready', () => { clearTimeout(timer); resolve(); });
    });
    if (!client.nodes.count()) throw new Error('No directory contacts');
    if (notice) {
      return await new Promise((resolve, reject) => {
        client.put(releaseItem(notice), (err, stored, accepted) => {
          if (err || !Buffer.isBuffer(stored) || !target.equals(stored) || !Number.isSafeInteger(accepted) || accepted < 1) {
            reject(new Error('Unconfirmed Main release'));
          } else resolve({ accepted });
        });
      });
    }
    const expected = Buffer.from(trust.authorityKey ?? trust.controllerKey, 'base64url');
    const verify = (sig, message, k) => Buffer.isBuffer(k) && expected.equals(k) && verifyMutable(sig, message, k);
    const item = await new Promise((resolve, reject) => {
      client.get(target, { salt: releaseSalt(), cache: false, verify },
        (err, value) => err ? reject(err) : resolve(value));
    });
    const result = decodeItem(item, trust);
    if (!policy.address(result.release.host)) throw new Error('Invalid published address');
    return result;
  } finally {
    try {
      await cache.write(client.toJSON().nodes.filter(x => policy.allow(x.host, x.port)));
    } finally { await new Promise(resolve => client.destroy(resolve)); }
  }
}

if (parentPort && workerData?.job === 'main-release') {
  exchange(workerData.options).then(value => parentPort.postMessage({ value }),
    () => parentPort.postMessage({ error: true }));
}

function directoryRequest(options, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(__filename, { workerData: { job: 'main-release', options },
      resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 } });
    let finished = false;
    const stop = () => finish();
    const timer = setTimeout(stop, 25000);
    function finish(value) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      worker.terminate().then(() => {
        if (value) resolve(value);
        else reject(new Error('Release directory unavailable'));
      }, reject);
    }
    worker.once('message', message => finish(message?.value));
    worker.once('error', stop);
    worker.once('exit', stop);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

module.exports = { directoryPolicy, directoryRequest };
