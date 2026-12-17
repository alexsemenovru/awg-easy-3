'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const { ApiService } = require('./ApiService');
const { buildAwgArtifacts } = require('./AwgArtifacts');
const { BootstrapInstaller } = require('./BootstrapInstaller');
const { clientTraffic } = require('./ClientTraffic');
const { ClientManager } = require('./ClientManager');
const { ClientDiagnostics } = require('./ClientDiagnostics');
const { DiscoveryRelay } = require('./DiscoveryRelay');
const { GeoIpUpdater } = require('./GeoIpUpdater');
const { HttpServer } = require('./HttpServer');
const { PasswordManager } = require('./PasswordManager');
const { runProcess } = require('./ProcessRunner');
const { RuntimeApplier } = require('./RuntimeApplier');
const { SessionManager } = require('./SessionManager');
const { StateStore } = require('./StateStore');
const { MainCellStatusSnapshot } = require('./MainCellStatusSnapshot');
const { MainCellEntrySnapshot } = require('./MainCellEntrySnapshot');
const { requestInvitation, requestBackup, requestCellRemoval, requestCellRevocation, requestInvitationCancellation } = require('./MainCellInvitationSocket');
const { createConfigurationBackup } = require('./ConfigurationBackup');
const { assignmentFromClient, assignmentFingerprint } = require('./CellAssignedSettings');

class Application {
  constructor({
    dataDirectory = '/data',
    runtimeDirectory = '/run/awg-easy-3',
    mainCellStatusFile = null,
    publicDirectory = path.join(__dirname, '..', 'www'),
    runner = runProcess,
    fileSystem = fs,
    discoveryFactory = () => new DiscoveryRelay(),
    httpFactory = (options) => new HttpServer(options),
    geoFactory = (options) => new GeoIpUpdater(options),
    reportError = () => {},
  } = {}) {
    this.dataDirectory = path.resolve(dataDirectory);
    this.runtimeDirectory = path.resolve(runtimeDirectory);
    this.publicDirectory = path.resolve(publicDirectory);
    this.runner = runner;
    this.fs = fileSystem;
    if (typeof discoveryFactory !== 'function' || typeof httpFactory !== 'function') {
      throw new TypeError('discoveryFactory and httpFactory must be functions');
    }
    this.discoveryFactory = discoveryFactory;
    this.httpFactory = httpFactory;
    this.reportError = reportError;
    this.geo = geoFactory({ directory: path.join(this.dataDirectory, 'geoip'),
      onError: error => {
        this.reportError('GEOIP_REFRESH_FAILED');
        console.warn(`GeoIP update: ${error.message}`);
      } });
    this.store = new StateStore(path.join(this.dataDirectory, 'state.json'));
    this.mainCellStatus = mainCellStatusFile
      ? new MainCellStatusSnapshot(mainCellStatusFile) : null;
    this.mainCellEntries = mainCellStatusFile
      ? new MainCellEntrySnapshot(path.join(path.dirname(mainCellStatusFile), 'entries.json')) : null;
    this.entryDescriptors = () => this.mainCellEntries ? this.mainCellEntries.read() : Promise.resolve({});
    this.entryDetails = () => this.mainCellEntries ? this.mainCellEntries.readDetails() : Promise.resolve({});
    this.mainCellInvitationSocket = mainCellStatusFile
      ? path.join(path.dirname(mainCellStatusFile), 'control.sock') : null;
    this.applier = new RuntimeApplier({ runtimeDirectory: this.runtimeDirectory, runner });
    this.http = null;
    this.http6 = null;
    this.discovery = null;
    this.state = null;
  }

