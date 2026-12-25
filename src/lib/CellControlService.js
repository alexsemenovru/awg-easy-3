'use strict';
const net = require('node:net');
const { recoveryStoreFor, authorityFor } = require('./CellControlAuthority');
const { requireOwnedTunnelAddress } = require('./CellOwnedTunnel');
const { verifyControl, signControl, signControlReply, signAuthorityReply } = require('./CellControlProtocol');
const { verifyBackupGrant } = require('./BackupRecovery');
const { exchangeOverTunnel, listenControlOnTunnel } = require('./CellTunnelControlTransport');
const { verifySettings } = require('./CellSettings');
const { acknowledgeApplied } = require('./CellSettingsAck');
const { validateCellUserDescriptor } = require('./CellUserDescriptor');
const { validateDataKeyAnnouncement } = require('./CellDataKeyStore');
const { validatePublicDataOffer } = require('./CellDataOfferStore');
const { verifyRoutingRevision } = require('./CellRoutingRevision');

class CellControlService {
  constructor({ identityStore, enrollmentStore, bootstrapStore, publisherForCell, descriptorForCell,
    dataKeyForCell, dataOfferForCell, routingForCell, observedForCell, backupForCell, recoveryForCell, maintenanceForCell,
    authorityIdentity = async () => null, serializeOperation = work => work(),
    monotonicNow = () => performance.now() }) {
    if (enrollmentStore && bootstrapStore) {
      throw new TypeError('Control service cannot mix legacy and AWG cell enrollment');
    }
    this.identityStore = identityStore;
    this.enrollmentStore = enrollmentStore;
    this.bootstrapStore = bootstrapStore;
    this.publisherForCell = publisherForCell;
    this.descriptorForCell = descriptorForCell;
    this.dataKeyForCell = dataKeyForCell;
    this.dataOfferForCell = dataOfferForCell;
    this.routingForCell = routingForCell;
    this.observedForCell = observedForCell;
    this.backupForCell = backupForCell;
    this.recoveryForCell = recoveryForCell;
    this.maintenanceForCell = maintenanceForCell;
    this.authorityIdentity = authorityIdentity;
    this.serializeOperation = serializeOperation;
    this.inFlight = 0;
    this.monotonicNow = monotonicNow;
    this.tokens = 16;
    this.lastRefill = monotonicNow();
    this.peerBudgets = new Map();
  }

  async handle(bytes, context) {
    const now = this.monotonicNow();
    if (!Number.isFinite(now)) return { ok: false, error: 'control_busy' };
    // The owned AWG listener supplies the real socket source; AWG AllowedIPs
    // bind that address to its peer. A Cell cannot burn another Cell's budget
    // by putting its public key in an unverified request. Keep the old shared
    // bucket only for callers without authenticated tunnel-source context.
    let budget = this;
    if (context !== undefined) {
      const source = context?.remoteAddress;
      if (!net.isIP(source || '')) return { ok: false, error: 'control_unavailable' };
      budget = this.peerBudgets.get(source);
      if (!budget) {
        for (const [key, prior] of this.peerBudgets) {
          if (now - prior.lastRefill >= 60000) this.peerBudgets.delete(key);
        }
        if (this.peerBudgets.size >= 256) return { ok: false, error: 'control_busy' };
        budget = { tokens: 16, lastRefill: now };
        this.peerBudgets.set(source, budget);
      }
    }
    budget.tokens = Math.min(16, budget.tokens + Math.max(0, now - budget.lastRefill) / 1000);
    budget.lastRefill = Math.max(now, budget.lastRefill);
    if (this.inFlight >= 4 || budget.tokens < 1) return { ok: false, error: 'control_busy' };
    budget.tokens--;
    this.inFlight++;
    try {
      return await this.serializeOperation(() => this.respond(bytes));
    } catch { return { ok: false, error: 'control_unavailable' }; }
    finally { this.inFlight--; }
  }

  async reply(reply, privateKey) {
    const signed = signControlReply(reply, privateKey);
    const authority = await this.authorityIdentity();
    return authority ? signAuthorityReply(signed, authority.privateKey) : signed;
  }

