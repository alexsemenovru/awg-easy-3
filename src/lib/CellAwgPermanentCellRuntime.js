'use strict';

const { CellAwgPermanentDeployment } = require('./CellAwgPermanentDeployment');
const { CellAwgPermanentRetirementGate } = require('./CellAwgPermanentRetirementGate');
const { CellAwgBootstrapCellRetirement } = require('./CellAwgBootstrapCellRetirement');
const { joinPermanentCell } = require('./CellAwgPermanentJoin');
const { recoverPermanentBoot } = require('./CellAwgPermanentBoot');
const { syncCellSettings, fetchCellDataOffer,
  fetchCellRoutingRevision } = require('./CellControlService');
const { CellSettingsPoller } = require('./CellSettingsPoller');

// Component assembly for one Cell. The temporary-path retirement rechecks
// exactly the same permanent-path gate that the join uses. The caller still
// owns the cross-process installation lock and the temporary AWG lifecycle.
function createPermanentCellRuntime({ stateDirectory, connectionStore, bootstrap,
  temporaryInterfaceName, receiver, clientRuntime, userDescriptor, dataPublicKey,
  receiveDataOffer, receiveRoutingRevision, acknowledgeRoutingRevision, controlPath, recoverEndpoint, receiveMaintenance,
  runner, sync = syncCellSettings,
  fetchDataOffer = fetchCellDataOffer,
  fetchRoutingRevision = fetchCellRoutingRevision } = {}) {
  if (!connectionStore || typeof connectionStore.read !== 'function'
    || !receiver || typeof receiver.restoreApplied !== 'function'
    || !clientRuntime || typeof clientRuntime.prepareBoot !== 'function'
    || !bootstrap || typeof bootstrap !== 'object' || typeof sync !== 'function'
    || (receiveDataOffer !== undefined && typeof receiveDataOffer !== 'function')
    || (receiveRoutingRevision !== undefined && typeof receiveRoutingRevision !== 'function')
    || (acknowledgeRoutingRevision !== undefined && typeof acknowledgeRoutingRevision !== 'function')
    || (recoverEndpoint !== undefined && typeof recoverEndpoint !== 'function')
    || typeof fetchDataOffer !== 'function' || typeof fetchRoutingRevision !== 'function') {
    throw new TypeError('Cell connection, bootstrap and settings receiver required');
  }
  const deployment = new CellAwgPermanentDeployment({ stateDirectory,
    ...(runner ? { runner } : {}) });
  const gate = new CellAwgPermanentRetirementGate({ deployment });
  const retirement = new CellAwgBootstrapCellRetirement({ connection: connectionStore,
    lifecycle: bootstrap.lifecycle, awg: bootstrap.awg,
    firewall: bootstrap.firewall, routes: bootstrap.routes, guard: bootstrap.guard,
    interfaceName: temporaryInterfaceName,
    verifyPermanent: connection => gate.verifyCell(connection) });
  const syncSettings = async ({ identityStore, signal, onStage: observer } = {}) => {
    const onStage = observer ?? (() => {});
    onStage('control');
    signal?.throwIfAborted();
    const connection = await connectionStore.read();
    if (connection?.status !== 'registered' || !connection.controllerPath) {
      throw new Error('Registered cell has no signed permanent control path');
    }
    if (!await gate.verifyCell(connection)) {
      throw new Error('Permanent AWG control path is not operational');
    }
    onStage('settings');
    const result = await sync({ connectionStore, identityStore, receiver, ...(observer ? { onStage } : {}),
      host: connection.controllerPath.controllerAddress,
      port: connection.controllerPath.controlPort, transport: 'tunnel',
      ...(userDescriptor ? { userDescriptor } : {}),
      ...(dataPublicKey ? { dataPublicKey } : {}), ...(controlPath ? { controlPath } : {}),
      ...(receiveMaintenance ? { receiveMaintenance } : {}), ...(signal ? { signal } : {}) });
    signal?.throwIfAborted();
    // The verified removal command has already guarded client traffic.
    // Replaying the previous routing revision here could release that guard.
    if (result?.status === 'removing') return result;
    if (recoverEndpoint) { onStage('control'); await recoverEndpoint(); }
    if (receiveDataOffer && dataPublicKey) {
      onStage('data');
      const offer = await fetchDataOffer({ connectionStore, identityStore,
        host: connection.controllerPath.controllerAddress,
        port: connection.controllerPath.controlPort, ...(signal ? { signal } : {}) });
      if (offer) {
        await receiveDataOffer(offer);
        if (recoverEndpoint) { onStage('control'); await recoverEndpoint(); }
        if (receiveRoutingRevision) {
          onStage('routing');
          const routing = await fetchRoutingRevision({ connectionStore, identityStore,
            host: connection.controllerPath.controllerAddress,
            port: connection.controllerPath.controlPort, ...(signal ? { signal } : {}) });
          if (routing) {
            await receiveRoutingRevision(routing, offer);
            if (acknowledgeRoutingRevision) await acknowledgeRoutingRevision({
              identityStore, host: connection.controllerPath.controllerAddress,
              port: connection.controllerPath.controlPort, ...(signal ? { signal } : {}) });
          }
        }
      }
    }
    return result;
  };
  return Object.freeze({ deployment, gate, retirement,
    join: options => joinPermanentCell({ ...options, connectionStore, deployment, gate,
      retirement }),
    recoverBoot: async options => {
      const result = await recoverPermanentBoot({ ...options, deployment, receiver,
        protectClientTraffic: () => clientRuntime.prepareBoot() });
      if (!result.configured && (await connectionStore.read())?.status === 'registered') {
        throw new Error('Registered cell has no permanent plan; resume join before boot');
      }
      return result;
    },
    syncSettings,
    createPoller: ({ identityStore, ...options } = {}) => new CellSettingsPoller({
      ...options, sync: ({ signal, onStage } = {}) => syncSettings({ identityStore, signal, onStage }) }),
  });
}

module.exports = { createPermanentCellRuntime };