  async initialize({
    endpointHost,
    egressIpv4,
    wanInterface,
    firstClientName = 'Home admin',
    listenPort = 51820,
    panelPort = 51821,
    uiLanguage = 'en',
  } = {}) {
    const result = await new BootstrapInstaller({ store: this.store }).install({
      endpointHost,
      egressIpv4,
      wanInterface,
      firstClientName,
      listenPort,
      panelPort,
      uiLanguage,
    });
    const artifacts = buildAwgArtifacts({
      server: result.state.server,
      clients: result.state.clients,
    });
    return Object.freeze({
      bootstrapPassword: result.bootstrapPassword,
      panelUrl: `http://${result.state.server.address4}:${result.state.server.panelPort}`,
      vpnLink: artifacts.clientArtifacts['home-admin'].vpnLink,
      nativeConfig: artifacts.clientArtifacts['home-admin'].nativeConfig,
    });
  }

  async settings() {
    const state = await this.store.load();
    if (!state) throw new Error('AWG-Easy 3 is not initialized; run the init command first');
    // An explicit allowlist: never return keys, password hashes or client data.
    return Object.freeze({
      AWG_HOST: state.server.endpointHost,
      AWG_PORT: state.server.listenPort,
      AWG_PANEL_PORT: state.server.panelPort,
      AWG_LANG: state.server.uiLanguage ?? 'en',
    });
  }

  async interfaceActive(interfaceName) {
    try {
      await this.runner('awg', ['show', interfaceName]);
      return true;
    } catch (error) {
      if (error && (error.code === 1 || error.exitCode === 1)) return false;
      throw error;
    }
  }

  async start() {
    this.startFailureCode = 'PANEL_STATE_FAILED';
    const state = await this.store.load();
    if (!state) throw new Error('AWG-Easy 3 is not initialized; run the init command first');
    // A reused Application must not call a previous runtime's installer before
    // its new interface exists. Startup may persist data, but cannot apply rules yet.
    this.geo.install = async (snapshot, commit) => commit();
    this.startFailureCode = 'PANEL_GEO_FAILED';
    await this.geo.load();
    // Mirror the Main firewall's peer selection. An inactive or Cell-only
    // filter must not make panel availability depend on a GeoIP download.
    if (!this.geo.current && state.clients.some(client => !client.entryCellId
      && clientTraffic(client).enabled && client.geoPolicy && client.geoPolicy.mode !== 'off')) {
      await this.geo.refresh();
    }
    this.startFailureCode = 'PANEL_CONFIG_FAILED';
    const artifacts = buildAwgArtifacts({ server: state.server, clients: state.clients,
      geoDatabase: this.geo.current?.database ?? {}, entryDescriptors: await this.entryDescriptors() });
    this.startFailureCode = 'PANEL_RUNTIME_FAILED';
    await this.applier.apply({
      serverConfig: artifacts.serverConfig,
      nftables: artifacts.nftables,
      interfaceName: state.server.interfaceName,
      interfaceActive: await this.interfaceActive(state.server.interfaceName),
    });
    this.state = state;
    try {
      let stateQueue = Promise.resolve();
      const serializeOperation = (operation) => {
        const result = stateQueue.then(operation);
        stateQueue = result.catch(() => {});
        return result;
      };
      const passwordManager = new PasswordManager({ store: this.store, serializeOperation });
      const sessionManager = new SessionManager({ store: this.store });
      this.startFailureCode = 'PANEL_DISCOVERY_FAILED';
      this.discovery = this.discoveryFactory();
      await this.discovery.start(state);
      this.startFailureCode = 'PANEL_START_FAILED';
      const clientManager = new ClientManager({
        store: this.store,
        applier: this.applier,
        geoDatabase: () => this.geo.current?.database ?? {},
        entryDescriptors: this.entryDescriptors,
        entryDetails: this.entryDetails,
        onStateChanged: (nextState) => this.discovery.refresh(nextState),
        serializeOperation,
      });
      this.geo.install = (snapshot, commit) => clientManager.installGeoSnapshot(snapshot, commit);
      const diagnostics = new ClientDiagnostics({ store: this.store, runner: this.runner });
      const api = new ApiService({ store: this.store, passwordManager, sessionManager, clientManager, diagnostics,
        geoStatus: () => ({ ...this.geo.status, countries: this.geo.current?.countries ?? [] }),
        cellStatus: () => this.mainCellStatus
          ? this.mainCellStatus.read()
          : { state: 'unavailable', updatedAt: null, cells: [] },
        cellInvitationIssuer: this.mainCellInvitationSocket
          ? () => requestInvitation(this.mainCellInvitationSocket) : null,
        cellInvitationCanceller: this.mainCellInvitationSocket
          ? id => requestInvitationCancellation(this.mainCellInvitationSocket, id) : null,
        cellRevoker: this.mainCellInvitationSocket
          ? id => requestCellRevocation(this.mainCellInvitationSocket, id) : null,
        cellRemover: this.mainCellInvitationSocket
          ? id => requestCellRemoval(this.mainCellInvitationSocket, id) : null,
        backupCreator: () => serializeOperation(() => this.mainCellInvitationSocket
          ? requestBackup(this.mainCellInvitationSocket)
          : createConfigurationBackup({ panelDirectory: this.dataDirectory,
            outputDirectory: path.join(this.dataDirectory, 'backups'), withQuiesced: work => work() })),
        cellEntryDetails: this.entryDetails });
      const options = { api, publicDirectory: this.publicDirectory, reportError: this.reportError };
      this.startFailureCode = 'PANEL_HTTP4_FAILED';
      this.http = this.httpFactory(options);
      const listening = await this.http.listen({ host: state.server.address4, port: state.server.panelPort });
      if (state.server.address6 && state.server.ipv6Subnet) {
        this.startFailureCode = 'PANEL_HTTP6_FAILED';
        this.http6 = this.httpFactory(options);
        await this.http6.listen({ host: state.server.address6, port: state.server.panelPort });
      }
      this.startFailureCode = 'PANEL_GEO_FAILED';
      this.geo.start();
      this.startFailureCode = null;
      return listening;
    } catch (error) {
      try {
        await this.stop();
      } catch (rollbackError) {
        error.rollbackErrors = Object.freeze(
          rollbackError instanceof AggregateError ? [...rollbackError.errors] : [rollbackError],
        );
      }
      throw error;
    }
  }

