'use strict';

// Local visual QA only. No VPN commands, real state, credentials or exports.
// node src/test/helpers/preview-panel.js [normal|residual|unavailable|login|families|fluent|release] [port]
const { HttpServer } = require('../../lib/HttpServer');
const { ApiError, publicClient } = require('../../lib/ApiService');
const { changeClientTraffic, assertCurrentPanelPathRemains } = require('../../lib/ClientTraffic');
const { assertActiveHomeRemains } = require('../../lib/ClientPolicy');
const { normalizeGeoExit } = require('../../lib/GeoExit');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const mode = process.argv[2] || 'normal';
const port = Number(process.argv[3] || 0);
if (!['normal', 'residual', 'unavailable', 'login', 'families', 'fluent', 'release'].includes(mode)) throw new Error('Unknown preview mode');
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid preview port');
const release = mode === 'release';
const fluent = mode === 'fluent' || release;

let authenticated = mode !== 'login';
let authMode = 'password';
let nextClient = 5;
let cells = ['a3f95d20', 'c2df4a07'].map(id => ({
  id: id.padEnd(32, '0'), status: 'consumed', phase: 'closed', entryReady: true,
  settings: { desiredRevision: 3, confirmedRevision: 3 },
}));
let samples = release ? 1 : 0;
let clients = [
  { id: 'demo-1', name: 'Home admin · DEMO', enabled: true, networkGroup: 'home', address4: '10.8.0.2', address6: 'fd00:1234::2' },
  { id: 'demo-2', name: 'Phone · DEMO', enabled: true, networkGroup: 'home', address4: '10.8.0.3', address6: 'fd00:1234::3' },
];
if (mode === 'residual') clients.push(
  { id: 'demo-3', name: 'Never connected · DEMO', enabled: true, networkGroup: 'guest', address4: '10.8.0.4', address6: 'fd00:1234::4' },
  { id: 'demo-4', name: 'Disabled · DEMO', enabled: false, networkGroup: 'guest', address4: '10.8.0.5', address6: 'fd00:1234::5' },
  { id: 'demo-5', name: 'Measuring · DEMO', enabled: true, networkGroup: 'home', address4: '10.8.0.6', address6: 'fd00:1234::6' },
);
if (mode === 'families') clients.push(
  { id: 'demo-3', name: 'IPv4 server · DEMO', enabled: true, networkGroup: 'guest', address4: '10.8.0.4' },
);
if (fluent) clients = [
  { id: 'demo-1', name: 'Home Admin', networkGroup: 'home', address4: '10.8.0.2', address6: 'fd00:1234::2' },
  { id: 'demo-2', name: 'Honor 50', networkGroup: 'home', address4: '10.8.0.3', address6: 'fd00:1234::3' },
  { id: 'demo-3', name: 'Ноутбук', networkGroup: 'home2', address4: '10.64.0.4', address6: 'fd00:abcd::4',
    entryCellId: cells[0].id },
  { id: 'demo-4', name: 'Гостевой профиль', networkGroup: 'guest', address4: '10.8.0.5' },
];
if (release) {
  clients[1].name = 'Phone';
  clients[1].exitNodeId = cells[0].id;
  clients[2].name = 'Laptop';
  clients.pop();
}
clients = clients.map((client) => changeClientTraffic(client, {}));
const usesCell = (client, id) =>
  client.entryCellId === id || client.exitNodeId === id || client.geoRoute?.exitNodeId === id;
