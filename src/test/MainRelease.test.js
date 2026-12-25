'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { localReplica } = require('./localReleaseReplica');
const { identity } = require('../lib/CellRegistration');
const { ControlIdentityStore } = require('../lib/ControlIdentityStore');
const { BackupJournal } = require('../lib/BackupJournal');
const { CellMaintenanceHost } = require('../lib/CellMaintenanceHost');
const { MainCellMaintenance, sign, verifyCommand, verifyHostRequest } = require('../lib/CellMaintenance');
const { announce, validateNotice, releaseItem, decodeItem, releaseUpdate } = require('../lib/MainRelease');
const { publishRelease, checkRelease, releaseProbe } = require('../lib/ReleaseRecovery');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'main-release-'));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const mainRoot = path.join(root, 'main');
  await fs.mkdir(mainRoot, { mode: 0o700 });
  const cell = identity(), controller = identity();
  const authority = await new ControlIdentityStore(path.join(mainRoot, 'authority.json')).create('controller');
  const trust = { controllerKey: controller.publicKey, authorityKey: authority.publicKey };
  const connection = { ...trust, status: 'registered', cellKey: cell.publicKey, invitationId: 'invitation' };
  const record = { status: 'consumed', phase: 'closed', cellKey: cell.publicKey };
  const options = { config: { stateDirectory: root }, mode: 'lab:127.0.0.1:6881', installed: '1.0.3',
    bootstrapHost: { connectionStore: { read: async () => ({ ...connection }) }, identityStore: { load: async () => cell } },
    withLock: async ({ work }) => work() };
  const source = { config: { stateDirectory: mainRoot, resources: { userUdpPorts: [443] }, endpointHost: '192.0.2.9' },
    host: { bootstrapStore: { read: async () => ({ invitations: [record] }) }, identityStore: { load: async () => controller } },
    softwareVersion: '1.1.0', transport: 'shared', mode: options.mode };
  const notice = (seq, over = {}) => announce({ controller, authority, softwareVersion: '1.1.0',
    host: '192.0.2.9', port: 443, transport: 'shared', seq, ...over });
  const queue = new BackupJournal(path.join(root, 'maintenance', 'request.json'), x => verifyHostRequest(x, connection));
  const host = new CellMaintenanceHost(path.join(root, 'host'));
  await host.initialize({ identity: cell, connection, containerId: 'a'.repeat(64), imageId: 'sha256:' + 'b'.repeat(64) });
  const wrap = command => sign({ version: 1, command }, cell.privateKey, 'network-maintenance-host/v1');
  return { cell, controller, authority, trust, root, source, options, record, connection, notice, queue, host, wrap };
}

test('BEP 44 record binds format, version, endpoint, sequence, controller and pinned restore authority', async t => {
  const f = await fixture(t);
  const x = f.notice(1);
  const item = { ...releaseItem(x), sig: Buffer.from(x.proof, 'base64url') };
  assert.deepEqual(decodeItem(item, f.trust), x);
  assert.ok(item.v.length < 768 && !item.v.includes(f.cell.publicKey));
  for (const change of [{ seq: 2 }, { salt: Buffer.from('other') }, { k: Buffer.alloc(32) },
    { sig: Buffer.alloc(64) }, { v: Buffer.concat([item.v, Buffer.from(' ')]) }]) {
    assert.throws(() => decodeItem({ ...item, ...change }, f.trust));
  }
  for (const change of [{ host: '192.0.2.8' }, { port: 80 }, { softwareVersion: '5.0.0' },
    { action: 'remove' }, { url: 'https://example.org' }, { version: 2 }]) {
    assert.throws(() => validateNotice({ ...x, release: { ...x.release, ...change } }, f.trust));
  }
  for (const wrong of [{ authorityKey: null }, { controllerKey: identity().publicKey },
    { authorityKey: identity().publicKey }]) assert.throws(() => validateNotice(x, { ...f.trust, ...wrong }));
  assert.throws(() => validateNotice(x, f.trust, x.release.expiresAt));
  assert.throws(() => validateNotice(x, f.trust, x.release.issuedAt - 60001));
  assert.throws(() => f.notice(2, { softwareVersion: '1.1.0-rc.1' }));
  assert.throws(() => f.notice(2, { port: 65536 }));
  validateNotice(f.notice(2, { authority: null }), { ...f.trust, authorityKey: null }, Date.now());
});

