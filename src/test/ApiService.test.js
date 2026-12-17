'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { ApiService, exportFileName, publicClient } = require('../lib/ApiService');

const SECRET_CLIENT = {
  id: 'phone',
  name: 'Phone',
  enabled: true,
  networkGroup: 'guest',
  address4: '10.8.0.3',
  privateKey: 'private-secret',
  publicKey: 'public-secret',
  presharedKey: 'preshared-secret',
};

const fixture = () => {
  let passwordChanged;
  const clientCalls = [];
  const service = new ApiService({
    store: { load: async () => ({ server: { uiLanguage: 'fa' }, clients: [SECRET_CLIENT] }) },
    passwordManager: {
      verify: async (password) => password === 'correct-password',
      changePassword: async (current, next) => { passwordChanged = { current, next }; },
    },
    sessionManager: {
      create: async () => 'signed-token',
      verify: async (token) => token === 'signed-token',
      cookie: (token) => `session=${token}; HttpOnly`,
      clearCookie: () => 'session=; Max-Age=0',
    },
    clientManager: {
      createClient: async (input) => {
        clientCalls.push(['create', input]);
        return { client: SECRET_CLIENT, export: { vpnLink: 'vpn://share' } };
      },
      updateClient: async (id, changes) => {
        clientCalls.push(['update', id, changes]);
        return { client: { ...SECRET_CLIENT, ...changes } };
      },
      deleteClient: async (id) => { clientCalls.push(['delete', id]); },
      getClientExport: async () => ({ vpnLink: 'vpn://share', nativeConfig: '[Interface]\nPrivateKey=x' }),
    },
    qrGenerator: async (value) => `<svg data-value="${value}"/>`,
  });
  return { clientCalls, getPasswordChanged: () => passwordChanged, service };
};

test('GeoIP status is authenticated and excludes raw database and internal errors', async () => {
  const { service } = fixture();
  service.geoStatus = () => ({ state: 'ready', release: '2026-09', checkedAt: '2026-09-10T00:00:00Z',
    error: 'private path', database: { internal: true } });
  await assert.rejects(service.geoInfo('wrong'), error => error.statusCode === 401);
  assert.deepEqual(await service.geoInfo('signed-token'), { state: 'ready', release: '2026-09',
    checkedAt: '2026-09-10T00:00:00Z', source: 'DB-IP Lite', sourceUrl: 'https://db-ip.com', countries: [] });
});

test('Cell inventory is authenticated and never exposes unvalidated private fields', async () => {
  const { service } = fixture();
  const cell = { id: 'a'.repeat(32), status: 'consumed', phase: 'closed',
    createdAt: 100, settings: { desiredRevision: 2,
      confirmedRevision: 1, awaitingAck: true }, control: { path: 'technical', receivedAt: 150 },
    backup: { generation: 1, confirmed: false } };
  await assert.rejects(service.cellsInfo('wrong'), error => error.statusCode === 401);
  assert.deepEqual(await service.cellsInfo('signed-token'),
    { state: 'unavailable', updatedAt: null, cells: [] });
  service.cellStatus = async () => ({ state: 'ready', updatedAt: 200, cells: [cell] });
  assert.deepEqual(await service.cellsInfo('signed-token'),
    { state: 'ready', updatedAt: 200, cells: [{ ...cell, entryReady: false, affectedClients: 0 }] });
  service.cellEntryDetails = async () => ({ [cell.id]: { descriptor: { endpoint: 'hidden' } } });
  assert.deepEqual(await service.cellsInfo('signed-token'),
    { state: 'ready', updatedAt: 200, cells: [{ ...cell, entryReady: false, affectedClients: 0 }] });
  service.cellEntryDetails = async () => ({ [cell.id]: {
    descriptor: { endpoint: 'hidden' }, routeApplied: true } });
  assert.deepEqual(await service.cellsInfo('signed-token'),
    { state: 'ready', updatedAt: 200, cells: [{ ...cell, entryReady: true, affectedClients: 0 }] });
  service.cellStatus = async () => ({ state: 'ready', updatedAt: 200,
    cells: [{ ...cell, cellKey: 'secret' }] });
  await assert.rejects(service.cellsInfo('signed-token'), /Invalid Main Cell status/);
  service.cellStatus = async () => ({ state: 'stale', updatedAt: 200, cells: [cell] });
  assert.deepEqual(await service.cellsInfo('signed-token'),
    { state: 'stale', updatedAt: 200, cells: [] });
});