  async stop() {
    const errors = [];
    await this.geo.stop().catch(error => errors.push(error));
    if (this.http) await this.http.close().catch((error) => errors.push(error));
    if (this.http6) await this.http6.close().catch((error) => errors.push(error));
    if (this.discovery) await this.discovery.stop().catch((error) => errors.push(error));
    if (this.state) {
      await this.applier.down({ interfaceName: this.state.server.interfaceName }).catch((error) => errors.push(error));
    }
    this.http = null;
    this.http6 = null;
    this.discovery = null;
    this.state = null;
    if (errors.length > 0) throw new AggregateError(errors, 'Application shutdown failed');
  }

  async resetPassword(password) {
    return new PasswordManager({ store: this.store }).resetPassword(password);
  }

  async exportClient(selector) {
    const query = typeof selector === 'string' ? selector.trim() : '';
    if (!query) throw new Error('Client name or ID is required');
    const state = await this.store.load();
    if (!state) throw new Error('AWG-Easy 3 is not initialized');
    const folded = query.toLocaleLowerCase();
    const client = state.clients.find((item) => item.id === query
      || item.name.trim().toLocaleLowerCase() === folded);
    if (!client) throw new Error(`Unknown client: ${query}`);
    const descriptors = await this.entryDescriptors();
    if (client.entryCellId) {
      const detail = (await this.entryDetails())[client.entryCellId];
      if (!descriptors[client.entryCellId] || detail?.confirmed?.[client.id]
        !== assignmentFingerprint(assignmentFromClient(client))) {
        throw new Error('Cell has not yet applied this client profile');
      }
    }
    // Exporting keys/routes does not need a country database or firewall build.
    const artifacts = buildAwgArtifacts({ server: state.server,
      clients: state.clients.map(client => ({ ...client, geoPolicy: undefined })),
      entryDescriptors: descriptors });
    const { vpnLink, nativeConfig } = artifacts.clientArtifacts[client.id];
    return Object.freeze({ clientName: client.name, vpnLink, nativeConfig });
  }

}

module.exports = { Application };
