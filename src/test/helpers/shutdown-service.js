'use strict';

// Keep the real CLI, signal handlers and on-disk reporter. Only replace the
// privileged network service so the test can pause startup and shutdown.
const { once } = require('node:events');
const role = process.argv[2];
process.argv[2] = 'serve';
process.env.AWG_BUGREPORT_URL = '';
process.env.AWG_EASY_DATA_DIR = process.cwd();
process.env.AWG_MAIN_CELL_STATE_DIR = process.cwd();
process.env.AWG_CELL_STATE_DIR = process.cwd();

async function pause(state) {
  process.send(state);
  await once(process, 'message');
}

async function close() {
  await pause('closing');
  process.disconnect();
}

async function start() {
  // Keep the process alive between IPC messages just like a listening socket.
  process.channel.ref();
  process.once('SIGTERM', () => process.send('terminating'));
  await pause('starting');
  process.send('ready');
  return { close, running: new Promise(() => {}) };
}

function replace(name, exports) {
  require.cache[require.resolve('../../lib/' + name)] = { loaded: true, exports };
}

if (role === 'panel') {
  replace('Application', { Application: class {
    async start() { await start(); return { address: 'localhost', port: 0 }; }
    stop() { return close(); }
  } });
  require('../../server');
} else if (role === 'main') {
  replace('MainBootstrapCli', { runMainBootstrapCli: start });
  require('../../main-cell-cli');
} else {
  replace('CellBootstrapCli', { runCellBootstrapCli: start });
  require('../../cell-cli');
}