test('Cell invitation requires authentication and an enabled Main Node', async () => {
  const { service } = fixture();
  await assert.rejects(service.issueCellInvitation('wrong'), error => error.statusCode === 401);
  await assert.rejects(service.issueCellInvitation('signed-token'), error => error.statusCode === 503);
  service.cellInvitationIssuer = async () => 'x'.repeat(40);
  assert.deepEqual(await service.issueCellInvitation('signed-token'), { code: 'x'.repeat(40) });
  await assert.rejects(service.issueCellInvitation('signed-token'), error => error.statusCode === 429);
  service.lastCellInvitationAt = -Infinity;
  service.cellInvitationIssuer = async () => { throw new Error('secret details'); };
  await assert.rejects(service.issueCellInvitation('signed-token'), error => error.statusCode === 503
    && !error.message.includes('secret details'));
});

test('Cell removal authenticates, disables profiles before queueing, and never queues after a failed disable', async () => {
  const { service } = fixture(), id = 'a'.repeat(32), calls = [];
  service.cellStatus = async () => ({ state: 'ready', updatedAt: 200,
    cells: [{ id, status: 'consumed', phase: 'closed', createdAt: 100,
      settings: { desiredRevision: null, confirmedRevision: null, awaitingAck: false } }] });
  service.clientManager.disableCellClients = async value => { calls.push(`disable:${value}`); };
  service.cellRemover = async value => { calls.push(`queue:${value}`); return { queued: true, affectedClients: 0 }; };
  await assert.rejects(service.removeCell('bad-token', id), /Authentication/);
  assert.deepEqual(calls, []);
  assert.equal((await service.removeCell('signed-token', id)).queued, true);
  assert.deepEqual(calls, [`disable:${id}`, `queue:${id}`]);
  service.clientManager.disableCellClients = async () => { throw new Error('would block current panel path'); };
  await assert.rejects(service.removeCell('signed-token', id), /panel path/);
  assert.equal(calls.length, 2);
});

test('logs in with a generic failure and an HTTP-only cookie', async () => {
  const { service } = fixture();
  assert.deepEqual(await service.login('correct-password'), {
    authenticated: true,
    cookie: 'session=signed-token; HttpOnly',
  });
  await assert.rejects(service.login('wrong'), (error) => error.statusCode === 401 && /Invalid credentials/.test(error.message));
});