  async respond(bytes) {
    const controller = await this.identityStore.load('controller');
    const request = verifyControl(bytes, controller.publicKey);
    const enrollment = await (this.bootstrapStore || this.enrollmentStore).read();
    const allowed = this.bootstrapStore
      ? enrollment.version === 2 && enrollment.invitations.some(item =>
        item.status === 'consumed' && item.phase === 'closed'
        && item.cellKey === request.cellKey && item.awgPublicKey && item.awgPresharedKey)
      : enrollment.invitations.some(item => item.status === 'consumed'
        && item.cellKey === request.cellKey);
    if (!allowed) {
      throw new Error('Unknown cell');
    }
    const authority = await this.authorityIdentity();
    if (request.action !== 'recover' && (request.authorityKey ?? null) !== (authority?.publicKey ?? null)) {
      throw new Error('Control request belongs to another live authority');
    }
    if (request.action === 'recover') {
      if (!this.bootstrapStore) throw new Error('Backup recovery unavailable');
      const recovery = this.recoveryForCell
        ? await this.recoveryForCell(request.cellKey, request.payload) : null;
      // This one envelope is verified by the pinned historical identity first,
      // then by the Cell's separate recovery grant and fresh local challenge.
      // It cannot authorize a settings/routing reply without the live authority.
      return signControlReply({ ok: true, requestId: request.requestId, recovery }, controller.privateKey);
    }
    if (request.action === 'backup') {
      if (!this.bootstrapStore) throw new Error('Backup generations unavailable');
      return this.reply({ ok: true, requestId: request.requestId,
        backup: this.backupForCell ? await this.backupForCell(request.cellKey).grant() : null }, controller.privateKey);
    }
    if (request.action === 'maintenance') {
      const { stable } = require('./CellMaintenance');
      if (!this.maintenanceForCell || !request.payload || Object.keys(request.payload).join(',') !== 'version'
        || !stable(request.payload.version)) throw new Error('Invalid maintenance poll');
      return this.reply({ ok: true, requestId: request.requestId,
        maintenance: await this.maintenanceForCell(request.cellKey).poll(request.payload.version) }, controller.privateKey);
    }
    if (request.action === 'backup-ack') {
      if (!this.bootstrapStore || !this.backupForCell) throw new Error('Backup acknowledgements unavailable');
      const ack = await this.backupForCell(request.cellKey).acknowledge(request.payload);
      return this.reply({ ok: true, requestId: request.requestId,
        applied: ack.generation }, controller.privateKey);
    }
    if (request.action === 'announce') {
      if (!this.bootstrapStore || !this.descriptorForCell) {
        throw new Error('Cell descriptor announcements unavailable');
      }
      await this.descriptorForCell(request.cellKey).update(
        validateCellUserDescriptor(request.payload));
      return this.reply({ ok: true, requestId: request.requestId,
        announced: true }, controller.privateKey);
    }
    if (request.action === 'announce-data') {
      if (!this.bootstrapStore || !this.dataKeyForCell) {
        throw new Error('Cell data key announcements unavailable');
      }
      await this.dataKeyForCell(request.cellKey).reserve(
        validateDataKeyAnnouncement(request.payload));
      return this.reply({ ok: true, requestId: request.requestId,
        announced: true }, controller.privateKey);
    }
    if (request.action === 'offer-data') {
      if (!this.bootstrapStore || !this.dataKeyForCell || !this.dataOfferForCell) {
        throw new Error('Cell data offers unavailable');
      }
      const key = await this.dataKeyForCell(request.cellKey).read();
      const offer = key ? await this.dataOfferForCell(request.cellKey)
        .publicOffer(key.publicKey) : null;
      return this.reply({ ok: true, requestId: request.requestId,
        offer }, controller.privateKey);
    }
    if (request.action === 'route') {
      if (!this.bootstrapStore || !this.routingForCell) {
        throw new Error('Cell routing revisions unavailable');
      }
      const routing = await this.routingForCell(request.cellKey).load();
      return this.reply({ ok: true, requestId: request.requestId,
        routing }, controller.privateKey);
    }
    if (request.action === 'route-ack') {
      if (!this.bootstrapStore || !this.routingForCell) {
        throw new Error('Cell routing acknowledgements unavailable');
      }
      const result = await this.routingForCell(request.cellKey).acknowledge(request.payload);
      return this.reply({ ok: true, requestId: request.requestId,
        applied: result.revision }, controller.privateKey);
    }
    const publisher = this.publisherForCell(request.cellKey);
    if (request.action === 'ack') {
      const result = await publisher.acknowledge(request.payload);
      return this.reply({ ok: true, requestId: request.requestId,
        applied: result.revision }, controller.privateKey);
    }
    if (this.observedForCell) {
      // Optional diagnostics never block settings on a full/unavailable disk.
      try {
        await this.observedForCell(request.cellKey).update(
          request.payload?.controlPath ?? null, request.issuedAt);
      } catch { /* Keep the last observation; continue authenticated settings. */ }
    }
    const state = await publisher.load();
    return this.reply({ ok: true, requestId: request.requestId,
      settings: state?.desired || null }, controller.privateKey);
  }
}

