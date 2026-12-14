'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { events, maxEvents, maxCount, validEvent, validPacket, osRelease } = require('./BugReportSchema');
const { version: panel } = require('../package.json');

const REFRESH = 120000;
const HOST_OS = '/host-os-release';
const MAX_RETRY = 6 * 3600000;
const RETENTION = 7 * 86400000;
const identity = row => JSON.stringify([row.code, row.panel, row.awg, row.os, row.osVersion]);

function collectorUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
      && url.pathname === '/v1/reports') return url.href;
  } catch { /* Development images can run without a deployed collector. */ }
  return null;
}

function createBugReporter({ directory, processName, fetcher = fetch, now = Date.now,
  url = process.env.AWG_BUGREPORT_URL, osFile = HOST_OS } = {}) {
  const exitCode = { panel: 'UNCLEAN_PANEL_EXIT', main: 'UNCLEAN_MAIN_EXIT', cell: 'UNCLEAN_CELL_EXIT' }[processName];
  const endpoint = collectorUrl(url);
  const location = path.join(directory, `report-${processName}.json`);
  let state = { running: false, events: [], pending: null };
  let system = { os: 'other', osVersion: 'unknown' };
  let queue = Promise.resolve();
  let timer;
  let closed = false;
  let delay = REFRESH;
  let delivery;
  let request;

  function serial(work) {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return queue;
  }

  async function save(next) {
    const temporary = `${location}.${randomBytes(8).toString('hex')}.tmp`;
    const handle = await fs.open(temporary, 'wx', 0o600);
    try {
      try { await handle.writeFile(JSON.stringify(next)); await handle.sync(); }
      finally { await handle.close(); }
      await fs.rename(temporary, location);
      state = next;
    } finally { await fs.unlink(temporary).catch(() => {}); }
  }

  function increment(list, code, version = panel) {
    if (!Object.hasOwn(events, code)) return list;
    const [component, phase, role] = events[code];
    const row = { code, component, phase, role, panel: version, awg: '3.x', ...system, count: 1 };
    if (!validEvent(row)) return list;
    const match = list.find(entry => identity(entry) === identity(row));
    if (!match) return [...list.slice(-(maxEvents - 1)), row];
    return list.map(entry => entry === match ? { ...entry, count: Math.min(entry.count + 1, maxCount) } : entry);
  }

  function schedule(milliseconds = delay) {
    if (closed || !endpoint) return;
    timer = setTimeout(() => { void flush().finally(() => schedule()); }, milliseconds);
    timer.unref();
  }

  async function send() {
    const packet = await serial(async () => {
      if (state.pending && now() - state.pending.at >= RETENTION) await save({ ...state, pending: null });
      if (!state.pending && state.events.length) {
        const packet = { version: 1, id: randomBytes(16).toString('hex'), events: state.events };
        await save({ ...state, events: [], pending: { at: now(), packet } });
      }
      return state.pending?.packet;
    });
    if (!packet || closed) return;
    request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 8000);
    timeout.unref();
    try {
      const response = await fetcher(endpoint, { method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(packet),
        signal: request.signal });
      if (response.status !== 204) {
        await response.body?.cancel().catch(() => {});
        throw new Error('Report delivery not acknowledged');
      }
      if (!closed) await serial(() => save({ ...state, pending: null }));
    } finally {
      clearTimeout(timeout);
      request = undefined;
    }
  }

  function flush() {
    if (!endpoint || closed) return Promise.resolve();
    delivery ??= send().then(() => { delay = REFRESH; }, () => {
      delay = Math.min(delay * 2, MAX_RETRY);
    }).finally(() => { delivery = null; });
    return delivery;
  }

  return {
    async start() {
      if (!exitCode) return;
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const abandoned = new RegExp(`^report-${processName}\\.json\\.[a-f0-9]{16}\\.tmp$`);
      for (const name of await fs.readdir(directory)) {
        if (abandoned.test(name)) await fs.unlink(path.join(directory, name)).catch(() => {});
      }
      system = osRelease(await fs.readFile(osFile, 'utf8').catch(() => ''));
      try {
        const saved = JSON.parse(await fs.readFile(location, 'utf8'));
        if (typeof saved.running === 'boolean' && Array.isArray(saved.events)
          && saved.events.length <= maxEvents && saved.events.every(validEvent)
          && (saved.pending === null || Number.isFinite(saved.pending?.at) && validPacket(saved.pending?.packet))) state = saved;
      } catch { /* An unreadable diagnostic queue must not block startup. */ }
      await save({ running: true, runningVersion: panel,
        events: state.running ? increment(state.events, exitCode, state.runningVersion) : state.events,
        pending: state.pending });
      schedule(REFRESH + Math.floor(Math.random() * REFRESH));
    },
    record(code) {
      if (closed) return Promise.resolve();
      return serial(async () => {
        if (!state.running) return;
        await save({ ...state, events: increment(state.events, code) });
      }).catch(() => {});
    },
    flush,
    async stop() {
      closed = true;
      clearTimeout(timer);
      request?.abort();
      if (state.running) await serial(() => save({ ...state, running: false }));
    },
  };
}

async function manualReportUrl() {
  const system = osRelease(await fs.readFile(HOST_OS, 'utf8').catch(() => ''));
  const url = new URL('https://github.com/alexsemenovru/awg-easy-3/issues/new');
  url.searchParams.set('template', 'bug-report.md');
  url.searchParams.set('body', `## What happened?\n\n\n## Steps to reproduce\n\n\n## Expected result\n\n\n## Environment\n\n- Panel: ${panel}\n- AWG: 3.x\n- Host OS: ${system.os} ${system.osVersion}\n\nRemove any private details before submitting. Do not attach keys, profiles or raw logs.`);
  return url.href;
}

module.exports = { collectorUrl, createBugReporter, manualReportUrl };
