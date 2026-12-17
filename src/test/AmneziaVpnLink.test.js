'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const zlib = require('node:zlib');

const { generateHeaderProtectionKey } = require('../lib/Awg3Config');
const {
  buildAmneziaPayload,
  createVpnLink,
  decodeVpnLink,
  qtCompress,
  qtUncompress,
} = require('../lib/AmneziaVpnLink');

const psk = Buffer.alloc(32, 3).toString('base64');
const options = () => ({
  description: 'My phone',
  hostName: 'vpn.example.com',
  port: 51820,
  dns: ['1.1.1.1', '8.8.8.8'],
  profile: {
    jc: 4,
    jmin: 35,
    jmax: 95,
    s1: 146,
    s2: 48,
    s3: 22,
    s4: 26,
    h1: '148736594-370455131',
    h2: '621025620-1240228083',
    h3: '1504827942-1530367889',
    h4: '1629521638-1833671031',
    headerProtectionKey: generateHeaderProtectionKey(),
    contentPaddingAddition: '50-100',
    randomTrailers: true,
    disableCookies: false,
  },
  client: {
    addresses: ['10.8.0.2/32', 'fd00::2/128'],
    privateKey: 'client-private-key',
    publicKey: 'client-public-key',
    serverPublicKey: 'server-public-key',
    presharedKey: psk,
    allowedIps: ['0.0.0.0/0', '::/0'],
    persistentKeepalive: 25,
    mtu: 1280,
    nativeConfig: '[Interface]\nPrivateKey = client-private-key\n\n[Peer]\nPublicKey = server-public-key\nPresharedKey = ' + psk,
  },
});

test('implements the Qt qCompress framing used by AmneziaVPN', () => {
  const source = Buffer.from('AWG-Easy 3');
  const compressed = qtCompress(source);
  assert.equal(compressed.readUInt32BE(0), source.length);
  assert.deepEqual(zlib.inflateSync(compressed.subarray(4)), source);
  assert.deepEqual(qtUncompress(compressed), source);
});

test('builds the official third-party AWG container shape', () => {
  const input = options();
  const payload = buildAmneziaPayload(input);
  assert.equal(payload.defaultContainer, 'amnezia-awg');
  assert.equal(payload.containers[0].container, 'amnezia-awg');
  assert.equal(payload.containers[0].awg.isThirdPartyConfig, true);

  const lastConfig = JSON.parse(payload.containers[0].awg.last_config);
  assert.equal(lastConfig.HeaderProtectionKey, input.profile.headerProtectionKey);
  assert.equal(lastConfig.config, input.client.nativeConfig);
  assert.deepEqual(Object.keys(lastConfig).slice(-2), ['config', 'psk_key']);
  assert.equal(lastConfig.client_ip, '10.8.0.2/32, fd00::2/128');
});

test('round-trips every AWG 3.x field through a vpn:// link', () => {
  const input = options();
  const decoded = decodeVpnLink(createVpnLink(input));
  const lastConfig = JSON.parse(decoded.containers[0].awg.last_config);

  assert.equal(decoded.hostName, input.hostName);
  assert.equal(lastConfig.HeaderProtectionKey, input.profile.headerProtectionKey);
  assert.equal(lastConfig.ContentPaddingAddition, '50-100');
  assert.equal(lastConfig.RandomTrailers, 'on');
  assert.equal(lastConfig.DisableCookies, 'off');
  assert.equal(lastConfig.clientId, input.client.publicKey);
  assert.deepEqual(lastConfig.allowed_ips, ['0.0.0.0/0', '::/0']);
  assert.ok(createVpnLink(input).length < 1_500);
});

test('rejects malformed vpn links', () => {
  assert.throws(() => decodeVpnLink('https://example.com'), /vpn:\/\//);
  assert.throws(() => decodeVpnLink('vpn://not+base64'), /base64url/);
});

test('vpn links reject missing or inconsistent PSKs including duplicate native fields', () => {
  const input = options();
  const { nativeConfig } = input.client;
  for (const patch of [{ presharedKey: undefined }, { nativeConfig: '[Peer]' },
    { presharedKey: Buffer.alloc(32, 4).toString('base64') },
    { nativeConfig: nativeConfig + '\nPresharedKey = x' }]) {
    assert.throws(() => createVpnLink({ ...input, client: { ...input.client, ...patch } }), /preshared/i);
  }
});