// Never accept a merely private host address: prove it belongs to our ready,
// unchanged inter-server AWG device immediately before opening the listener.
async function listenTunnelControlEndpoint({ address, port, identityStore, bootstrapStore,
  lifecycle, publisherForCell, descriptorForCell, dataKeyForCell, dataOfferForCell,
  routingForCell, observedForCell, backupForCell, recoveryForCell, maintenanceForCell, authorityIdentity, serializeOperation }) {
  if (!bootstrapStore || typeof bootstrapStore.read !== 'function') {
    throw new TypeError('AWG bootstrap store required for tunnel control');
  }
  await requireOwnedTunnelAddress({ lifecycle, address });
  return listenControlOnTunnel({ address, port,
    handler: new CellControlService({ identityStore, bootstrapStore, publisherForCell,
      descriptorForCell, dataKeyForCell, dataOfferForCell, routingForCell, observedForCell,
      backupForCell, recoveryForCell, maintenanceForCell, authorityIdentity, serializeOperation }) });
}

// One explicit sync, not a daemon. Control address supplied locally until installer
// assigns the service port; the key must remain the registered controller's key.
async function syncCellSettings({ connectionStore, identityStore, receiver, host, port,
  transport, userDescriptor, dataPublicKey, controlPath, signal, receiveMaintenance, onStage = () => {} }) {
  signal?.throwIfAborted();
  const connection = await connectionStore.read();
  if (connection?.status !== 'registered') throw new Error('Cell is not registered');
  if (connection.version !== 2) {
    throw new Error('Unsupported cell connection version');
  }
  if (transport !== 'tunnel') {
    throw new Error('AWG cell control requires the tunnel transport');
  }
  const identity = await identityStore.load('cell');
  if (identity.publicKey !== connection.cellKey) throw new Error('Cell identity changed');
  const recovery = recoveryStoreFor(connectionStore, connection);
  const recovered = (await recovery?.read())?.authority;
  if (recovered && connectionStore.pinAuthority) {
    await connectionStore.pinAuthority(recovered.proof.authorityKey, recovered.grant.generation);
  }
  let recoveryAttempted = false;
  const exchange = async (action, payload = null) => {
    signal?.throwIfAborted();
    const send = async () => {
      const authorityKey = await authorityFor(connectionStore, connection);
      const request = signControl({ controllerKey: connection.controllerKey, action, payload, authorityKey }, identity.privateKey);
      onStage('control');
      const response = await exchangeOverTunnel({ address: host, port, request,
        controllerKey: connection.controllerKey, authorityKey, signal });
      onStage('settings');
      return response;
    };
    try { return await send(); }
    catch (error) {
      signal?.throwIfAborted();
      const prior = await recovery?.read();
      if (recoveryAttempted || !prior || prior.takeover) throw error;
      recoveryAttempted = true;
      const challenge = await recovery.challenge();
      const probe = signControl({ controllerKey: connection.controllerKey,
        action: 'recover', payload: challenge }, identity.privateKey);
      const reply = await exchangeOverTunnel({ address: host, port, request: probe,
        controllerKey: connection.controllerKey, signal });
      onStage('settings');
      if (!reply.recovery) throw error;
      await recovery.consume(reply.recovery);
      if (connectionStore.pinAuthority) await connectionStore.pinAuthority(reply.recovery.authorityKey,
        reply.recovery.generation);
      return send();
    }
  };
  if (recovery) {
    const reply = await exchange('backup');
    if (reply.backup !== null) {
      verifyBackupGrant(reply.backup, connection.controllerKey);
      await recovery.accept(reply.backup);
      const ack = await recovery.acknowledgement(identity.privateKey, connection.authorityKey ?? null);
      const accepted = await exchange('backup-ack', ack);
      if (accepted.applied !== ack.generation) throw new Error('Backup acknowledgement mismatch');
    }
  }
  if (userDescriptor !== undefined) {
    if (transport !== 'tunnel') throw new Error('Cell descriptor requires AWG control');
    const announced = await exchange('announce', validateCellUserDescriptor(userDescriptor));
    if (announced.announced !== true) throw new Error('Cell descriptor acknowledgement mismatch');
  }
  if (receiveMaintenance) {
    const version = require('../package.json').version;
    const command = (await exchange('maintenance', { version })).maintenance;
    if (command !== null) {
      await receiveMaintenance(command);
      if (command.action === 'remove') return { status: 'removing' };
    }
  }
  if (dataPublicKey !== undefined) {
    if (transport !== 'tunnel') throw new Error('Cell data key requires AWG control');
    const announced = await exchange('announce-data', validateDataKeyAnnouncement({
      version: 1, publicKey: dataPublicKey }));
    if (announced.announced !== true) throw new Error('Cell data key acknowledgement mismatch');
  }
  const reply = await exchange('poll', controlPath ? { controlPath: controlPath() } : null);
  if (reply.settings === null) return { status: 'no-settings' };
  verifySettings(reply.settings, connection);
  await receiver.receive(reply.settings);
  const ack = await acknowledgeApplied(receiver, identityStore);
  const result = await exchange('ack', ack);
  if (result.applied !== ack.revision) throw new Error('Applied acknowledgement mismatch');
  return { status: 'applied', revision: ack.revision };
}

