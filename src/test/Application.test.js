'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { Application } = require('../lib/Application');
const { decodeVpnLink } = require('../lib/AmneziaVpnLink');
const { generateOfficialProfile } = require('../lib/Awg3Config');
const { validateState } = require('../lib/StateStore');
const { assignmentFromClient, assignmentFingerprint } = require('../lib/CellAssignedSettings');

const stateFixture = () => validateState({
  version: 1,
  auth: { passwordHash: 'password-hash', sessionSecret: 'session-secret' },
  server: {
    interfaceName: 'awg0',
    wanInterface: 'eth0',
    privateKey: 'server-private',
    publicKey: 'server-public',
    address4: '10.8.0.1',
    ipv4Subnet: '10.8.0.0/24',
    listenPort: 51820,
    panelPort: 51821,
    endpointHost: 'vpn.example.com',
    profile: generateOfficialProfile({
      randomInt: (() => { const values = [20, 30, 40, 5]; return () => values.shift(); })(),
      generateKey: () => Buffer.alloc(32, 41).toString('base64'),
    }),
  },
  clients: [{
    id: 'home-admin',
    name: 'Home admin',
    enabled: true,
    networkGroup: 'home',
    address4: '10.8.0.2',
    privateKey: 'admin-private',
    publicKey: 'admin-public',
    presharedKey: Buffer.alloc(32, 3).toString('base64'),
  }],
});

const fixture = ({ discoveryStart, httpListen } = {}) => {
  const calls = [];
  const discovery = {
    start: async (state) => { calls.push(['discovery-start', state.server.interfaceName]); return discoveryStart?.(); },
    refresh: () => {},
    stop: async () => { calls.push(['discovery-stop']); },
  };
  const http = {
    listen: async () => { calls.push(['http-listen']); return httpListen?.() ?? { address: '10.8.0.1', port: 51821 }; },
    close: async () => { calls.push(['http-close']); },
  };
  const application = new Application({
    geoFactory: () => ({ load: async () => null, start: () => {}, stop: async () => {}, current: null }),
    discoveryFactory: () => discovery,
    httpFactory: () => http,
  });
  application.store = { load: async () => stateFixture(), save: async (state) => state };
  application.applier = {
    apply: async () => { calls.push(['runtime-apply']); },
    down: async ({ interfaceName }) => { calls.push(['runtime-down', interfaceName]); },
  };
  application.interfaceActive = async () => false;
  return { application, calls };
};

test('GeoIP scheduler starts after panel bind and stops before firewall teardown', async () => {
  const { application, calls } = fixture();
  application.geo = { current: null, load: async () => calls.push(['geo-load']),
    start: () => calls.push(['geo-start']), stop: async () => calls.push(['geo-stop']) };
  await application.start();
  await application.stop();
  const names = calls.map(call => call[0]);
  assert.ok(names.indexOf('geo-load') < names.indexOf('runtime-apply'));
  assert.ok(names.indexOf('http-listen') < names.indexOf('geo-start'));
  assert.ok(names.indexOf('geo-stop') < names.indexOf('runtime-down'));
  assert.equal(typeof application.geo.install, 'function');
});

const geoState = () => {
  const original = stateFixture();
  return validateState({ ...original, clients: original.clients.map(client => ({
    ...client, geoPolicy: { mode: 'block', countries: ['RU'] },
  })) });
};

test('GeoIP restart uses cached database without network and keeps exported profile identical', async () => {
  const { application } = fixture();
  const before = await application.exportClient('home-admin');
  application.store.load = async () => geoState();
  application.geo.current = { database: { RU: { ipv4: ['192.0.2.0/24'], ipv6: [] } } };
  application.geo.refresh = async () => { throw new Error('Network must not be required'); };
  const applied = [];
  application.applier.apply = async value => applied.push(value);
  await application.start();
  await application.stop();
  await application.start();
  assert.equal(applied.length, 2);
  for (const value of applied) assert.match(value.nftables, /GeoIP outbound/);
  assert.equal((await application.exportClient('home-admin')).vpnLink, before.vpnLink);
  await application.stop();
});

