'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { collectorUrl, createBugReporter, manualReportUrl } = require('../lib/BugReporter');
const { validPacket, osRelease } = require('../lib/BugReportSchema');

test('diagnostic packets survive offline restart and only a 204 clears the exact packet', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'awg-reports-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const osFile = path.join(directory, 'release');
  await fs.writeFile(osFile, 'ID=ubuntu\nVERSION_ID="26.04"\nPRIVATE=anything\n');
  const options = { processName: 'cell', directory, osFile, url: 'https://reports.example/v1/reports' };
  let pending;
  const first = createBugReporter({ ...options, fetcher: async (_url, request) => {
    pending = JSON.parse(request.body);
    assert.equal(request.redirect, 'error');
    throw new Error('offline');
  } });
  await first.start();
  await first.record('CELL_SYNC_FAILED');
  await first.record('CELL_SYNC_FAILED');
  await first.record('a key or private IP must not be sent');
  await first.flush();
  assert.ok(validPacket(pending));
  assert.equal(pending.events.length, 1);
  assert.equal(pending.events[0].count, 2);
  assert.equal(pending.events[0].osVersion, '26.04');
  await first.stop();
  const seen = [];
  const next = createBugReporter({ ...options, fetcher: async (_url, request) => {
    seen.push(JSON.parse(request.body));
    return new Response(null, { status: 204 });
  } });
  await next.start();
  await next.record('CELL_SYNC_FAILED');
  await Promise.all([next.flush(), next.flush()]);
  await next.flush();
  await next.flush();
  await next.stop();
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[0], pending);
  assert.notEqual(seen[1].id, pending.id);
  assert.equal(seen[1].events[0].count, 1);
});

test('an unfinished process marker records only an unclean exit on next startup', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'awg-reports-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'report-main.json');
  await fs.writeFile(file, JSON.stringify({ running: true, events: [], pending: null }));
  const report = createBugReporter({ directory, processName: 'main', url: '' });
  await report.start();
  await report.stop();
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(saved.running, false);
  assert.deepEqual(saved.events.map(row => row.code), ['UNCLEAN_MAIN_EXIT']);
});

test('reports have a fixed repository, an HTTPS collector and bounded OS metadata', async () => {
  for (const url of ['http://example.test/v1/reports', 'https://name:password@example.test/v1/reports',
    'https://example.test/report', 'https://example.test/v1/reports?private=1']) assert.equal(collectorUrl(url), null);
  assert.deepEqual(osRelease('ID=unknown-supplier\nVERSION_ID=13.2\n'), { os: 'other', osVersion: 'unknown' });
  assert.deepEqual(osRelease('ID=ubuntu\nVERSION_ID=192.168.1.25\n'), { os: 'ubuntu', osVersion: 'unknown' });
  const manual = new URL(await manualReportUrl());
  assert.equal(manual.origin, 'https://github.com');
  assert.equal(manual.pathname, '/alexsemenovru/awg-easy-3/issues/new');
  assert.match(manual.searchParams.get('body'), /Panel: \d/);
});

test('shutdown drains queued events, cancels delivery and preserves its packet for the next version', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'awg-reports-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'report-main.json');
  await fs.writeFile(file, JSON.stringify({ running: true, runningVersion: '0.1.6', events: [], pending: null }));
  let sent;
  const sending = new Promise(resolve => { sent = resolve; });
  const report = createBugReporter({ directory, processName: 'main', url: 'https://reports.example/v1/reports',
    fetcher: async (_, { signal }) => {
      sent(signal);
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    } });
  await report.start();
  const uploading = report.flush();
  const signal = await sending;
  const queued = report.record('MAIN_RECONCILE_RECOVERED_SHORT');
  await report.stop();
  await Promise.all([queued, uploading]);
  assert.ok(signal.aborted);
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(saved.running, false);
  assert.equal(saved.pending.packet.events[0].panel, '0.1.6');
  assert.deepEqual(saved.events.map(row => row.code), ['MAIN_RECONCILE_RECOVERED_SHORT']);
});