const joinedCell = id => cells.some(cell => cell.id === id && cell.status === 'consumed' && cell.phase === 'closed');
const findClient = id => {
  const client = clients.find(item => item.id === id);
  if (!client) throw new ApiError(404, 'Unknown demo client');
  return client;
};
const previewClient = client => ({
  ...publicClient(client),
  ...(fluent ? { ipv6Available: Boolean(client.address6),
    ...(client.entryCellId ? { entryReady: joinedCell(client.entryCellId) } : {}) } : {}),
});
const previewName = (value, id) => {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 64) throw new ApiError(400, 'Invalid demo client name');
  if (clients.some(client => client.id !== id && client.name.toLowerCase() === name.toLowerCase())) {
    throw new ApiError(409, 'A client with this name already exists');
  }
  return name;
};
const previewCookie = active => {
  authenticated = active;
  return { cookie: active ? 'preview=1; Path=/' : 'preview=; Max-Age=0; Path=/' };
};
const publicDirectory = path.resolve(__dirname, '../../www');
const previewPage = async ({ original = false, embedded = false } = {}) => {
  let html = await fs.readFile(path.join(publicDirectory, 'index.html'), 'utf8');
  const bar = embedded ? '' : `<nav class="preview-bar" aria-label="Предпросмотр">
    <span>Предпросмотр · тестовые данные</span>
    <a href="${original ? '/' : '/original'}">${original ? 'Fluent / Aero' : 'Прежнее оформление'}</a>
    <a href="/mobile-preview">Вид на телефоне</a>
  </nav>`;
  if (original) {
    html = html.replace(/<link rel="stylesheet" href="\/css\/panel-glass\.css\?[^"]+">\r?\n/, '')
      .replace(/<script src="\/js\/client-grid\.js\?[^"]+" defer><\/script>\r?\n/, '');
  }
  return html.replace('</head>', '<link rel="stylesheet" href="/preview-controls.css"></head>')
    .replace('<body>', `<body>${bar}`);
};
const server = new HttpServer({
  publicDirectory,
  fileSystem: { async readFile(file) {
    if (fluent && !release) {
      const relative = path.relative(publicDirectory, file);
      if (relative === 'preview-controls.css') return fs.readFile(path.join(__dirname, 'fluent-preview-controls.css'));
      if (relative === 'index.html') return Buffer.from(await previewPage());
      if (relative === 'original.html') return Buffer.from(await previewPage({ original: true }));
    }
    return fs.readFile(file);
  } },
  api: {
    session: async () => ({ authenticated, language: release ? 'en' : 'ru', authMode }),
    logout: () => previewCookie(false),
    login: async () => previewCookie(true),
    listClients: async () => clients.map(previewClient),
    createClient: async (_token, { name, networkGroup, entryCellId }) => {
      const slot = ++nextClient;
      if (slot > 254) throw new ApiError(409, 'Demo address pool exhausted');
      const client = changeClientTraffic({
        id: randomUUID(), name: previewName(name), networkGroup,
        address4: `${entryCellId ? '10.64.0' : '10.8.0'}.${slot}`,
        address6: `fd00:1234::${slot.toString(16)}`, ...(entryCellId ? { entryCellId } : {}),
      }, {});
      clients.push(client);
      return { client: previewClient(client) };
    },
    geoInfo: async () => ({ state: 'ready', release: '2026-09', countries: ['RU', 'CN', 'IR', 'ES', 'US', 'DE', 'FR'] }),
    networkInfo: async () => ({ panelIpv4Url: 'http://10.8.0.1:51821/', panelIpv6Url: 'http://[fd00:1234::1]:51821/' }),
    updateClient: async (_token, id, changes) => {
      if (!authenticated) throw new ApiError(401, 'Preview session ended');
      assertActiveHomeRemains(clients, id, changes);
      const client = findClient(id);
      if (Object.hasOwn(changes, 'geoRoute')) changes = { ...changes, geoRoute: normalizeGeoExit(changes.geoRoute) };
      for (const exit of [changes.exitNodeId, changes.geoRoute?.exitNodeId]) {
        if (exit && exit !== 'main' && !joinedCell(exit)) throw new ApiError(400, 'Unknown demo exit');
      }
      const next = changeClientTraffic(client, { ...changes,
        ...(Object.hasOwn(changes, 'name') ? { name: previewName(changes.name, id) } : {}) });
      // Synthetic preview simulates the first peer opening the panel over IPv4.
      assertCurrentPanelPathRemains(client, next, '10.8.0.2');
      clients = clients.map((item) => item.id === id ? next : item);
      return previewClient(next);
    },
    deleteClient: async (_token, id) => {
      const client = findClient(id);
      assertActiveHomeRemains(clients, id, { deleted: true });
      assertCurrentPanelPathRemains(client, null, '10.8.0.2');
      clients = clients.filter(item => item !== client);
      return { success: true };
    },
    exportClient: async (_token, id, format) => {
      if (!authenticated) throw new ApiError(401, 'Preview session ended');
      if (!clients.some((client) => client.id === id)) throw new ApiError(404, 'Unknown demo client');
      if (format === 'native-config' && fluent) return {
        contentType: 'application/octet-stream', downloadName: 'DEMO.conf',
        value: '# AWG-Easy 3 design preview. This file cannot connect to a VPN.\n',
      };
      if (format !== 'vpn-link') throw new ApiError(400, 'Unknown demo export format');
      return { contentType: 'text/plain; charset=utf-8', value: 'vpn://DEMO-NOT-A-VALID-PROFILE' };
    },
    clientDiagnostics: async () => {
      if (!authenticated) throw new ApiError(401, 'Preview session ended');
      if (mode === 'unavailable') throw new ApiError(503, 'Simulated diagnostics failure');
      samples += 1;
      return clients.map((client, index) => {
        const online = index === 0 || index === 4 || fluent && index === 2;
        return {
          id: client.id, state: !client.enabled ? 'disabled' : (online ? 'online' : 'offline'),
          downloadBps: samples === 1 || index === 4 ? null : (index === 0 ? 200 : (mode === 'residual' && index === 1 ? 135 : 0)),
          uploadBps: samples === 1 || index === 4 ? null : 0,
          sampleIntervalSeconds: samples === 1 || index === 4 ? null : 4,
          handshakeAgeSeconds: online ? 30 : (mode === 'residual' && index === 1 ? 320 : null),
          endpoint: online ? '203.0.113.10:54321' : (mode === 'residual' && index === 1 ? '203.0.113.20:54322' : null),
          mtu: 1280, persistentKeepalive: '25-35',
        };
      });
    },
    cellsInfo: async () => !fluent ? { state: 'unavailable', cells: [] } : ({
      state: 'ready', cells: cells.map((cell, index) => ({
        ...cell, control: { path: index ? 'technical' : 'direct', receivedAt: Date.now() - 10000 },
        affectedClients: clients.filter(client => client.enabled && usesCell(client, cell.id)).length,
      })),
    }),
    issueCellInvitation: async () => {
      cells.push({ id: randomUUID().replaceAll('-', ''), status: 'pending', phase: 'ready', entryReady: false });
      return { code: 'DEMO-INVITATION-NOT-VALID' };
    },
    cancelCellInvitation: async (_token, id) => {
      const cell = cells.find(value => value.id === id && value.status === 'pending');
      if (!cell) throw new ApiError(409, 'Unknown demo invitation');
      Object.assign(cell, { status: 'revoked', phase: 'closed' });
      return { cancelled: true };
    },
    removeCell: async (_token, id, context, { localOnly = false } = {}) => {
      const cell = cells.find(value => value.id === id);
      if (localOnly) {
        if (cell?.maintenance?.action !== 'remove') throw new ApiError(409, 'No pending removal');
        cells = cells.filter(value => value.id !== id);
        return { revoked: true };
      }
      if (!joinedCell(id)) throw new ApiError(409, 'Unknown demo Cell');
      clients = clients.map(client => {
        if (!usesCell(client, id)) return client;
        const disabled = changeClientTraffic(client, { enabled: false });
        assertCurrentPanelPathRemains(client, disabled, '10.8.0.2');
        return disabled;
      });
      if (release) {
        cell.maintenance = { action: 'remove', completed: false };
        return { queued: true };
      }
      cells = cells.filter(cell => cell.id !== id);
      return { completed: true };
    },
    createBackup: async () => ({
      id: 'DEMO', archive: Buffer.from('This is a non-restorable preview file.').toString('base64'),
      recoveryKey: 'DEMO-KEY-NOT-VALID',
    }),
    changePassword: async () => previewCookie(false),
    beginTotp: async () => ({ secret: 'DEMO-NOT-A-VALID-SECRET',
      qrSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 30"><text x="16" y="21">DEMO</text></svg>' }),
    confirmTotp: async () => { authMode = 'password_totp'; return previewCookie(false); },
    setAuthMode: async (_token, mode) => { authMode = mode; return previewCookie(false); },
  },
});
// A fixed-width same-origin srcdoc gives visual QA a real 390px layout viewport.
// It is confined to this synthetic localhost helper; production headers stay unchanged.
const staticRequest = server.staticRequest.bind(server);
server.staticRequest = async (request, response, url) => {
  if (fluent && url.pathname === '/original') {
    url.pathname = '/original.html';
    return staticRequest(request, response, url);
  }
  if (url.pathname !== '/mobile-preview') return staticRequest(request, response, url);
  const source = fluent ? await previewPage({ embedded: true })
    : await fs.readFile(path.join(publicDirectory, 'index.html'), 'utf8');
  const escaped = source.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>AWG-Easy 3 · мобильный вид</title><body style="margin:0;background:#111824;color:#eef3fb;font:14px system-ui;text-align:center"><div style="padding:12px"><a href="/" style="color:#c1eaff">Открыть на весь экран</a> · 390 px</div><iframe title="Мобильный вид панели" style="display:block;margin:auto;border:0;width:min(390px,100%);height:calc(100dvh - 5rem);border-radius:18px" srcdoc="${escaped}"></iframe></body></html>`);
};
server.listen({ host: '127.0.0.1', port }).then((address) => {
  console.log(`Panel preview (${mode}, synthetic data): http://127.0.0.1:${address.port}`);
}).catch((error) => { console.error(error.message); process.exitCode = 1; });
process.on('SIGINT', () => server.close().then(() => process.exit(0)));
