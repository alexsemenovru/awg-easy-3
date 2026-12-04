'use strict';

const { Application } = require('./lib/Application');
const { installerMessage } = require('./lib/InstallerI18n');
const { createBugReporter } = require('./lib/BugReporter');
const path = require('node:path');

const command = process.argv[2] ?? 'serve';
const dataDirectory = process.env.AWG_EASY_DATA_DIR ?? '/data';
const bugReports = command === 'serve'
  ? createBugReporter({ directory: path.join(dataDirectory, '.reports'), processName: 'panel' }) : null;
const application = new Application({
  dataDirectory,
  runtimeDirectory: process.env.AWG_EASY_RUNTIME_DIR ?? '/run/awg-easy-3',
  mainCellStatusFile: process.env.AWG_MAIN_STATUS_FILE || null,
  reportError: bugReports?.record,
});

const printBootstrap = async (result) => {
  const text = (key, ...values) => installerMessage(process.env.AWG_LANG || 'en', key, ...values);
  process.stdout.write([
    '',
    text('AWG-Easy 3 initialized successfully.'),
    text('Panel after VPN connection: %s', result.panelUrl),
    text('Panel password (shown once): %s', result.bootstrapPassword),
    '',
    text('First Home profile for AmneziaVPN:'),
    result.vpnLink,
    '',
  ].join('\n'));
};

const issueFirstProfile = async () => {
  const { AWG_HOST: host, AWG_LANG: language } = await application.settings();
  const text = key => installerMessage(language, key);
  const { fork } = require('node:child_process');
  const { port, url } = await new Promise((resolve, reject) => {
    const child = fork(__filename, ['first-profile-listener'], {
      detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const failed = () => reject(new Error(text('First profile link unavailable.')));
    const timer = setTimeout(() => { child.kill(); failed(); }, 5000);
    child.once('error', () => { clearTimeout(timer); failed(); });
    child.once('exit', () => { clearTimeout(timer); failed(); });
    child.once('message', result => {
      clearTimeout(timer);
      child.disconnect();
      child.unref();
      resolve(result);
    });
  });
  const sshPort = Number((process.env.AWG_PROFILE_SSH_CONNECTION || '').trim().split(/\s+/)[3]);
  const user = process.env.AWG_PROFILE_SSH_USER || 'root';
  process.stdout.write([
    '',
    text('First Home profile for AmneziaWG'),
    text('On your computer, open a second terminal and keep this command running:'),
    `ssh -N -o ExitOnForwardFailure=yes -p ${sshPort > 0 && sshPort <= 65535 ? sshPort : 22} -L 127.0.0.1:${port}:127.0.0.1:${port} -l ${/^[a-zA-Z_][a-zA-Z0-9_.-]*$/.test(user) ? user : 'root'} ${host}`,
    text('Use the host, user and port from your SSH connection if they differ.'),
    text('Then open this one-time link in your browser within 15 minutes:'),
    url,
    '',
  ].join('\n'));
};

const main = async () => {
  if (command === 'init') {
    return printBootstrap(await application.initialize({
      endpointHost: process.env.AWG_HOST || undefined,
      egressIpv4: process.env.AWG_EGRESS_IPV4 || undefined,
      wanInterface: process.env.AWG_WAN_INTERFACE || undefined,
      firstClientName: process.env.AWG_FIRST_CLIENT_NAME || 'Home admin',
      listenPort: process.env.AWG_PORT === undefined ? 51820 : Number(process.env.AWG_PORT),
      panelPort: process.env.AWG_PANEL_PORT === undefined ? 51821 : Number(process.env.AWG_PANEL_PORT),
      uiLanguage: process.env.AWG_LANG || 'en',
    }));
  }
  if (command === 'settings') {
    const settings = await application.settings();
    process.stdout.write(Object.entries(settings).map(([key, value]) => `${key}=${value}\n`).join(''));
    return;
  }
  if (command === 'reset-password') {
    const password = await application.resetPassword(process.argv[3]);
    process.stdout.write(`New panel password (shown once): ${password}\n`);
    return;
  }
  if (command === 'export-client') {
    const exported = await application.exportClient(process.argv[3]);
    process.stdout.write(`AmneziaVPN profile for ${exported.clientName}:\n${exported.vpnLink}\n`);
    return;
  }
  if (command === 'first-profile') return issueFirstProfile();
  if (command === 'first-profile-listener' && process.send) {
    const { AWG_LANG: language } = await application.settings();
    const { nativeConfig } = await application.exportClient('home-admin');
    const qr = await require('qrcode').toBuffer(nativeConfig, { width: 512, margin: 4, errorCorrectionLevel: 'L' });
    const { listenFirstProfile } = require('./lib/FirstProfileServer');
    const { port, url } = await listenFirstProfile({ nativeConfig, qr, language,
      text: key => installerMessage(language, key) });
    process.send({ port, url });
    return;
  }
  if (command !== 'serve') throw new Error(`Unknown command: ${command}`);

  await bugReports.start().catch(() => {});
  const address = await application.start();
  process.stdout.write(`AWG-Easy 3 panel listening on http://${address.address}:${address.port}\n`);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try { await application.stop(); }
    finally { await bugReports.stop().catch(() => {}); }
  };
  process.once('SIGTERM', () => stop().then(() => process.exit(0)).catch((error) => {
    console.error(error); process.exit(1);
  }));
  process.once('SIGINT', () => stop().then(() => process.exit(0)).catch((error) => {
    console.error(error); process.exit(1);
  }));
};

main().catch(async (error) => {
  console.error(error.message);
  if (bugReports) {
    await bugReports.record('PANEL_START_FAILED');
    await bugReports.stop().catch(() => {});
  }
  process.exitCode = 1;
});
