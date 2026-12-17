'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { runProcess } = require('./ProcessRunner');
const { AwgKeyManager } = require('./AwgKeyManager');
const { generateOfficialProfile } = require('./Awg3Config');
const { ControlIdentityStore } = require('./ControlIdentityStore');
const { CellAwgBootstrapStore } = require('./CellAwgBootstrapStore');
const { CellRoutingGuard } = require('./CellRoutingGuard');
const { CellAwgLifecycle } = require('./CellAwgLifecycle');
const { CellAwgTransaction } = require('./CellAwgTransaction');
const { CellNftTransaction } = require('./CellNftTransaction');
const { CellRouteTransaction } = require('./CellRouteTransaction');
const { CellAwgBootstrapProvisioner } = require('./CellAwgBootstrapProvisioner');
const { CellAwgBootstrapRuntime } = require('./CellAwgBootstrapRuntime');
const { CellAwgBootstrapCoordinator } = require('./CellAwgBootstrapCoordinator');
const { CellAwgPermanentDeployment } = require('./CellAwgPermanentDeployment');
const { CellAwgPermanentRetirementGate } = require('./CellAwgPermanentRetirementGate');
const { openPermanentControllerRuntime } = require('./CellAwgPermanentControllerRuntime');
const { joinPermanentController } = require('./CellAwgPermanentJoin');
const { prepareBootstrapDevice } = require('./CellAwgBootstrapDevice');
const { assertFreeCellHostResources } = require('./CellHostPreflight');
const { withCellInstallationLock } = require('./CellInstallationLock');
const { prepareCellInstallationStateDirectory } = require('./CellInstallationStateDirectory');
const { listenAwgRegistrationOnTunnel } = require('./CellTunnelRegistrationTransport');
const { MainBootstrapConfigStore } = require('./MainBootstrapConfigStore');
const { CellAwgPermanentRevisionStore } = require('./CellAwgPermanentRevisionStore');
const { CellSettingsPublisher } = require('./CellSettingsPublisher');
const { CellUserDescriptorStore } = require('./CellUserDescriptorStore');
const { CellObservedStatusStore } = require('./CellObservedStatusStore');
const { CellDataKeyStore } = require('./CellDataKeyStore');
const { CellDataOfferStore } = require('./CellDataOfferStore');
const { allocateCellDataLink } = require('./CellDataLinkAllocator');
const { controllerDataLinkPlan } = require('./CellDataLinkPlan');
const { stageCellDataPlan } = require('./CellDataStage');
const { listenTunnelControlEndpoint } = require('./CellControlService');
const { privateAddress } = require('./CellTunnelControlTransport');
const { validEndpointHost } = require('./CellAwgEndpointHost');
const { StateStore, validateState } = require('./StateStore');
const { addressInSubnet } = require('./AddressAllocator');
const { allocateCellInvitationAddresses } = require('./CellInvitationAddressAllocator');
const { assignedSettingsFromState, assignmentFingerprint } = require('./CellAssignedSettings');
const { assertDistinctClientSubnets } = require('./CellSubnetIsolation');
const { validateCellSettings } = require('./CellSettingsSchema');
const { CellRoutingOutbox } = require('./CellRoutingOutbox');
const { plannedCellRoutingTopology } = require('./CellProductTopology');
const { CellRoutingCoordinator } = require('./CellRoutingCoordinator');
const { CellDataActivationGroup } = require('./CellDataActivationGroup');
const { CellDockerTransit } = require('./CellDockerTransit');
const { compileCellRouting } = require('./CellRoutingPolicy');
const { verifyCellDataHandshake } = require('./CellDataHandshake');
const { verifyMainUserTunnel } = require('./MainUserTunnelVerifier');
const { verifyMainRoutingInterfaceSet } = require('./MainRoutingInterfaceVerifier');
const { GeoIpUpdater } = require('./GeoIpUpdater');
const { MainBackupStore } = require('./MainBackupStore');
const { MainBackupRecovery } = require('./MainBackupRecovery');
const { MainCellMaintenance } = require('./CellMaintenance');
const { createConfigurationBackup } = require('./ConfigurationBackup');
const { verifyMainRestoreBootstrap, retireMainRestoreBootstrap } = require('./MainRestoreBootstrap');

const validName = name => typeof name === 'string' && /^[a-zA-Z0-9_.-]{1,15}$/.test(name);
const validPort = port => Number.isSafeInteger(port) && port >= 1 && port <= 65535;

