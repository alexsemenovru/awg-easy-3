'use strict';

const { runMainBootstrapCli } = require('./lib/MainBootstrapCli');
const { createBugReporter } = require('./lib/BugReporter');
const path = require('node:path');

const reports = process.argv[2] === 'serve' ? createBugReporter({ processName: 'main',
  directory: path.join(process.env.AWG_MAIN_CELL_STATE_DIR || '/cell-data', '.reports') }) : null;

Promise.resolve(reports?.start()).catch(() => {}).then(() => runMainBootstrapCli({
  args: process.argv.slice(2), env: process.env, input: process.stdin, output: process.stdout,
  reportError: reports?.record,
})).then(service => {
  if (!service || process.argv[2] !== 'serve') return;
  const close = () => service.close().catch(() => { process.exitCode = 1; })
    .finally(() => reports?.stop().catch(() => {}));
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
}).catch(async () => {
  // An exception can include invitation material; never print it here.
  console.error('Main bootstrap command failed; check local diagnostics without sharing an invitation');
  await reports?.record('MAIN_START_FAILED');
  await reports?.stop().catch(() => {});
  process.exitCode = 1;
});