test('Main starts with a retained Cell-entry profile before the Cell rejoins after restore', async () => {
  const { application } = fixture();
  const id = 'a'.repeat(32);
  const original = stateFixture();
  application.store.load = async () => validateState({ ...original, version: 4,
    clients: [...original.clients, { id: 'remote', name: 'Remote', networkGroup: 'guest',
      entryCellId: id, enabled: true, address4: '10.64.0.2', geoPolicy: { mode: 'block', countries: ['RU'] },
      privateKey: 'remote-private', publicKey: Buffer.alloc(32, 8).toString('base64'), presharedKey: Buffer.alloc(32, 13).toString('base64') }] });
  const descriptor = { version: 1, endpointHost: 'cell.example.test', endpointPort: 51830,
    serverPublicKey: Buffer.alloc(32, 4).toString('base64'),
    address4: '10.64.0.1', ipv4Subnet: '10.64.0.0/24', profile: generateOfficialProfile() };
  const remote = (await application.store.load()).clients[1];
  const applied = [];
  application.applier.apply = async value => applied.push(value);
  await application.start();
  assert.match((await application.exportClient('home-admin')).vpnLink, /^vpn:\/\//);
  await assert.rejects(application.exportClient('remote'), /Cell has not yet applied/);
  application.entryDescriptors = async () => ({ [id]: descriptor });
  application.entryDetails = async () => ({ [id]: { descriptor,
    confirmed: { remote: assignmentFingerprint(assignmentFromClient(remote)) } } });
  const first = await application.exportClient('remote');
  assert.match(first.vpnLink, /^vpn:\/\//);
  await application.stop();
  await application.start();
  assert.equal((await application.exportClient('remote')).vpnLink, first.vpnLink);
  assert.equal(applied.length, 2);
  for (const value of applied) assert.doesNotMatch(value.serverConfig,
    new RegExp(Buffer.alloc(32, 8).toString('base64')));
  await application.stop();
});

test('GeoIP missing database recovery failure never applies unrestricted rules', async () => {
  const { application, calls } = fixture();
  application.store.load = async () => geoState();
  application.geo.refresh = async () => { throw new Error('Source unavailable'); };
  await assert.rejects(application.start(), /Source unavailable/);
  assert.equal(application.startFailureCode, 'PANEL_GEO_FAILED');
  assert.deepEqual(calls, []);
  assert.equal(application.state, null);
});

test('GeoIP incomplete cached database refuses startup rather than omitting filter', async () => {
  const { application, calls } = fixture();
  application.store.load = async () => geoState();
  application.geo.current = { database: { CN: { ipv4: ['192.0.2.0/24'], ipv6: [] } } };
  await assert.rejects(application.start(), /country unavailable/);
  assert.equal(application.startFailureCode, 'PANEL_CONFIG_FAILED');
  assert.deepEqual(calls, []);
});

test('rolls runtime back when discovery startup fails', async () => {
  const { application, calls } = fixture({ discoveryStart: () => { throw new Error('discovery failed'); } });
  await assert.rejects(application.start(), /discovery failed/);
  assert.equal(application.startFailureCode, 'PANEL_DISCOVERY_FAILED');
  assert.deepEqual(calls, [
    ['runtime-apply'],
    ['discovery-start', 'awg0'],
    ['discovery-stop'],
    ['runtime-down', 'awg0'],
  ]);
  assert.equal(application.state, null);
});

test('closes discovery and runtime when panel bind fails', async () => {
  const { application, calls } = fixture({ httpListen: () => { throw new Error('address in use'); } });
  await assert.rejects(application.start(), /address in use/);
  assert.equal(application.startFailureCode, 'PANEL_HTTP4_FAILED');
  assert.deepEqual(calls, [
    ['runtime-apply'],
    ['discovery-start', 'awg0'],
    ['http-listen'],
    ['http-close'],
    ['discovery-stop'],
    ['runtime-down', 'awg0'],
  ]);
  assert.equal(application.state, null);
});

test('re-exports an existing client by name or ID without changing state', async () => {
  const { application } = fixture();
  const byName = await application.exportClient('home ADMIN');
  const byId = await application.exportClient('home-admin');
  assert.equal(byName.clientName, 'Home admin');
  assert.match(byName.vpnLink, /^vpn:\/\//);
  assert.equal(byId.vpnLink, byName.vpnLink);
  await assert.rejects(application.exportClient('missing'), /Unknown client/);
  await assert.rejects(application.exportClient(''), /required/);
});

test('restart and client export use the persisted random UDP port', async () => {
  const { application } = fixture();
  const base = stateFixture();
  const state = validateState({ ...base, server: { ...base.server, listenPort: 42123 } });
  application.store.load = async () => state;
  const applied = [];
  application.applier.apply = async (artifacts) => applied.push(artifacts);
  await application.start();
  await application.stop();
  await application.start();
  assert.equal(applied.length, 2);
  for (const artifacts of applied) {
    assert.match(artifacts.serverConfig, /ListenPort = 42123/);
    assert.match(artifacts.nftables, /tcp dport 51821/);
  }
  const exported = decodeVpnLink((await application.exportClient('home-admin')).vpnLink);
  const config = JSON.parse(exported.containers[0].awg.last_config).config;
  assert.match(config, /Endpoint = vpn\.example\.com:42123/);
  await application.stop();
});

test('settings reports only saved public settings and does not start the runtime', async () => {
  const { application, calls } = fixture();
  const base = stateFixture();
  application.store.load = async () => validateState({
    ...base, server: { ...base.server, listenPort: 42123, panelPort: 8080, uiLanguage: 'ru' },
  });
  assert.deepEqual(await application.settings(), {
    AWG_HOST: 'vpn.example.com', AWG_PORT: 42123, AWG_PANEL_PORT: 8080, AWG_LANG: 'ru',
  });
  assert.deepEqual(calls, []);
  application.store.load = async () => null;
  await assert.rejects(application.settings(), /not initialized/);
});

test('a disabled filtered profile does not require the GeoIP source during startup', async () => {
  const { application } = fixture();
  const state = stateFixture();
  const guest = { ...state.clients[0], id: 'guest', name: 'Guest', enabled: false, ipv4Enabled: false, ipv6Enabled: false,
    networkGroup: 'guest', address4: '10.8.0.3', publicKey: 'guest-public', privateKey: 'guest-private',
    geoPolicy: { mode: 'block', countries: ['RU'] } };
  application.store.load = async () => validateState({ ...state, version: 4, clients: [...state.clients, guest] });
  application.geo.refresh = async () => { throw new Error('offline'); };
  await application.start();
  await application.stop();
});