test('outbound-only worker publishes and finds a new shared port on a local BEP 44 replica', { timeout: 35000 }, async t => {
  const f = await fixture(t);
  const seed = await localReplica();
  t.after(() => new Promise(resolve => seed.destroy(resolve)));
  const seen = [];
  seed._rpc.on('query', query => seen.push([String(query.q), query.ro]));
  const mode = 'lab:127.0.0.1:' + seed.address().port;
  assert.equal((await publishRelease({ ...f.source, mode })).accepted, 1);
  const command = await checkRelease({ ...f.options, mode });
  assert.equal(command.targetVersion, '1.1.0');
  assert.equal(command.notice.release.port, 443);
  assert.equal(command.notice.release.host, '192.0.2.9');
  assert.ok(seen.some(([type]) => type === 'put') && seen.some(([type]) => type === 'get'));
  assert.ok(seen.every(([, ro]) => ro === 1));
  assert.equal((await f.queue.read()).command.id, command.id);
  assert.equal(await checkRelease({ ...f.options, mode }), undefined);
});

test('empty Main, private interfaces and untrusted answers never reach a release worker or queue', async t => {
  const f = await fixture(t);
  const request = async () => assert.fail('unexpected publication');
  await publishRelease({ ...f.source, mode: 'public', request });
  f.record.status = 'pending';
  await publishRelease({ ...f.source, request });
  await checkRelease({ ...f.options, mode: 'public', request: async () => f.notice(7) });
  await assert.rejects(checkRelease({ ...f.options, request: async () => f.notice(8, { controller: identity() }) }));
  assert.equal(await f.queue.read(), null);
});

test('monotonic notices survive restart, removal and enrollment changes take priority', async t => {
  const f = await fixture(t);
  const check = (seq, over) => checkRelease({ ...f.options, request: async () => f.notice(seq, over) });
  for (const softwareVersion of ['1.0.2', '1.0.3']) assert.equal(await check(10, { softwareVersion }), undefined);
  assert.equal(await check(9), undefined);
  assert.equal(await f.queue.read(), null);
  const queued = await check(11);
  assert.equal(await check(12, { softwareVersion: '1.0.4' }), undefined);
  assert.equal((await f.queue.read()).command.id, queued.id);
  assert.equal(await check(13), undefined);
  assert.equal((await f.queue.read()).command.id, queued.id);
  const newer = await check(14, { port: 51820 });
  assert.notEqual(newer.id, queued.id);
  await checkRelease({ ...f.options, request: async () => {
    f.connection.invitationId = 'new';
    return f.notice(15);
  } });
  assert.equal((await f.queue.read()).command.id, newer.id);
  const main = new MainCellMaintenance(path.join(f.root, 'maintenance.json'), { controller: f.controller,
    authority: async () => f.authority, cellKey: f.cell.publicKey, endpointHost: 'example.com', version: '1.0.3' });
  assert.equal((await main.poll('1.0.2')).targetVersion, '1.0.3');
  assert.equal(await main.poll('1.0.3'), null);
  assert.equal((await main.status()).matchesMain, true);
  await checkRelease({ ...f.options, request: async () => {
    await f.queue.write(f.wrap(await main.remove()));
    return f.notice(16);
  } });
  assert.equal((await f.queue.read()).command.action, 'remove');
  assert.equal(await check(17), undefined);
});

test('a change of restore authority or a removal during lookup invalidates the response', async t => {
  const f = await fixture(t);
  const original = f.connection.authorityKey;
  await checkRelease({ ...f.options, request: async () => {
    f.connection.authorityKey = identity().publicKey;
    return f.notice(1);
  } });
  assert.equal(await f.queue.read(), null);
  f.connection.authorityKey = original;
  const previous = await checkRelease({ ...f.options, request: async () => f.notice(2, { now: Date.now() - 35 * 60000 }) });
  const refreshed = await checkRelease({ ...f.options, request: async () => f.notice(3) });
  assert.notEqual(previous.id, refreshed.id);
  const main = new MainCellMaintenance(path.join(f.root, 'maintenance.json'), { controller: f.controller,
    authority: async () => f.authority, cellKey: f.cell.publicKey, endpointHost: 'example.com', version: '1.0.3' });
  const epoch = { key: original };
  await f.host.prepare(f.wrap(refreshed), epoch);
  const removal = f.wrap(await main.remove());
  await assert.rejects(f.host.planReplacement('sha256:' + 'c'.repeat(64), epoch, removal), /superseded/);
  await f.host.prepare(removal);
  await assert.rejects(f.host.prepare(f.wrap(refreshed), epoch), /removal pending/);
});

