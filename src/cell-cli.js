'use strict';

const { runCellBootstrapCli } = require('./lib/CellBootstrapCli');
const { createBugReporter } = require('./lib/BugReporter');
const { onServiceShutdown } = require('./lib/ServiceShutdown');
const path = require('node:path');

const reports = process.argv[2] === 'serve' ? createBugReporter({ processName: 'cell',
  directory: path.join(process.env.AWG_CELL_STATE_DIR || '/cell-data', '.reports') }) : null;

const starting = Promise.resolve(reports?.start()).catch(() => {}).then(() => runCellBootstrapCli({
  args: process.argv.slice(2), env: process.env, input: process.stdin, output: process.stdout,
  reportError: reports?.record,
})).then(service => {
  if (!service || process.argv[2] !== 'serve') return;
  service.running.catch(() => {
    console.error('Cell settings service stopped unexpectedly');
    void reports?.record('CELL_SYNC_FAILED');
    process.exitCode = 1;
  });
  return service;
});
if (reports) onServiceShutdown(starting, async service => {
  try { await service.close(); }
  finally { await reports.stop().catch(() => {}); }
});
starting.catch(async () => {
  // A dependency error may include invitation material. Never echo it here.
  console.error('Cell bootstrap command failed; check local diagnostics without sharing the invitation');
  await reports?.record('CELL_START_FAILED');
  await reports?.stop().catch(() => {});
  process.exitCode = 1;
});
