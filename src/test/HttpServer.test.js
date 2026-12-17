'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');

const { HttpServer } = require('../lib/HttpServer');

const request = (port, method, pathname, { body, cookie, headers = {} } = {}) => new Promise((resolve, reject) => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const outgoing = http.request({
    host: '127.0.0.1', port, method, path: pathname,
    headers: {
      ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
  }, (response) => {
    const chunks = [];
    response.on('data', (chunk) => chunks.push(chunk));
    response.on('end', () => resolve({
      body: Buffer.concat(chunks).toString('utf8'),
      headers: response.headers,
      status: response.statusCode,
    }));
  });
  outgoing.on('error', reject);
  if (payload) outgoing.write(payload);
  outgoing.end();
});

const fixture = async (t) => {
  const calls = [];
  const api = {
    authorize: async token => {
      if (token !== 'valid') throw Object.assign(new Error('Authentication required'), { statusCode: 401 });
    },
    session: async (token) => ({ authenticated: token === 'valid' }),
    login: async (password, code, context) => {
      calls.push(['login', password, context.remoteAddress]);
      return { cookie: 'awg_easy_3_session=valid; HttpOnly' };
    },
    logout: () => ({ cookie: 'awg_easy_3_session=; Max-Age=0' }),
    listClients: async (token) => {
      calls.push(['list', token]);
      return [{ id: 'phone', name: 'Phone' }];
    },
    cellsInfo: async (token) => {
      if (token !== 'valid') throw Object.assign(new Error('Authentication required'),
        { statusCode: 401 });
      return { state: 'unavailable', updatedAt: null, cells: [] };
    },
    removeCell: async (token, id, context, options) => {
      if (token !== 'valid') throw Object.assign(new Error('Authentication required'), { statusCode: 401 });
      calls.push(['remove', id, Boolean(options?.localOnly), context.remoteAddress]);
      return options?.localOnly ? { revoked: true } : { queued: true };
    },
    cancelCellInvitation: async (token, id) => {
      if (token !== 'valid') throw Object.assign(new Error('Authentication required'), { statusCode: 401 });
      calls.push(['cancel', id]);
      return { cancelled: true };
    },
    issueCellInvitation: async token => {
      if (token !== 'valid') throw Object.assign(new Error('Authentication required'), { statusCode: 401 });
      calls.push(['issueCellInvitation']);
      return { code: 'private-invitation' };
    },
    createBackup: async (token, proof, context) => {
      if (token !== 'valid') throw Object.assign(new Error('Authentication required'), { statusCode: 401 });
      calls.push(['createBackup', proof, context.remoteAddress]);
      return { id: 'test-archive', archive: 'encrypted', recoveryKey: 'separate-key' };
    },
    createClient: async (token, input) => ({ client: { id: 'new', ...input }, vpnLink: 'vpn://share' }),
    updateClient: async (token, id, input) => ({ id, ...input }),
    deleteClient: async () => ({ success: true }),
    exportClient: async (token, id, format) => ({
      contentType: format === 'native-config' ? 'application/octet-stream' : 'text/plain; charset=utf-8',
      ...(format === 'native-config' ? { downloadName: 'Honor_50.conf' } : {}),
      value: format === 'native-config' ? '[Interface]' : 'vpn://share',
    }),
    changePassword: async (token, old, next, code, context) => {
      calls.push(['changePassword', token, old, next, code, context.remoteAddress]);
      return { cookie: 'awg_easy_3_session=; Max-Age=0' };
    },
    beginTotp: async (token, proof, context) => {
      calls.push(['beginTotp', token, proof, context.remoteAddress]);
      return { secret: 'A'.repeat(32), qrSvg: '<svg/>' };
    },
    confirmTotp: async (token, password, code, context) => {
      calls.push(['confirmTotp', token, password, code, context.remoteAddress]);
      return { cookie: 'awg_easy_3_session=; Max-Age=0' };
    },
    setAuthMode: async (token, mode, proof, next, context) => {
      calls.push(['setAuthMode', token, mode, proof, next, context.remoteAddress]);
      return { cookie: 'awg_easy_3_session=; Max-Age=0' };
    },
  };
  const server = new HttpServer({ api });
  const address = await server.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => server.close());
  return { calls, port: address.port };
};