// Product Main bootstrap assembly. It deliberately does not configure the
// existing user AWG interface, change Docker, or open a listener on creation.
// Every host mutation and invitation transition is under one Linux flock.
async function openMainBootstrapInstallationHost({ stateDirectory, userStateFile, interfaceName,
  controllerAddress, registrationPort, listenPort, endpointHost,
  permanentEndpointPort, permanentControllerAddress, permanentControlPort,
  resources, dhtPort = 49033, runner = runProcess,
  keyManager = new AwgKeyManager({ runner }), preflight = assertFreeCellHostResources,
  newDataDeployment = options => new CellAwgPermanentDeployment(options),
  stageData = stageCellDataPlan,
  newRoutingCoordinator = options => new CellRoutingCoordinator(options),
  newDataActivationGroup = options => new CellDataActivationGroup(options),
  verifyMainTunnel = verifyMainUserTunnel,
  probeData = verifyCellDataHandshake,
  newGeoUpdater = options => new GeoIpUpdater(options),
  withLock = withCellInstallationLock,
  prepareStateDirectory = prepareCellInstallationStateDirectory } = {}) {
  if (typeof stateDirectory !== 'string' || !path.isAbsolute(stateDirectory)
    || (userStateFile !== undefined && (typeof userStateFile !== 'string'
      || !path.isAbsolute(userStateFile)))
    || !validName(interfaceName) || !validPort(listenPort)
    || !validPort(registrationPort) || !resources
    || !Array.isArray(resources.interfaceNames) || resources.interfaceNames.length !== 2
    || resources.interfaceNames[0] !== interfaceName
    || !resources.interfaceNames.every(validName)
    || new Set(resources.interfaceNames).size !== 2
    || !Array.isArray(resources.udpPorts) || resources.udpPorts.length !== 2
    || resources.udpPorts[0] !== listenPort
    || new Set(resources.udpPorts).size !== 2
    || !Array.isArray(resources.userInterfaceNames)
    || resources.userInterfaceNames.length !== 1
    || !validName(resources.userInterfaceNames[0])
    || resources.interfaceNames.includes(resources.userInterfaceNames[0])
    || !Array.isArray(resources.userUdpPorts)
    || resources.userUdpPorts.length !== 1
    || !validPort(resources.userUdpPorts[0])
    || resources.udpPorts.includes(resources.userUdpPorts[0])
    || !Array.isArray(resources.nftTables)
    || !['awg_easy_3_bootstrap', 'awg_easy_3_bootstrap_guard',
      'awg_easy_3_control', 'awg_easy_3_control_guard']
      .every(name => resources.nftTables.includes(name))
    || typeof runner !== 'function' || typeof preflight !== 'function'
    || typeof newDataDeployment !== 'function' || typeof stageData !== 'function'
    || typeof newRoutingCoordinator !== 'function'
    || typeof newDataActivationGroup !== 'function'
    || typeof verifyMainTunnel !== 'function' || typeof probeData !== 'function'
    || typeof newGeoUpdater !== 'function'
    || typeof withLock !== 'function' || typeof prepareStateDirectory !== 'function') {
    throw new TypeError('Complete Main bootstrap installation reservation required');
  }
  // Validate all descriptor and address inputs before reserving a directory.
  if (!privateAddress(controllerAddress) || controllerAddress.startsWith('127.')
    || controllerAddress === '::1' || !validEndpointHost(endpointHost)
    || !validPort(permanentEndpointPort) || !validPort(permanentControlPort)
    || registrationPort === permanentControlPort
    || !privateAddress(permanentControllerAddress)
    || permanentControllerAddress.startsWith('127.')
    || permanentControllerAddress === '::1'
    || permanentEndpointPort !== resources.udpPorts[1]
    || permanentControllerAddress === controllerAddress
    || permanentEndpointPort === listenPort
    || typeof keyManager.generateKeyPair !== 'function'
    || typeof keyManager.derivePublicKey !== 'function') {
    throw new TypeError('Invalid Main bootstrap endpoint or key manager');
  }
  // A sidecar on a real Main installation must reserve the values from the
  // persisted panel, not merely trust its own environment. Check before any
  // state directory or host resource is created; fail closed on a mismatch.
  if (userStateFile !== undefined) {
    const userState = await new StateStore(userStateFile).load();
    if (!userState || userState.server.interfaceName !== resources.userInterfaceNames[0]
      || userState.server.listenPort !== resources.userUdpPorts[0]
      || userState.server.panelPort === registrationPort
      || userState.server.panelPort === permanentControlPort
      || [controllerAddress, permanentControllerAddress].some(address =>
        addressInSubnet(address, userState.server.ipv4Subnet)
        || userState.server.ipv6Subnet
          && addressInSubnet(address, userState.server.ipv6Subnet))) {
      throw new Error('Main user panel state does not match the Cell resource reservation');
    }
  }
  // The descriptor's key and profile are supplied by the persisted Main
  // config at invitation time, not accepted as a second independent secret.
  const file = name => path.join(stateDirectory, name);
  const bootstrapFile = name => file(path.join('bootstrap', name));
  const configStore = new MainBootstrapConfigStore(file('config.json'));
  const identityStore = new ControlIdentityStore(file('identity.json'));
  const bootstrapStore = new CellAwgBootstrapStore(file('bootstrap.json'));
  const guard = new CellRoutingGuard({ journalPath: bootstrapFile('guard.json'),
    table: 'awg_easy_3_bootstrap_guard', runner });
  const activateGuard = () => guard.protect([interfaceName]);
  const lifecycle = new CellAwgLifecycle({ journalPath: bootstrapFile('lifecycle.json'),
    activateGuard, runner });
  const awg = new CellAwgTransaction({ journalPath: bootstrapFile('awg.json'),
    activateGuard, runner });
  const firewall = new CellNftTransaction({ journalPath: bootstrapFile('firewall.json'),
    activateGuard, table: 'awg_easy_3_bootstrap', runner });
  const routes = new CellRouteTransaction({ journalPath: bootstrapFile('routes.json'),
    activateGuard, runner });
  const bootstrap = { guard, lifecycle, awg, firewall, routes };
  const provisioner = new CellAwgBootstrapProvisioner({ ...bootstrap, store: bootstrapStore,
    interfaceName, controllerAddress, registrationPort });
  const deployment = new CellAwgPermanentDeployment({ stateDirectory: file('permanent'), runner });
  const gate = new CellAwgPermanentRetirementGate({ deployment, keyManager });
  const lockPath = file('install.lock');
  const locked = work => withLock({ lockPath, work });
  const backupStore = async () => new MainBackupStore(file('backup-state.json'),
    (await identityStore.load('controller')).publicKey);
  const backupForCell = cellKey => ({
    grant: async () => (await backupStore()).grant(cellKey),
    acknowledge: async ack => (await backupStore()).acknowledge(cellKey, ack,
      (await authorityIdentity())?.publicKey ?? null),
  });
  const authorityIdentity = async () => {
    try { return await new ControlIdentityStore(file('authority.json')).load('controller'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  const maintenance = async cellKey => new MainCellMaintenance(
    file(path.join('cell-maintenance', `${crypto.createHash('sha256').update(cellKey).digest('hex')}.json`)),
    { controller: await identityStore.load('controller'), cellKey, authority: authorityIdentity, endpointHost, port: dhtPort });
  const maintenanceForCell = cellKey => ({ poll: async version => (await maintenance(cellKey)).poll(version) });
  const recoveryForCell = async (cellKey, challenge) => {
    const controller = await identityStore.load('controller');
    return new MainBackupRecovery(file('restore-recovery.json'), controller.publicKey).proof({
      cellKey, challenge, grant: await (await backupStore()).grant(cellKey),
      authority: await authorityIdentity(), endpointHost });
  };
  const publisherForCell = cellKey => new CellSettingsPublisher(
    file(path.join('cell-settings', `${crypto.createHash('sha256').update(cellKey).digest('hex')}.json`)),
    identityStore, cellKey);
  const descriptorForCell = cellKey => new CellUserDescriptorStore(
    file(path.join('cell-descriptors', `${crypto.createHash('sha256').update(cellKey).digest('hex')}.json`)));
  const observedForCell = cellKey => new CellObservedStatusStore(
    file(path.join('cell-observed', `${crypto.createHash('sha256').update(cellKey).digest('hex')}.json`)));
  const dataKeyForCell = cellKey => new CellDataKeyStore(
    file(path.join('cell-data-keys', `${crypto.createHash('sha256').update(cellKey).digest('hex')}.json`)));
  const dataOfferForCell = cellKey => new CellDataOfferStore(
    file(path.join('cell-data-offers', `${crypto.createHash('sha256').update(cellKey).digest('hex')}.json`)),
    keyManager);
  const routingOutboxForRecord = record => new CellRoutingOutbox(
    file(path.join('cell-routing', `${crypto.createHash('sha256').update(record.cellKey).digest('hex')}.json`)),
    { identityStore, cellKey: record.cellKey, nodeId: record.id });
  const routingForCell = cellKey => ({ load: async () => {
    const record = (await bootstrapStore.read()).invitations.find(item =>
      item.cellKey === cellKey && item.status === 'consumed' && item.phase === 'closed');
    return record ? routingOutboxForRecord(record).load() : null;
  }, acknowledge: async ack => {
    const record = (await bootstrapStore.read()).invitations.find(item =>
      item.cellKey === cellKey && item.status === 'consumed' && item.phase === 'closed');
    if (!record) throw new Error('Unknown Cell routing recipient');
    return routingOutboxForRecord(record).acknowledge(ack);
  } });
  let activeRoutingFingerprint = null;
  let geoCache = null;
  async function routingGeoDatabase() {
    const directory = path.join(path.dirname(userStateFile), 'geoip');
    let signature;
    try {
      const stat = await fs.stat(path.join(directory, 'current.db'), { bigint: true });
      signature = `${stat.ino}:${stat.size}:${stat.mtimeNs}`;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      geoCache = null;
      return {};
    }
    if (geoCache?.signature === signature) return geoCache.database;
    const geo = newGeoUpdater({ directory });
    await geo.load();
    if (!geo.current?.database) return {};
    geoCache = { signature, database: geo.current.database };
    return geoCache.database;
  }

  async function registeredRecord(invitationId) {
    if (typeof invitationId !== 'string' || !/^[a-f0-9]{32}$/.test(invitationId)) {
      throw new TypeError('Registered invitation identifier required');
    }
    const record = (await bootstrapStore.read()).invitations.find(item => item.id === invitationId);
    if (!record || record.status !== 'consumed' || record.phase !== 'closed'
      || !record.cellKey || !record.awgPublicKey) {
      throw new Error('Registered and permanently joined Cell required');
    }
    return record;
  }

  async function verifiedConfig() {
    const config = await configStore.read();
    if (!config || await keyManager.derivePublicKey(config.privateKey) !== config.publicKey) {
      throw new Error('Missing or mismatched Main bootstrap identity');
    }
    return config;
  }
  async function coordinator(config, verificationGate = gate) {
    const runtime = new CellAwgBootstrapRuntime({ ...bootstrap, store: bootstrapStore,
      interfaceName, privateKey: config.privateKey, listenPort, controllerAddress,
      registrationPort, profile: config.profile,
      verifyPermanent: record => verificationGate.verifyController(record) });
    return { runtime, coordinator: new CellAwgBootstrapCoordinator({ store: bootstrapStore,
      runtime }) };
  }
  async function dataPathFor(record) {
    const key = record.cellKey ?? record.retiredCellKey;
    const offer = await dataOfferForCell(key).read();
    if (!offer) return null;
    const expected = await controllerDataLinkPlan({ storedOffer: offer, slot: offer.descriptor.slot, keyManager });
    const directory = file(path.join('data-links', crypto.createHash('sha256').update(key).digest('hex')));
    const data = newDataDeployment({ stateDirectory: directory, runner,
      policyTable: expected.policyTable, guardTable: expected.guardTable, retainGuard: true });
    const plan = await data.store.read();
    if (!plan) return null;
    return { record, offer, path: data.buildPath({ stateDirectory: directory, plan, runner,
      policyTable: expected.policyTable, guardTable: expected.guardTable, retainGuard: true }) };
  }
  async function retiredInterfaces(names) {
    const records = (await bootstrapStore.read()).invitations.filter(record => record.retiredCellKey);
    const paths = (await Promise.all(records.map(dataPathFor))).filter(Boolean);
    return (await Promise.all(names.map(async name => {
      const owned = paths.find(row => row.path.interfaceName === name)?.path;
      return !!owned && (await owned.lifecycle.load()).phase === 'empty' && !await owned.lifecycle.link(name);
    }))).every(Boolean);
  }
  async function finalizeCellRemoval(record) {
    if (!userStateFile) throw new Error('Panel state required for Cell removal');
    const storedState = await new StateStore(userStateFile).load();
    const state = storedState && validateState({ ...storedState, version: 4 });
    if (!state || state.clients.some(client => client.enabled
      && (client.entryCellId === record.id || client.exitNodeId === record.id || client.geoRoute?.exitNodeId === record.id))) {
      throw new Error('Affected profiles must be disabled by the panel before Cell removal');
    }
    const cellKey = record.cellKey ?? record.retiredCellKey;
    const job = await (await maintenance(cellKey)).read();
    if (job.command?.action !== 'remove' || (!job.receipt && !job.localRevocation)) throw new Error('Verified Cell removal receipt required');
    const all = (await bootstrapStore.read()).invitations;
    const owned = (await Promise.all(all.filter(row => row.status === 'consumed').map(dataPathFor))).filter(Boolean);
    const target = owned.find(row => row.record.id === record.id) ?? await dataPathFor(record);
    const routing = newRoutingCoordinator({ directory: file('routing-runtime'), runner,
      verifyInterfaces: names => verifyMainRoutingInterfaceSet({ names,
        userInterface: state.server.interfaceName, links: owned,
        verifyUser: () => verifyMainTunnel(state, { runner }) }), verifyRetiredInterfaces: retiredInterfaces });
    if (record.status === 'consumed') {
      await routing.retireForRebuild(async names => {
        if (!await verifyMainTunnel(state, { runner })) return false;
        for (const name of names.filter(name => name !== state.server.interfaceName)) {
          const row = owned.find(row => row.path.interfaceName === name);
          if (row && await row.path.verifyOwned()) continue;
          if (target?.path.interfaceName === name && !await target.path.lifecycle.link(name)) continue;
          if (!await retiredInterfaces([name])) return false;
        }
        return true;
      }, [state.server.interfaceName, ...(target ? [target.path.interfaceName] : [])]);
      const control = await openPermanentControllerRuntime({ stateDirectory: file('permanent'), deployment, keyManager });
      const revision = await control.revisionStore.read();
      if (revision.pending) await control.expansionRuntime.resume();
      const current = (await control.revisionStore.read()).committed ?? await deployment.store.read();
      const { normalizeAwgConfig } = require('./CellAwgSnapshot');
      if (normalizeAwgConfig(current.spec.owner.config).peers.some(peer => peer.publickey === record.awgPublicKey)) {
        const next = await require('./CellAwgPermanentRemovalPlan').permanentControllerRemovalPlan({ currentPlan: current, record, keyManager });
        await control.expansionRuntime.prepare(next);
      }
      if (target) {
        await target.path.remove();
        await new CellDockerTransit({ runner }).remove([target.path.interfaceName]);
      }
      await bootstrapStore.completeCellRemoval(record.id, cellKey);
    }
    const remaining = all.filter(row => row.status === 'consumed' && row.id !== record.id);
    const inventory = [];
    for (const row of remaining) {
      const descriptor = await descriptorForCell(row.cellKey).read();
      if (!descriptor) continue;
      inventory.push({ id: row.id, descriptor, link: owned.find(link => link.record.id === row.id) });
    }
    const links = inventory.map(row => row.link).filter(Boolean);
    const topology = plannedCellRoutingTopology({ state, cells: inventory.map(row => ({ id: row.id, descriptor: row.descriptor })),
      plannedLinks: links.map(row => ({ cellId: row.record.id, ipv4: true, ipv6: Boolean(row.offer.descriptor.cellAddress6) })) });
    const panel = { address4: state.server.address4, ...(state.server.address6 ? { address6: state.server.address6 } : {}), port: state.server.panelPort };
    const compiled = compileCellRouting({ topology, nodeId: 'main', geoDatabase: await routingGeoDatabase(),
      context: { clientInterface: state.server.interfaceName, wanInterface: state.server.wanInterface, egressIpv4: state.server.egressIpv4,
        nat66: state.server.ipv6Mode === 'nat66', panel, links: Object.fromEntries(links.map(row => [row.record.id, {
          interfaceName: row.path.interfaceName, table: 52000 + row.offer.descriptor.slot,
          priority: 20000 + row.offer.descriptor.slot }])) } });
    const nextRouting = newRoutingCoordinator({ directory: file('routing-runtime'), runner,
      verifyRetiredInterfaces: retiredInterfaces, verifyInterfaces: names => verifyMainRoutingInterfaceSet({ names,
        userInterface: state.server.interfaceName, links, verifyUser: () => verifyMainTunnel(state, { runner }) }) });
    const spec = { version: 1, interfaces: [state.server.interfaceName, ...links.map(row => row.path.interfaceName)],
      commands: compiled.commands, nftSnapshot: compiled.nftSnapshot };
    await nextRouting.recover(); await nextRouting.apply(spec, { retainGuard: true });
    await new CellDockerTransit({ runner }).ensure(spec.interfaces);
    await nextRouting.releaseCommitted();
    activeRoutingFingerprint = crypto.createHash('sha256').update(JSON.stringify(spec)).digest('hex');
  }
  // A stale browser must never turn a cancellation into a registered Cell removal.
  // Registration and maintenance use the same installation lock.
  async function cancelPending(record) {
    if (!record || !(record.status === 'pending' && record.phase === 'ready'
      || record.status === 'revoked' && record.phase === 'closing')) {
      throw new Error('Cell invitation is no longer pending');
    }
    const { coordinator: flow } = await coordinator(await verifiedConfig());
    await flow.close(record.id, { revoke: true });
    return { cancelled: true };
  }
  async function issueLocked({ cellAddress, permanentCellAddress }) {
    const config = await verifiedConfig();
    const identity = await identityStore.load('controller');
    const { runtime, coordinator: flow } = await coordinator(config);
    if (!await runtime.verifyCurrent()) throw new Error('Main bootstrap path is not verified');
    return flow.issue({ controllerKey: identity.publicKey, endpointHost,
      endpointPort: listenPort, registrationPort, controllerAddress, cellAddress,
      serverPublicKey: config.publicKey, profile: config.profile,
      permanentDescriptor: { version: 1, endpointHost,
        endpointPort: permanentEndpointPort,
        controllerAddress: permanentControllerAddress,
        cellAddress: permanentCellAddress, controlPort: permanentControlPort,
        serverPublicKey: config.publicKey, profile: config.profile } });
  }
  await prepareStateDirectory(stateDirectory);
  return Object.freeze({ bootstrapStore, identityStore, configStore, bootstrap, deployment,
    cancelInvitation: id => locked(async () => {
      const record = (await bootstrapStore.read()).invitations.find(item => item.id === id);
      return cancelPending(record);
    }),
    removeCell: id => locked(async () => {
      const record = await registeredRecord(id);
      const state = userStateFile ? await new StateStore(userStateFile).load() : null;
      const affected = state?.clients.filter(client => client.entryCellId === id || client.exitNodeId === id || client.geoRoute?.exitNodeId === id).length ?? 0;
      if (state?.clients.some(client => client.enabled && (client.entryCellId === id || client.exitNodeId === id || client.geoRoute?.exitNodeId === id))) {
        throw new Error('Affected profiles must be disabled before Cell removal');
      }
      await (await maintenance(record.cellKey)).remove();
      return { queued: true, affectedClients: affected };
    }),
    revokeCell: id => locked(async () => {
      const record = await registeredRecord(id);
      const store = await maintenance(record.cellKey);
      await store.revokeLocally();
      await finalizeCellRemoval(record);
      await store.finishRemoval();
      return { revoked: true };
    }),
    acceptMaintenanceReceipt: receipt => locked(async () => {
      const record = (await bootstrapStore.read()).invitations.find(item => (item.cellKey ?? item.retiredCellKey) === receipt?.cellKey);
      if (!record) throw new Error('Unknown maintenance Cell');
      const store = await maintenance(record.cellKey ?? record.retiredCellKey);
      const state = await store.read();
      if (receipt.action !== 'remove') throw new Error('Invalid terminal maintenance receipt');
      await store.accept(receipt);
      if (!state.finalized) { await finalizeCellRemoval(record); await store.finishRemoval(); }
      return require('./CellMaintenance').receiptAckFor(state.command, await identityStore.load('controller'));
    }),
    resumeMaintenance: () => locked(async () => {
      const records = (await bootstrapStore.read()).invitations;
      for (const record of records) {
        const key = record.cellKey ?? record.retiredCellKey;
        if (!key) continue;
        const store = await maintenance(key), state = await store.read();
        if (state.command?.action === 'remove' && (state.receipt || state.localRevocation) && !state.finalized) {
          await finalizeCellRemoval(record); await store.finishRemoval();
        }
      }
      // Reclaim one temporary peer per cycle even when the Main never restarts.
      const expired = records.find(item => item.status === 'revoked' && item.phase === 'closing'
        || item.status === 'pending' && item.phase === 'ready' && item.expiresAt <= Date.now());
      if (expired) await cancelPending(expired);
    }),
    // The panel holds its shared state-writer queue until this call returns.
    // Control/registration and reconciliation share the installation flock.
    createBackup: () => locked(async () => {
      if (!userStateFile) throw new Error('Main user state required for backup');
      for (const record of (await bootstrapStore.read()).invitations) {
        if (!record.cellKey) continue;
        const job = await (await maintenance(record.cellKey)).read();
        if (job.command?.action === 'remove' && !job.finalized) throw new Error('Complete pending Cell removal before creating a backup');
      }
      await verifiedConfig();
      const enrollment = await bootstrapStore.read();
      // Pre-1.0.2 installations without any invitations had no registry file.
      // Backups require an explicit empty registry. Never replace a lost
      // registry when the permanent AWG journal still records enrollment.
      if (!enrollment.invitations.length) {
        if (await deployment.store.read()) throw new Error('Missing Cell enrollment history');
        try { await fs.lstat(bootstrapStore.filePath); }
        catch (error) {
          if (error.code !== 'ENOENT') throw error;
          await bootstrapStore.write(enrollment);
        }
      }
      const identity = await identityStore.load('controller');
      const recovery = await new MainBackupRecovery(file('restore-recovery.json'), identity.publicKey).journal.read();
      if (recovery) {
        const current = await (await backupStore()).read();
        const authority = await authorityIdentity();
        if (!current || !authority || current.grant.generation === recovery.grant.generation
          && current.recipients.some(key => enrollment.invitations.some(row => row.retiredCellKey === key) === false
            && !current.acks.some(ack => ack.cellKey === key
            && ack.authorityKey === authority.publicKey))) {
          throw new Error('Wait for Cell recovery confirmations before creating a new backup');
        }
      }
      return createConfigurationBackup({ panelDirectory: path.dirname(userStateFile),
        mainDirectory: stateDirectory, outputDirectory: file('backups'),
        identity, generationStore: new MainBackupStore(file('backup-state.json'), identity.publicKey),
        recipients: enrollment.invitations.filter(record => record.status === 'consumed'
          && record.phase === 'closed').map(record => record.cellKey),
        withQuiesced: work => work() });
    }),
    isPristine: async () => {
      const [config, life, records, permanent, guardState] = await Promise.all([
        configStore.read(), lifecycle.load(), bootstrapStore.read(),
        deployment.store.read(), guard.load(),
      ]);
      return config === null && life.phase === 'empty'
        && records.invitations.length === 0 && permanent === null
        && guardState.interfaces.length === 0 && guardState.pending === null;
    },
    parkIfIdle: () => locked(async () => {
      const records = (await bootstrapStore.read()).invitations;
      if (records.some(row => row.status !== 'revoked' || row.phase !== 'closed')) return false;
      await identityStore.load('controller');
      await verifiedConfig();
      for (const row of records) {
        if (row.retiredCellKey && !(await (await maintenance(row.retiredCellKey)).read()).finalized) return false;
      }
      const life = await lifecycle.load();
      if (life.phase !== 'ready' && life.phase !== 'empty') return false;
      const base = await deployment.store.read();
      if (base) {
        const revision = await new CellAwgPermanentRevisionStore(
          file(path.join('permanent', 'revision.json')), base).read();
        const plan = revision.committed ?? base;
        if (revision.pending || require('./CellAwgSnapshot').normalizeAwgConfig(plan.spec.owner.config).peers.length) return false;
        const current = deployment.buildPath({ stateDirectory: deployment.stateDirectory, plan, runner });
        await current.lifecycle.suspendEmpty(resources.interfaceNames[1]);
      }
      await lifecycle.suspendEmpty(interfaceName);
      return true;
    }),
    initialize: ({ deferNetwork = false } = {}) => locked(async () => {
      if ((await lifecycle.load()).phase !== 'empty' || await configStore.read()
        || (await bootstrapStore.read()).invitations.length
        || await deployment.store.read()) {
        throw new Error('Existing Main bootstrap state requires resume');
      }
      if (!deferNetwork) await preflight({ ...resources, tcpPorts: [registrationPort, permanentControlPort] });
      let identity;
      try { identity = await identityStore.load('controller'); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        identity = await identityStore.create('controller');
      }
      const keys = await keyManager.generateKeyPair();
      const profile = generateOfficialProfile();
      const config = await configStore.create({ version: 1, ...keys, profile });
      await bootstrapStore.write({ version: 2, invitations: [] });
      if (deferNetwork) return { ready: true, role: 'controller', identity: identity.publicKey };
      const spec = await prepareBootstrapDevice({ interfaceName, listenPort,
        controllerAddress, privateKey: config.privateKey, profile,
        userInterfaces: resources.userInterfaceNames,
        userUdpPorts: resources.userUdpPorts, runner });
      await provisioner.initialize(spec);
      const { runtime } = await coordinator(config);
      await runtime.recover();
      return { ready: true, role: 'controller', identity: identity.publicKey };
    }),
    resume: () => locked(async () => {
      await identityStore.load('controller');
      const config = await verifiedConfig();
      const life = await lifecycle.load();
      const records = (await bootstrapStore.read()).invitations;
      if (life.phase === 'empty') {
        if (records.length) {
          // Restore imports logical enrollment, never stale kernel journals.
          // Do not treat arbitrary lost lifecycle state as a fresh install.
          await verifyMainRestoreBootstrap({ root: stateDirectory, userStateFile, endpointHost,
            userInterface: resources.userInterfaceNames[0], userPort: resources.userUdpPorts[0],
            controlInterface: resources.interfaceNames[1], controlPort: permanentEndpointPort,
            controlAddress: permanentControllerAddress, controlTcpPort: permanentControlPort });
        }
        // An interrupted first install can have persisted the fail-closed
        // guard before the lifecycle journal. Verify that guard from its own
        // journal, then exclude only that owned table from the free scan.
        const guardState = await guard.load();
        const guarded = guardState.interfaces.length > 0 || guardState.pending !== null;
        if (guarded) {
          if (guardState.interfaces.some(name => name !== interfaceName)
            || guardState.pending?.interfaces?.some(name => name !== interfaceName)) {
            throw new Error('Unrelated Main bootstrap guard requires manual recovery');
          }
          await guard.recover();
        }
        await preflight({ ...resources,
          nftTables: guarded ? resources.nftTables.filter(name => name !== guard.table)
            : resources.nftTables,
          tcpPorts: [registrationPort, permanentControlPort] });
        const spec = await prepareBootstrapDevice({ interfaceName, listenPort,
          controllerAddress, privateKey: config.privateKey, profile: config.profile,
          userInterfaces: resources.userInterfaceNames,
          userUdpPorts: resources.userUdpPorts, runner });
        await provisioner.initialize(spec);
        if (records.length) await retireMainRestoreBootstrap(stateDirectory);
      } else if (records.every(item => item.phase === 'closed')) {
        await provisioner.recover();
      } else {
        // A reboot can remove the userspace AWG device, nft tables and routes
        // while leaving a valid ready invitation journal. Restore only the
        // explicitly owned resources under the durable bootstrap guard before
        // asking the coordinator to verify or retire any invitation.
        await guard.recover();
        await guard.protect([interfaceName]);
        await lifecycle.recover();
        const journal = await awg.load();
        if (journal.committed) await awg.recover();
        else if (journal.pending === null) {
          const owned = await lifecycle.load();
          if (owned.phase !== 'ready') throw new Error('Main AWG lifecycle not recovered');
          await awg.initialize(owned.spec.owner);
        } else throw new Error('Main AWG ownership requires manual recovery');
        await firewall.recover();
        await routes.recover();
      }
      const { runtime, coordinator: flow } = await coordinator(config);
      await flow.recover();
      await runtime.recover();
      return { ready: true, role: 'controller' };
    }),
    issue: ({ cellAddress, permanentCellAddress } = {}) => locked(() =>
      issueLocked({ cellAddress, permanentCellAddress })),
    issueAuto: () => locked(async () => issueLocked(allocateCellInvitationAddresses({
      controllerAddress, permanentControllerAddress,
      invitations: (await bootstrapStore.read()).invitations,
    }))),
    join: invitationId => locked(async () => {
      if (typeof invitationId !== 'string' || !/^[a-f0-9]{32}$/.test(invitationId)) {
        throw new TypeError('Registered invitation identifier required');
      }
      const config = await verifiedConfig();
      await identityStore.load('controller');
      const base = await deployment.store.read();
      const permanentRuntime = base
        ? await openPermanentControllerRuntime({ stateDirectory: file('permanent'),
          deployment, keyManager }) : null;
      const verificationGate = permanentRuntime?.gate || gate;
      const { coordinator: flow } = await coordinator(config, verificationGate);
      const options = { bootstrapStore, invitationId, coordinator: flow,
        interfaceName: resources.interfaceNames[1], privateKey: config.privateKey,
        keyManager };
      return permanentRuntime ? permanentRuntime.join(options)
        : joinPermanentController({ ...options, deployment, gate });
    }),
    recoverPermanentBoot: () => locked(async () => {
      if (!await deployment.store.read()) return { configured: false };
      const runtime = await openPermanentControllerRuntime({
        stateDirectory: file('permanent'), deployment, keyManager });
      return runtime.recoverBoot();
    }),
    publish: (invitationId, settings) => locked(async () => {
      const record = await registeredRecord(invitationId);
      const signed = await publisherForCell(record.cellKey).publish(settings);
      return { revision: signed.revision };
    }),
    ensureInitialSettings: invitationId => locked(async () => {
      const record = await registeredRecord(invitationId);
      const publisher = publisherForCell(record.cellKey);
      if ((await publisher.status()).desiredRevision !== null) return { created: false };
      await publisher.publish({ schema: 1, clients: [] });
      return { created: true };
    }),
    settingsStatus: async invitationId => {
      const record = await registeredRecord(invitationId);
      return publisherForCell(record.cellKey).status();
    },
    userDescriptor: async invitationId => {
      const record = await registeredRecord(invitationId);
      return descriptorForCell(record.cellKey).read();
    },
    dataPublicKey: async invitationId => {
      const record = await registeredRecord(invitationId);
      return (await dataKeyForCell(record.cellKey).read())?.publicKey ?? null;
    },
    prepareDataOffer: (invitationId, { pool4 = '10.252.0.0/23',
      pool6 = 'fd91::/112', portStart = 53000 } = {}) => locked(async () => {
      const record = await registeredRecord(invitationId);
      if (!userStateFile) throw new Error('Persisted Main panel state required for data link');
      const pinned = await dataKeyForCell(record.cellKey).read();
      const cell = await descriptorForCell(record.cellKey).read();
      if (!pinned || !cell) throw new Error('Cell data key and user endpoint must be announced');
      const state = await new StateStore(userStateFile).load();
      if (!state) throw new Error('Persisted Main panel state required for data link');
      const dualStack = Boolean(state.server.address6 && state.server.ipv6Subnet
        && cell.address6 && cell.ipv6Subnet);
      const invitations = (await bootstrapStore.read()).invitations;
      const allUserSubnets = [state.server.ipv4Subnet];
      const allUserSubnets6 = [state.server.ipv6Subnet].filter(Boolean);
      for (const other of invitations) {
        if (!other.cellKey) continue;
        const descriptor = await descriptorForCell(other.cellKey).read();
        if (descriptor) {
          allUserSubnets.push(descriptor.ipv4Subnet);
          if (descriptor.ipv6Subnet) allUserSubnets6.push(descriptor.ipv6Subnet);
        }
      }
      assertDistinctClientSubnets(allUserSubnets);
      assertDistinctClientSubnets(allUserSubnets6);
      const offerStore = dataOfferForCell(record.cellKey);
      const existing = await offerStore.publicOffer(pinned.publicKey);
      if (existing) {
        const descriptor = existing.descriptor;
        if (descriptor.endpointHost !== endpointHost
          || descriptor.controllerClientSubnet4 !== state.server.ipv4Subnet
          || descriptor.cellClientSubnet4 !== cell.ipv4Subnet
          || (descriptor.controllerClientSubnet6 ?? null)
            !== (dualStack ? state.server.ipv6Subnet : null)
          || (descriptor.cellClientSubnet6 ?? null)
            !== (dualStack ? cell.ipv6Subnet : null)) {
          throw new Error('Stored Cell data offer differs from current panel or Cell subnet');
        }
        return { created: false, offer: existing };
      }
      const usedSlots = [];
      for (const other of invitations) {
        if (!other.cellKey) continue;
        const saved = await dataOfferForCell(other.cellKey).read();
        if (!saved) continue;
        const slot = saved.descriptor.endpointPort - portStart;
        if (!Number.isSafeInteger(slot) || slot < 0 || slot >= 127) {
          throw new Error('Existing Cell data offer uses a different port allocation');
        }
        usedSlots.push(slot);
      }
      const allocation = allocateCellDataLink({ usedSlots, pool4,
        ...(dualStack ? { pool6 } : {}), portStart,
        unavailablePorts: [...resources.udpPorts, ...resources.userUdpPorts] });
      const reservedAddresses = new Set([controllerAddress, permanentControllerAddress,
        ...invitations.flatMap(item => [item.cellAddress,
          item.permanentDescriptor?.cellAddress].filter(Boolean))]);
      if ([allocation.controllerAddress4, allocation.cellAddress4].some(address =>
        reservedAddresses.has(address) || allUserSubnets.some(subnet => addressInSubnet(address, subnet)))) {
        throw new Error('Data link pool overlaps an existing AWG address or client subnet');
      }
      if (dualStack && [allocation.controllerAddress6, allocation.cellAddress6]
        .some(address => allUserSubnets6.some(subnet => addressInSubnet(address, subnet)))) {
        throw new Error('IPv6 data link pool overlaps a client subnet');
      }
      await preflight({ interfaceNames: [allocation.controllerInterfaceName],
        udpPorts: [allocation.endpointPort], nftTables: [`awg_easy_3_data_guard_${allocation.slot}`],
        runner });
      if (typeof keyManager.generatePeerKeys !== 'function') {
        throw new Error('AWG data link key generator unavailable');
      }
      const keys = await keyManager.generatePeerKeys();
      const descriptor = { version: 1, endpointHost,
        slot: allocation.slot,
        endpointPort: allocation.endpointPort,
        controllerAddress4: allocation.controllerAddress4,
        cellAddress4: allocation.cellAddress4,
        controllerPublicKey: keys.publicKey,
        controllerClientSubnet4: state.server.ipv4Subnet,
        cellClientSubnet4: cell.ipv4Subnet,
        ...(dualStack ? { controllerAddress6: allocation.controllerAddress6,
          cellAddress6: allocation.cellAddress6,
          controllerClientSubnet6: state.server.ipv6Subnet,
          cellClientSubnet6: cell.ipv6Subnet } : {}),
        profile: generateOfficialProfile() };
      await offerStore.create({ version: 1, descriptor,
        controllerPrivateKey: keys.privateKey, cellPublicKey: pinned.publicKey,
        presharedKey: keys.presharedKey });
      return { created: true, offer: await offerStore.publicOffer(pinned.publicKey) };
    }),
    stageDataLink: invitationId => locked(async () => {
      const record = await registeredRecord(invitationId);
      const storedOffer = await dataOfferForCell(record.cellKey).read();
      if (!storedOffer || !Number.isSafeInteger(storedOffer.descriptor.slot)) {
        throw new Error('Allocated Cell data offer required before staging');
      }
      const expected = await controllerDataLinkPlan({ storedOffer,
        slot: storedOffer.descriptor.slot, keyManager });
      const directory = file(path.join('data-links',
        crypto.createHash('sha256').update(record.cellKey).digest('hex')));
      const dataDeployment = newDataDeployment({ stateDirectory: directory,
        runner, policyTable: expected.policyTable,
        guardTable: expected.guardTable, retainGuard: true });
      return stageData({ deployment: dataDeployment, expected });
    }),
    entryDescriptors: async () => {
      const records = (await bootstrapStore.read()).invitations.filter(record =>
        record.status === 'consumed' && record.phase === 'closed' && record.cellKey);
      return Promise.all(records.filter(record => !record.retiredCellKey).map(async record => {
        const [descriptor, published, routeApplied] = await Promise.all([
          descriptorForCell(record.cellKey).read(), publisherForCell(record.cellKey).load(),
          routingOutboxForRecord(record).applied(),
        ]);
        const confirmed = published?.confirmed
          ? validateCellSettings(JSON.parse(published.confirmed.desired.payload)).clients : [];
        return { id: record.id, descriptor, routeApplied: routeApplied !== null,
          confirmed: Object.fromEntries(confirmed.map(client =>
            [client.id, assignmentFingerprint(client)])) };
      }));
    },
    reconcileClientAssignments: () => locked(async () => {
      if (!userStateFile) return { skipped: 'no-panel-state' };
      const state = await new StateStore(userStateFile).load();
      if (!state || state.version !== 4) return { skipped: 'no-cell-assignments' };
      const records = (await bootstrapStore.read()).invitations.filter(record =>
        record.status === 'consumed' && record.phase === 'closed' && record.cellKey);
      const inventory = await Promise.all(records.map(async record => ({ id: record.id,
        descriptor: await descriptorForCell(record.cellKey).read() })));
      const desired = assignedSettingsFromState(state, inventory);
      let published = 0;
      for (const record of records) {
        const publisher = publisherForCell(record.cellKey);
        const previous = await publisher.load();
        if (previous?.desired.payload === JSON.stringify(desired[record.id])) continue;
        await publisher.publish(desired[record.id]);
        published++;
      }
      return { published };
    }),
    reconcileRoutingViews: () => locked(async () => {
      if (!userStateFile) return { skipped: 'no-panel-state' };
      const state = await new StateStore(userStateFile).load();
      if (!state || state.version !== 4) return { skipped: 'no-cell-assignments' };
      const records = (await bootstrapStore.read()).invitations.filter(record =>
        record.status === 'consumed' && record.phase === 'closed' && record.cellKey);
      const inventory = await Promise.all(records.map(async record => ({ id: record.id,
        descriptor: await descriptorForCell(record.cellKey).read(),
        offer: await dataOfferForCell(record.cellKey).read() })));
      if (inventory.some(row => !row.descriptor)) return { skipped: 'cell-endpoint-pending' };
      const plannedLinks = inventory.filter(row => row.offer).map(row => ({
        cellId: row.id, ipv4: true,
        ipv6: Boolean(row.offer.descriptor.cellAddress6) }));
      const topology = plannedCellRoutingTopology({ state, cells: inventory.map(row => ({
        id: row.id, descriptor: row.descriptor })), plannedLinks });
      let published = 0;
      for (const record of records) {
        const outbox = routingOutboxForRecord(record);
        const previous = await outbox.load();
        const dataOffer = inventory.find(row => row.id === record.id)?.offer;
        const next = await outbox.publish(topology, { panel: {
          address4: state.server.address4,
          ...(state.server.address6 && dataOffer?.descriptor.cellAddress6
            ? { address6: state.server.address6 } : {}),
          port: state.server.panelPort } });
        if (previous?.revision !== next.revision) published++;
      }
      return { published };
    }),
    activateDataRouting: () => locked(async () => {
      if (!userStateFile) return { skipped: 'no-panel-state' };
      const state = await new StateStore(userStateFile).load();
      if (!state || state.version !== 4) return { skipped: 'no-cell-assignments' };
      const records = (await bootstrapStore.read()).invitations.filter(record =>
        record.status === 'consumed' && record.phase === 'closed' && record.cellKey);
      if (!records.length) return { skipped: 'no-cells' };
      const inventory = await Promise.all(records.map(async record => ({ record,
        descriptor: await descriptorForCell(record.cellKey).read(),
        offer: await dataOfferForCell(record.cellKey).read() })));
      if (inventory.some(row => !row.descriptor || !row.offer)) {
        return { skipped: 'data-link-pending' };
      }
      const topology = plannedCellRoutingTopology({ state,
        cells: inventory.map(row => ({ id: row.record.id, descriptor: row.descriptor })),
        plannedLinks: inventory.map(row => ({ cellId: row.record.id, ipv4: true,
          ipv6: Boolean(row.offer.descriptor.cellAddress6) })) });
      const links = [];
      for (const row of inventory) {
        const slot = row.offer.descriptor.slot;
        const expected = await controllerDataLinkPlan({ storedOffer: row.offer,
          slot, keyManager });
        const directory = file(path.join('data-links',
          crypto.createHash('sha256').update(row.record.cellKey).digest('hex')));
        const dataDeployment = newDataDeployment({ stateDirectory: directory,
          runner, policyTable: expected.policyTable,
          guardTable: expected.guardTable, retainGuard: true });
        if (!await dataDeployment.store.read()) return { skipped: 'data-link-not-staged' };
        links.push({ cellId: row.record.id, offer: row.offer, expected,
          deployment: dataDeployment,
          path: dataDeployment.buildPath({ stateDirectory: directory,
            plan: await dataDeployment.store.read(), runner,
            policyTable: expected.policyTable, guardTable: expected.guardTable,
            retainGuard: true }) });
      }
      const geoDatabase = await routingGeoDatabase();
      const panel = { address4: state.server.address4,
        ...(state.server.address6 ? { address6: state.server.address6 } : {}),
        port: state.server.panelPort };
      const policy = compileCellRouting({ topology, nodeId: 'main',
        context: { clientInterface: state.server.interfaceName,
          wanInterface: state.server.wanInterface, egressIpv4: state.server.egressIpv4,
          nat66: state.server.ipv6Mode === 'nat66', panel,
          links: Object.fromEntries(links.map(link => [link.cellId, {
            interfaceName: link.path.interfaceName,
            table: 52000 + link.offer.descriptor.slot,
            priority: 20000 + link.offer.descriptor.slot }])) },
        geoDatabase });
      const spec = { version: 1,
        interfaces: [state.server.interfaceName, ...links.map(link => link.path.interfaceName)],
        commands: policy.commands, nftSnapshot: policy.nftSnapshot };
      const routing = newRoutingCoordinator({
        directory: file('routing-runtime'), runner, allowExpansion: true,
        verifyRetiredInterfaces: retiredInterfaces,
        verifyInterfaces: names => verifyMainRoutingInterfaceSet({ names,
          userInterface: state.server.interfaceName, links,
          verifyUser: () => verifyMainTunnel(state, { runner }) }),
      });
      const handshake = async interfaceName => {
        const link = links.find(row => row.path.interfaceName === interfaceName);
        return Boolean(link) && probeData({ interfaceName,
          peerPublicKey: link.offer.cellPublicKey, runner });
      };
      const fingerprint = crypto.createHash('sha256').update(JSON.stringify(spec)).digest('hex');
      const live = await Promise.all(links.map(link => handshake(link.path.interfaceName)));
      if (activeRoutingFingerprint === fingerprint
        && await routing.verifyOperational(spec)
        && (await Promise.all(links.map(link => link.path.verifyOperational()))).every(Boolean)) {
        return { ready: live.every(Boolean), links: links.length, unchanged: true };
      }
      if (!live.every(Boolean)) return { skipped: 'data-handshake-pending' };
      for (const link of links) await stageData({ deployment: link.deployment,
        expected: link.expected });
      const activation = newDataActivationGroup({ dataPaths: links.map(link => link.path),
        routing, verifyDataLink: handshake,
        beforeRelease: names => new CellDockerTransit({ runner }).ensure(names) });
      const result = await activation.activate(spec);
      activeRoutingFingerprint = fingerprint;
      return result;
    }),
    cells: async () => {
      await identityStore.load('controller');
      const records = (await bootstrapStore.read()).invitations;
      return Promise.all(records.filter(record => !record.retiredCellKey).map(async record => {
        const publicRecord = { id: record.id, status: record.status,
          phase: record.phase, createdAt: record.createdAt };
        if (record.status === 'consumed' && record.phase === 'closed') {
          publicRecord.settings = await publisherForCell(record.cellKey).status();
          const observed = await observedForCell(record.cellKey).read().catch(() => null);
          if (observed) publicRecord.control = { path: observed.controlPath, receivedAt: observed.receivedAt };
          publicRecord.backup = await (await backupStore()).status(record.cellKey);
          publicRecord.maintenance = await (await maintenance(record.cellKey)).status();
        }
        return publicRecord;
      }));
    },
    listenControl: () => locked(async () => {
      await identityStore.load('controller');
      await bootstrapStore.read();
      const base = await deployment.store.read();
      if (!base) throw new Error('Permanent Main control plan required');
      const revisionStore = new CellAwgPermanentRevisionStore(
        file(path.join('permanent', 'revision.json')), base);
      const revision = await revisionStore.read();
      if (revision.pending) throw new Error('Pending permanent Main revision');
      const plan = revision.committed || base;
      const current = deployment.buildPath({ stateDirectory: deployment.stateDirectory,
        plan, runner });
      if (!await current.verifyOperational()) {
        throw new Error('Permanent Main control path is not operational');
      }
      return listenTunnelControlEndpoint({ address: permanentControllerAddress,
        port: permanentControlPort, lifecycle: current.lifecycle,
        identityStore, bootstrapStore, publisherForCell, descriptorForCell,
        dataKeyForCell, dataOfferForCell, routingForCell, observedForCell,
        backupForCell, recoveryForCell, maintenanceForCell, authorityIdentity, serializeOperation: locked });
    }),
    listen: async () => {
      const config = await verifiedConfig();
      const { runtime } = await coordinator(config);
      return listenAwgRegistrationOnTunnel({ address: controllerAddress,
        port: registrationPort, lifecycle, identityStore,
        bootstrapStore, bootstrapRuntime: runtime, serializeOperation: locked, authorityIdentity });
    },
  });
}

module.exports = { openMainBootstrapInstallationHost };
