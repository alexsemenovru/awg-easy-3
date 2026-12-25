'use strict';

const path = require('node:path');
const dns = require('node:dns/promises');
const net = require('node:net');
const { announce, validateNotice, releaseUpdate } = require('./MainRelease');
const { directoryPolicy, directoryRequest } = require('./ReleaseDirectory');
const { CellDhtCursorStore } = require('./CellDhtCursorStore');
const { ControlIdentityStore } = require('./ControlIdentityStore');
const { epochFor } = require('./CellControlAuthority');
const { withCellInstallationLock } = require('./CellInstallationLock');
const { BackupJournal } = require('./BackupJournal');
const { sign, newer, verifyHostRequest } = require('./CellMaintenance');
const version = require('../package.json').version;

function cursor(directory, trust) {
  const key = trust.authorityKey ?? trust.controllerKey;
  return new CellDhtCursorStore(path.join(directory, key + '.json'), key, { kind: 'main' });
}

async function publishRelease({ config, host, transport = 'legacy', softwareVersion = version,
  mode = 'public', request = directoryRequest, signal, lookup = dns.lookup }) {
  const active = async () => (await host.bootstrapStore.read()).invitations.some(record =>
    record.status === 'consumed' && record.phase === 'closed' && record.cellKey && !record.retiredCellKey);
  if (!await active()) return;
  const policy = directoryPolicy(mode);
  let address = config.endpointHost;
  if (mode === 'public' && !net.isIP(address)) {
    address = (await lookup(address, { family: 4, all: true })).find(x => policy.address(x.address))?.address;
  }
  if (!policy.address(address)) return;
  const directory = path.join(config.stateDirectory, 'release-directory');
  const controller = await host.identityStore.load('controller');
  let authority;
  try { authority = await new ControlIdentityStore(path.join(config.stateDirectory, 'authority.json')).load('controller'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const trust = { controllerKey: controller.publicKey, authorityKey: authority?.publicKey ?? null };
  const seq = await cursor(directory, trust).reserve();
  if (!await active() || signal?.aborted) return;
  const notice = announce({ controller, authority, softwareVersion, host: address,
    port: config.resources.userUdpPorts[0], transport, seq });
  return request({ mode, directory, trust, notice }, signal);
}

function startReleasePublisher(options) {
  const abort = new AbortController();
  let timer, pending;
  function tick() {
    pending = publishRelease({ ...options, signal: abort.signal }).catch(() => null).then(result => {
      if (!abort.signal.aborted) {
        timer = setTimeout(tick, result ? 10 * 60000 : 60000);
        timer.unref();
      }
    });
  }
  tick();
  return { async close() { abort.abort(); clearTimeout(timer); await pending; } };
}

async function checkRelease({ config, bootstrapHost, mode = 'public', request = directoryRequest,
  signal, installed = version, withLock = withCellInstallationLock }) {
  const { connectionStore, identityStore } = bootstrapHost;
  const root = config.stateDirectory;
  const directory = path.join(root, 'release-directory');
  const connection = await connectionStore.read();
  if (connection?.status !== 'registered') return;
  const epoch = await epochFor(connectionStore, connection);
  const trust = { controllerKey: connection.controllerKey, authorityKey: epoch.key };
  const queue = new BackupJournal(path.join(root, 'maintenance', 'request.json'),
    value => verifyHostRequest(value, connection), 8192);
  if ((await queue.read())?.command.action === 'remove') return;
  const notice = await request({ mode, directory, trust }, signal);
  signal?.throwIfAborted();
  const x = validateNotice(notice, trust, Date.now()).release;
  if (!directoryPolicy(mode).address(x.host)) return;

  // Never hold the installation lock during network I/O. A concurrent AWG
  // reconnect, restore, re-enrollment or signed removal wins the race.
  return withLock({ lockPath: path.join(root, 'install.lock'), work: async () => {
    const current = await connectionStore.read();
    if (current?.status !== 'registered' || current.controllerKey !== trust.controllerKey
      || current.cellKey !== connection.cellKey || current.invitationId !== connection.invitationId) return;
    const latest = await epochFor(connectionStore, current);
    if (latest.key !== epoch.key || latest.generation !== epoch.generation) return;
    const last = (await queue.read())?.command;
    if (last?.action === 'remove') return;
    const watermark = cursor(directory, trust);
    if (x.seq <= await watermark.read()) return;
    signal?.throwIfAborted();
    validateNotice(notice, trust, Date.now());
    if (!newer(x.softwareVersion, installed) || last && (newer(last.targetVersion, x.softwareVersion)
      || last.targetVersion === x.softwareVersion && (last.version === 1
        || last.authorityKey === epoch.key && last.notice.release.seq >= x.seq))) {
      await watermark.write(x.seq);
      return;
    }
    // Keep an unexpired intent stable during the supervisor's download.
    // Rotate it before expiry so the next attempt has a fresh proof.
    if (last?.version === 2 && last.authorityKey === epoch.key && last.targetVersion === x.softwareVersion
      && last.notice.release.host === x.host && last.notice.release.port === x.port
      && last.notice.release.transport === x.transport && last.notice.release.expiresAt > Date.now() + 15 * 60000) {
      await watermark.write(x.seq);
      return;
    }
    const identity = await identityStore.load('cell');
    if (identity.publicKey !== current.cellKey) throw new Error('Registered Cell identity changed');
    const command = releaseUpdate(notice, current.cellKey);
    signal?.throwIfAborted();
    await queue.write(sign({ version: 1, command }, identity.privateKey, 'network-maintenance-host/v1'));
    await watermark.write(x.seq);
    return command;
  } });
}

function releaseProbe(options, check = checkRelease, now = Date.now) {
  let active, task, failures = 0, next = 0, closed = false;
  return {
    report(status) {
      if (closed || status.state === 'polling') return;
      if (status.state !== 'degraded' || status.failureStage !== 'control') {
        failures = 0;
        active?.abort();
        return;
      }
      if (++failures < 3 || active || now() < next) return;
      next = now() + 5 * 60000;
      active = new AbortController();
      task = check({ ...options, signal: active.signal }).catch(() => null)
        .finally(() => { active = null; });
      return task;
    },
    async close() { closed = true; active?.abort(); await task; }
  };
}

module.exports = { publishRelease, startReleasePublisher, checkRelease, releaseProbe };