test('serves versioned session and client routes with security headers', async (t) => {
  const { calls, port } = await fixture(t);
  const login = await request(port, 'POST', '/api/v1/session', {
    body: { password: 'secret', remoteAddress: '192.0.2.9' },
    headers: { 'X-Forwarded-For': '192.0.2.9', Forwarded: 'for=192.0.2.9' },
  });
  assert.equal(login.status, 200);
  assert.match(login.headers['set-cookie'][0], /HttpOnly/);
  const clients = await request(port, 'GET', '/api/v1/clients', { cookie: 'awg_easy_3_session=valid' });
  assert.equal(clients.status, 200);
  assert.match(clients.headers['content-security-policy'], /frame-ancestors 'none'/);
  const permissions = 'geolocation=(), microphone=(), camera=()';
  assert.equal(clients.headers['permissions-policy'], permissions);
  assert.equal((await request(port, 'GET', '/')).headers['permissions-policy'], permissions);
  assert.equal((await request(port, 'GET', '/api/v1/missing')).headers['permissions-policy'], permissions);
  assert.deepEqual(JSON.parse(clients.body), [{ id: 'phone', name: 'Phone' }]);
  assert.deepEqual(calls, [['login', 'secret', '127.0.0.1'], ['list', 'valid']]);
});

test('Cell status API is authenticated and never cached', async t => {
  const { port } = await fixture(t);
  const unauthorized = await request(port, 'GET', '/api/v1/cells');
  assert.equal(unauthorized.status, 401);
  const status = await request(port, 'GET', '/api/v1/cells', {
    cookie: 'awg_easy_3_session=valid' });
  assert.equal(status.status, 200);
  assert.equal(status.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(status.body),
    { state: 'unavailable', updatedAt: null, cells: [] });
});

test('bug report link requires a session and redirects without forwarding the panel URL', async t => {
  const { port } = await fixture(t);
  const path = '/api/v1/report-link';
  assert.equal((await request(port, 'GET', path)).status, 401);
  const response = await request(port, 'GET', path, { cookie: 'awg_easy_3_session=valid' });
  assert.equal(response.status, 302);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  const target = new URL(response.headers.location);
  assert.equal(target.origin, 'https://github.com');
  assert.equal(target.searchParams.get('body').includes('127.0.0.1'), false);
});

test('Cell invitation is authenticated, same-origin and never cached', async t => {
  const { calls, port } = await fixture(t);
  const path = '/api/v1/cells/invitations';
  assert.equal((await request(port, 'POST', path)).status, 401);
  const cookie = 'awg_easy_3_session=valid';
  assert.equal((await request(port, 'POST', path, { cookie,
    headers: { Origin: 'http://attacker.example' } })).status, 403);
  const issued = await request(port, 'POST', path, { cookie });
  assert.equal(issued.status, 201);
  assert.equal(issued.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(issued.body), { code: 'private-invitation' });
  assert.deepEqual(calls, [['issueCellInvitation']]);
});

test('supports policy mutation and explicit export routes', async (t) => {
  const { port } = await fixture(t);
  const updated = await request(port, 'PATCH', '/api/v1/clients/phone', {
    body: { networkGroup: 'home' },
    cookie: 'awg_easy_3_session=valid',
  });
  assert.deepEqual(JSON.parse(updated.body), { id: 'phone', networkGroup: 'home' });
  const exported = await request(port, 'GET', '/api/v1/clients/phone/export?format=vpn-link', {
    cookie: 'awg_easy_3_session=valid',
  });
  assert.equal(exported.status, 200);
  assert.equal(exported.body, 'vpn://share');
  const native = await request(port, 'GET', '/api/v1/clients/phone/export?format=native-config', {
    cookie: 'awg_easy_3_session=valid',
  });
  assert.match(native.headers['content-disposition'], /filename="Honor_50\.conf"/);
  assert.match(native.headers['content-disposition'], /filename\*=UTF-8''Honor_50\.conf/);
  assert.equal(native.headers['content-type'], 'application/octet-stream');
  assert.equal(native.body, '[Interface]');
  assert.equal(native.headers['cache-control'], 'no-store');
  assert.equal(native.headers['x-content-type-options'], 'nosniff');
  assert.equal(exported.headers['content-type'], 'text/plain; charset=utf-8');
});

test('backup export is a same-origin authenticated POST, never a cacheable URL', async t => {
  const { port, calls } = await fixture(t);
  assert.equal((await request(port, 'POST', '/api/v1/backups', { body: { password: 'test' } })).status, 401);
  assert.equal((await request(port, 'POST', '/api/v1/backups', { cookie: 'awg_easy_3_session=valid',
    headers: { Origin: 'https://other.invalid' }, body: { password: 'test' } })).status, 403);
  assert.equal((await request(port, 'GET', '/api/v1/backups', { cookie: 'awg_easy_3_session=valid' })).status, 404);
  const saved = await request(port, 'POST', '/api/v1/backups', { cookie: 'awg_easy_3_session=valid',
    body: { password: 'test', code: '123456' } });
  assert.equal(saved.status, 201);
  assert.equal(saved.headers['cache-control'], 'no-store');
  assert.deepEqual(calls.filter(call => call[0] === 'createBackup'),
    [['createBackup', { password: 'test', code: '123456' }, '127.0.0.1']]);
});