test('publisher uses an active registration, public IPv4 and the installed port without sending private keys', async t => {
  const f = await fixture(t);
  const config = { ...f.source.config, endpointHost: 'test.invalid', resources: { userUdpPorts: [40123] } };
  const lookup = async () => [{ address: '127.0.0.1' }, { address: '8.8.8.8' }];
  const request = async value => {
    assert.deepEqual(Object.keys(value).sort(), ['directory', 'mode', 'notice', 'trust']);
    assert.ok(!JSON.stringify(value).includes('PRIVATE KEY'));
    return validateNotice(value.notice, f.trust, Date.now()).release;
  };
  const release = await publishRelease({ config, host: f.source.host, request, lookup });
  assert.equal(release.softwareVersion, require('../package.json').version);
  assert.equal(release.transport, 'legacy');
  assert.equal(release.host, '8.8.8.8');
  assert.equal(release.port, 40123);
  assert.ok((await publishRelease({ config, host: f.source.host, request, lookup })).seq > release.seq);
});

test('root authorizes only fresh forward updates and resumes only a pinned replacement', async t => {
  const f = await fixture(t);
  const epoch = { key: f.authority.publicKey };
  const update = (seq, over) => releaseUpdate(f.notice(seq, over), f.cell.publicKey);
  const first = update(10);
  assert.throws(() => verifyCommand(first, f.connection));
  for (const change of [{ action: 'remove' }, { targetVersion: '2.0.0' }, { id: 'a'.repeat(32) },
    { cellKey: identity().publicKey }]) await assert.rejects(f.host.prepare(f.wrap({ ...first, ...change }), epoch));
  await assert.rejects(f.host.prepare(f.wrap(first), { key: null }));
  await assert.rejects(f.host.prepare(f.wrap(update(1, { now: Date.now() - 3600000 })), epoch));
  await assert.rejects(f.host.prepare(f.wrap(update(2, { softwareVersion: '1.0.2' })), epoch));
  await f.host.prepare(f.wrap(first), epoch);
  await assert.rejects(f.host.prepare(f.wrap(update(9)), epoch));
  const imageId = 'sha256:' + 'c'.repeat(64);
  await assert.rejects(f.host.planReplacement(imageId, { key: null }, f.wrap(first)));
  await assert.rejects(f.host.planReplacement(imageId, epoch, f.wrap(update(11))), /superseded/);
  await assert.rejects(f.host.planReplacement(imageId, epoch, null));
  await f.host.planReplacement(imageId, epoch, f.wrap(first));
  assert.equal((await f.host.prepare(f.wrap(update(11)), epoch)).command.id, first.id);
  await new CellMaintenanceHost(path.join(f.root, 'host')).replace({ imageId, containerId: 'd'.repeat(64) });
  assert.equal((await f.host.read()).phase, 'complete');
});

test('only consecutive control failures trigger bounded recovery, direct reconnect cancels it', async () => {
  let calls = 0, clock = 0;
  const probe = releaseProbe({}, async ({ signal }) => {
    calls++;
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  }, () => clock);
  const fail = failureStage => probe.report({ state: 'degraded', failureStage });
  for (const stage of ['control', 'control', 'lock', 'settings', 'data', 'routing', 'control', 'control']) fail(stage);
  assert.equal(calls, 0);
  const active = fail('control');
  probe.report({ state: 'polling' });
  fail('control');
  assert.equal(calls, 1);
  probe.report({ state: 'connected' });
  await active;
  for (let i = 0; i < 4; i++) fail('control');
  assert.equal(calls, 1);
  clock += 300000;
  fail('control');
  assert.equal(calls, 2);
  await probe.close();
});