// Read-only signed offer fetch. The caller must still verify the offer against
// its own announced key and provision it under the data-path traffic guard.
async function fetchCellDataOffer({ connectionStore, identityStore, host, port, signal }) {
  signal?.throwIfAborted();
  const connection = await connectionStore.read();
  if (connection?.version !== 2 || connection.status !== 'registered') {
    throw new Error('Registered AWG Cell connection required');
  }
  const identity = await identityStore.load('cell');
  if (identity.publicKey !== connection.cellKey) throw new Error('Cell identity changed');
  const authorityKey = await authorityFor(connectionStore, connection);
  const request = signControl({ controllerKey: connection.controllerKey, authorityKey,
    action: 'offer-data' }, identity.privateKey);
  const reply = await exchangeOverTunnel({ address: host, port, request,
    controllerKey: connection.controllerKey, authorityKey, signal });
  return reply.offer === null ? null : validatePublicDataOffer(reply.offer);
}

// Read-only signed routing fetch. The caller checks local assignments and
// commits it through the guarded routing inbox before acknowledging readiness.
async function fetchCellRoutingRevision({ connectionStore, identityStore, host, port, signal }) {
  signal?.throwIfAborted();
  const connection = await connectionStore.read();
  if (connection?.version !== 2 || connection.status !== 'registered') {
    throw new Error('Registered AWG Cell connection required');
  }
  const identity = await identityStore.load('cell');
  if (identity.publicKey !== connection.cellKey) throw new Error('Cell identity changed');
  const authorityKey = await authorityFor(connectionStore, connection);
  const request = signControl({ controllerKey: connection.controllerKey, authorityKey,
    action: 'route' }, identity.privateKey);
  const reply = await exchangeOverTunnel({ address: host, port, request,
    controllerKey: connection.controllerKey, authorityKey, signal });
  if (reply.routing === null) return null;
  verifyRoutingRevision(reply.routing, { controllerKey: connection.controllerKey,
    cellKey: connection.cellKey, nodeId: connection.invitationId });
  return reply.routing;
}

async function acknowledgeCellRoutingRevision({ connectionStore, identityStore,
  routingInbox, host, port, signal }) {
  signal?.throwIfAborted();
  const connection = await connectionStore.read();
  if (connection?.version !== 2 || connection.status !== 'registered') {
    throw new Error('Registered AWG Cell connection required');
  }
  const state = await routingInbox.load();
  if (!state?.applied) throw new Error('No applied Cell routing revision');
  const identity = await identityStore.load('cell');
  if (identity.publicKey !== connection.cellKey) throw new Error('Cell identity changed');
  const { signRoutingAck } = require('./CellRoutingAck');
  const ack = signRoutingAck(state.applied, identity.privateKey);
  const authorityKey = await authorityFor(connectionStore, connection);
  const request = signControl({ controllerKey: connection.controllerKey, authorityKey,
    action: 'route-ack', payload: ack }, identity.privateKey);
  const reply = await exchangeOverTunnel({ address: host, port, request,
    controllerKey: connection.controllerKey, authorityKey, signal });
  if (reply.applied !== ack.revision) throw new Error('Routing acknowledgement mismatch');
  return { applied: ack.revision };
}

module.exports = { CellControlService,
  listenTunnelControlEndpoint, syncCellSettings, fetchCellDataOffer,
  fetchCellRoutingRevision, acknowledgeCellRoutingRevision };