test('routes authenticator enrollment and mode changes through authenticated same-origin APIs', async (t) => {
  const { calls, port } = await fixture(t);
  const cookie = 'awg_easy_3_session=valid';
  const setup = await request(port, 'POST', '/api/v1/totp/setup', { cookie, body: { password: 'old' } });
  assert.equal(setup.status, 200);
  assert.equal(JSON.parse(setup.body).secret, 'A'.repeat(32));
  const confirm = await request(port, 'POST', '/api/v1/totp/confirm', { cookie, body: { password: 'old', code: '123456' } });
  assert.equal(confirm.status, 200);
  assert.match(confirm.headers['set-cookie'][0], /Max-Age=0/);
  const mode = await request(port, 'PUT', '/api/v1/auth-mode', { cookie,
    body: { mode: 'totp', password: 'old', code: '987654' } });
  assert.equal(mode.status, 200);
  const changed = await request(port, 'PUT', '/api/v1/password', { cookie,
    body: { currentPassword: 'old', newPassword: 'new', code: '321654' } });
  assert.equal(changed.status, 200);
  assert.deepEqual(calls, [
    ['beginTotp', 'valid', { password: 'old' }, '127.0.0.1'],
    ['confirmTotp', 'valid', 'old', '123456', '127.0.0.1'],
    ['setAuthMode', 'valid', 'totp', { password: 'old', code: '987654' }, undefined, '127.0.0.1'],
    ['changePassword', 'valid', 'old', 'new', '321654', '127.0.0.1'],
  ]);
  const rejected = await request(port, 'POST', '/api/v1/totp/setup', { cookie, body: { password: 'old' },
    headers: { Origin: 'http://attacker.example' } });
  assert.equal(rejected.status, 403);
});

test('serves an origin-relative web-app manifest without caching credentials or embedding a host', async (t) => {
  const { port } = await fixture(t);
  const response = await request(port, 'GET', '/manifest.json?v=20260909-1');
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], 'application/manifest+json; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-cache');
  assert.equal(response.headers['set-cookie'], undefined);
  const manifest = JSON.parse(response.body);
  assert.equal(manifest.id, '/');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.prefer_related_applications, false);
  for (const icon of manifest.icons) {
    const asset = await request(port, 'HEAD', `/${icon.src}`);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers['content-type'], 'image/png');
  }
});

test('rejects cross-site mutations, oversized bodies and legacy endpoints', async (t) => {
  const { port } = await fixture(t);
  const crossSite = await request(port, 'POST', '/api/v1/session', {
    body: { password: 'secret' }, headers: { 'Sec-Fetch-Site': 'cross-site' },
  });
  assert.equal(crossSite.status, 403);
  const oversized = await request(port, 'POST', '/api/v1/session', {
    body: { password: 'x'.repeat(17 * 1024) },
  });
  assert.equal(oversized.status, 413);
  assert.equal((await request(port, 'GET', '/api/wireguard/backup')).status, 404);
});

test('cancelling an invitation requires a session and same origin', async t => {
  const { calls, port } = await fixture(t);
  const id = 'a'.repeat(32), path = '/api/v1/cells/invitations/' + id;
  assert.equal((await request(port, 'DELETE', path)).status, 401);
  const cookie = 'awg_easy_3_session=valid';
  assert.equal((await request(port, 'DELETE', path, { cookie,
    headers: { Origin: 'http://attacker.example' } })).status, 403);
  const reply = await request(port, 'DELETE', path, { cookie });
  assert.equal(reply.status, 200);
  assert.equal(reply.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(reply.body), { cancelled: true });
  assert.deepEqual(calls, [['cancel', id]]);
});

test('revoking local access is a distinct authenticated same-origin operation', async t => {
  const { calls, port } = await fixture(t);
  const id = 'a'.repeat(32), path = '/api/v1/cells/' + id;
  const cookie = 'awg_easy_3_session=valid';
  assert.equal((await request(port, 'DELETE', path + '/access')).status, 401);
  assert.equal((await request(port, 'DELETE', path + '/access', { cookie,
    headers: { Origin: 'http://attacker.example' } })).status, 403);
  assert.equal((await request(port, 'DELETE', path, { cookie })).status, 202);
  const reply = await request(port, 'DELETE', path + '/access', { cookie });
  assert.equal(reply.status, 200);
  assert.equal(reply.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(reply.body), { revoked: true });
  assert.deepEqual(calls.map(row => row.slice(0, 3)), [['remove', id, false], ['remove', id, true]]);
  assert.ok(calls.every(row => row[3]));
});
