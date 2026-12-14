'use strict';

const { runMainBootstrapCli } = require('./lib/MainBootstrapCli');
const { createBugReporter } = require('./lib/BugReporter');
const { onServiceShutdown } = require('./lib/ServiceShutdown');
const path = require('node:path');

const reports = process.argv[2] === 'serve' ? createBugReporter({ processName: 'main',
  directory: path.join(process.env.AWG_MAIN_CELL_STATE_DIR || '/cell-data', '.reports') }) : null;

const starting = Promise.resolve(reports?.start()).catch(() => {}).then(() => runMainBootstrapCli({
  args: process.argv.slice(2), env: process.env, input: process.stdin, output: process.stdout,
  reportError: reports?.record,
}));
if (reports) onServiceShutdown(starting, async service => {
  try { await service.close(); }
  finally { await reports.stop().catch(() => {}); }
});
starting.catch(async () => {
  // An exception can include invitation material; never print it here.
  console.error('Main bootstrap command failed; check local diagnostics without sharing an invitation');
  await reports?.record('MAIN_START_FAILED');
  await reports?.stop().catch(() => {});
  process.exitCode = 1;
});