test('backup requires a live session and fresh credentials, bounds frequency and serializes duplicate requests', async () => {
  const { service } = fixture();
  let captures = 0;
  service.backupCreator = async () => { captures++; await new Promise(setImmediate); return { archive: 'encrypted' }; };
  await assert.rejects(service.createBackup('wrong', { password: 'correct-password' }), error => error.statusCode === 401);
  await assert.rejects(service.createBackup('signed-token', { password: 'incorrect' }), error => error.statusCode === 403);
  assert.equal(captures, 0);
  const results = await Promise.allSettled([service.createBackup('signed-token', { password: 'correct-password' }),
    service.createBackup('signed-token', { password: 'correct-password' })]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(captures, 1);
  assert.equal(results.find(item => item.status === 'rejected').reason.statusCode, 429);
  service.lastBackupAt = -Infinity;
  service.passwordManager.authenticate = async (password, code) => password === 'correct-password' && code === '123456';
  await assert.rejects(service.createBackup('signed-token', { password: 'correct-password', code: '000000' }), error => error.statusCode === 403);
  await service.createBackup('signed-token', { password: 'correct-password', code: '123456' });
  assert.equal(captures, 2);
});

test('limits repeated authentication failures without disclosing a code or password', async () => {
  const { service } = fixture();
  let now = 0;
  service.clock = () => now;
  for (let index = 0; index < 5; index += 1) {
    await assert.rejects(service.login('wrong'), error => error.statusCode === 401);
  }
  await assert.rejects(service.login('correct-password'), error => error.statusCode === 429);
  now += 30_001;
  assert.equal((await service.login('correct-password')).authenticated, true);
});

test('authentication backoff follows the socket address across protected operations', async () => {
  const { service } = fixture();
  const first = { remoteAddress: '10.8.0.3' };
  const mapped = { remoteAddress: '::ffff:a08:3' };
  const second = { remoteAddress: '10.8.0.4' };
  service.backupCreator = async () => ({ archive: 'encrypted' });
  service.passwordManager.beginTotp = async () => ({ secret: 'test-secret', uri: 'otpauth://test' });
  assert.equal((await service.login('correct-password', undefined, second)).authenticated, true);

  for (let index = 0; index < 5; index++) {
    await assert.rejects(service.login('wrong', undefined, first), error => error.statusCode === 401);
  }
  assert.equal((await service.login('correct-password', undefined, second)).authenticated, true);
  await assert.rejects(service.login('correct-password', undefined, mapped), error => error.statusCode === 429);
  await assert.rejects(service.createBackup('signed-token', { password: 'correct-password' }, first),
    error => error.statusCode === 429);
  await assert.rejects(service.beginTotp('signed-token', { password: 'correct-password' }, first),
    error => error.statusCode === 429);
  assert.deepEqual(await service.createBackup('signed-token', { password: 'correct-password' }, second),
    { archive: 'encrypted' });
  assert.equal((await service.beginTotp('signed-token', { password: 'correct-password' }, second)).secret, 'test-secret');
});

test('one source cannot fill the authentication queue, including IPv6 aliases', async () => {
  const { service } = fixture();
  service.passwordManager.verify = async password => {
    await new Promise(setImmediate);
    return password === 'correct-password';
  };
  const first = { remoteAddress: 'fd42:8::3' };
  const alias = { remoteAddress: 'FD42:0008:0:0:0:0:0:0003' };
  const second = { remoteAddress: 'fd42:8::4' };
  const results = await Promise.allSettled([
    ...Array.from({ length: 4 }, () => service.login('wrong', undefined, first)),
    service.login('wrong', undefined, alias),
    service.login('correct-password', undefined, second),
  ]);
  assert.deepEqual(results.map(result => result.reason?.statusCode ?? result.value?.authenticated),
    [401, 401, 401, 401, 429, true]);
  assert.equal((await service.login('correct-password', undefined, first)).authenticated, true);
});

test('exposes the configured UI language without exposing secrets', async () => {
  const { service } = fixture();
  assert.deepEqual(await service.session('bad-token'), { authenticated: false, language: 'fa', authMode: 'password' });
});

test('never exposes client key material in list or mutations', async () => {
  const { service } = fixture();
  const clients = await service.listClients('signed-token');
  assert.deepEqual(clients, [publicClient(SECRET_CLIENT)]);
  assert.equal(JSON.stringify(clients).includes('secret'), false);

  const created = await service.createClient('signed-token', { name: 'Phone' });
  assert.deepEqual(Object.keys(created), ['client']);
  assert.equal(JSON.stringify(created.client).includes('secret'), false);
  const updated = await service.updateClient('signed-token', 'phone', { networkGroup: 'home' });
  assert.equal(JSON.stringify(updated).includes('secret'), false);
});

test('requires authentication for every client and password operation', async () => {
  const { service } = fixture();
  await assert.rejects(service.listClients('bad-token'), (error) => error.statusCode === 401);
  await assert.rejects(service.createClient('bad-token', { name: 'Phone' }), (error) => error.statusCode === 401);
  await assert.rejects(service.exportClient('bad-token', 'phone', 'vpn-link'), (error) => error.statusCode === 401);
});

test('returns exports only through the explicit authenticated endpoint', async () => {
  const { service } = fixture();
  assert.deepEqual(await service.exportClient('signed-token', 'phone', 'vpn-link'), {
    contentType: 'text/plain; charset=utf-8', value: 'vpn://share',
  });
  const native = await service.exportClient('signed-token', 'phone', 'native-config');
  assert.equal(native.value, '[Interface]\nPrivateKey=x');
  assert.equal(native.downloadName, 'Phone.conf');
  assert.equal(native.contentType, 'application/octet-stream');
  assert.deepEqual(await service.exportClient('signed-token', 'phone', 'qr-svg'), {
    contentType: 'image/svg+xml; charset=utf-8', value: '<svg data-value="vpn://share"/>',
  });
  await assert.rejects(service.exportClient('signed-token', 'phone', 'zip'), (error) => error.statusCode === 400);
});

test('creates safe readable conf filenames', () => {
  assert.equal(exportFileName(' Honor 50 '), 'Honor_50.conf');
  assert.equal(exportFileName('Home admin'), 'Home_admin.conf');
  assert.equal(exportFileName(' Алексей: телефон '), 'Aleksey_telefon.conf');
  assert.equal(exportFileName('Миша'), 'Misha.conf');
  assert.equal(exportFileName('علی'), 'aaly.conf');
  assert.equal(exportFileName('你好'), 'Ni_Hao.conf');
  assert.equal(exportFileName('///'), 'AWG-client.conf');
  assert.equal(exportFileName('a'.repeat(80)), `${'a'.repeat(15)}.conf`);
  assert.equal(exportFileName(null), 'AWG-client.conf');
  assert.equal(exportFileName('a\r\nb'), 'a_b.conf');
  for (const name of ['CON', 'nul', 'LPT1', '..', '...']) {
    assert.equal(exportFileName(name), 'AWG-client.conf');
  }
  assert.equal(exportFileName('Honor 50+'), 'Honor_50+.conf');
  assert.equal(exportFileName('ＡＷＧ'), 'AWG.conf');
  assert.equal(exportFileName('phone.'), 'phone.conf');
});

test('changes the password and clears the now-invalid session', async () => {
  const { getPasswordChanged, service } = fixture();
  const result = await service.changePassword('signed-token', 'old-password', 'new-secure-password');
  assert.deepEqual(getPasswordChanged(), { current: 'old-password', next: 'new-secure-password' });
  assert.equal(result.cookie, 'session=; Max-Age=0');
  assert.equal(service.logout().cookie, 'session=; Max-Age=0');
});

test('only an unused invitation can be cancelled and cancellation never disables registered profiles', async () => {
  const { service } = fixture(), id = 'a'.repeat(32), calls = [];
  const cell = { id, status: 'pending', phase: 'ready', createdAt: 100 };
  let snapshot = { state: 'ready', updatedAt: 200, cells: [cell] };
  service.cellStatus = async () => snapshot;
  service.clientManager.disableCellClients = async () => calls.push('disable');
  service.cellRemover = async () => calls.push('remove');
  service.cellInvitationCanceller = async value => { calls.push(value); return { cancelled: true }; };
  const cancel = () => service.cancelCellInvitation('signed-token', id);
  await assert.rejects(service.cancelCellInvitation('wrong', id), { statusCode: 401 });
  await assert.rejects(service.cancelCellInvitation('signed-token', 'bad'), { statusCode: 400 });
  await assert.rejects(service.removeCell('signed-token', id), { statusCode: 409 });
  assert.deepEqual(await cancel(), { cancelled: true });
  service.cellInvitationCanceller = async () => { throw new Error('private data'); };
  await assert.rejects(cancel(), { statusCode: 503, message: 'Invitation cancellation unavailable' });
  snapshot.state = 'stale';
  await assert.rejects(cancel(), { statusCode: 409 });
  snapshot = { state: 'ready', updatedAt: 201, cells: [{ ...cell, status: 'consumed', phase: 'closed',
    settings: { desiredRevision: null, confirmedRevision: null, awaitingAck: false } }] };
  await assert.rejects(cancel(), { statusCode: 409 });
  assert.deepEqual(calls, [id]);
});

test('local revocation requires a queued removal, checks the active path and rejects stale inventory', async () => {
  const { service } = fixture(), id = 'a'.repeat(32), calls = [];
  const cell = { id, status: 'consumed', phase: 'closed', createdAt: 100,
    settings: { desiredRevision: null, confirmedRevision: null, awaitingAck: false } };
  const snapshot = { state: 'ready', updatedAt: 200, cells: [cell] };
  service.cellStatus = async () => snapshot;
  service.cellRevoker = async value => { calls.push(value); return { revoked: true }; };
  const context = { remoteAddress: '10.8.0.2' };
  const revoke = () => service.removeCell('signed-token', id, context, { localOnly: true });
  await assert.rejects(revoke(), { statusCode: 409 });
  cell.maintenance = { action: 'remove', targetVersion: null, completed: false, matchesMain: true, version: '1.0.1' };
  snapshot.state = 'stale';
  await assert.rejects(revoke(), { statusCode: 409 });
  snapshot.state = 'ready';
  service.clientManager.disableCellClients = async () => { throw new Error('current path'); };
  await assert.rejects(revoke(), /current path/);
  assert.equal(calls.length, 0);
  service.clientManager.disableCellClients = async (value, ctx) => { calls.push(ctx.remoteAddress); };
  assert.deepEqual(await revoke(), { revoked: true });
  assert.deepEqual(calls, [context.remoteAddress, id]);
});
