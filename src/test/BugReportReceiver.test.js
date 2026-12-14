'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { publish } = require('../../bugreport/publish-summary.cjs');

let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); } catch {}
const token = 'example-diagnostic-token-with-32-chars';
const url = 'https://reports.example';
const report = {
  version: 1, id: '00'.repeat(16), events: [{ code: 'CELL_START_FAILED', component: 'control',
    phase: 'start', role: 'cell', panel: '0.1.6', awg: '3.x', os: 'ubuntu', osVersion: '26.04', count: 3 }],
};

test('receiver imports real SQL, discards replays and acknowledges only the read snapshot', { skip: !DatabaseSync }, async () => {
  const { default: worker } = await import('../../bugreport/worker.mjs');
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '../../bugreport/migrations/0001_reports.sql'), 'utf8'));
  const prepare = sql => {
    const statement = db.prepare(sql);
    const bind = (...values) => ({ run: () => statement.run(...values), all: () => ({ results: statement.all(...values) }) });
    return { ...bind(), bind };
  };
  let limited = false;
  const env = { REPORTS: { prepare, batch: rows => rows.map(row => row.all()) }, SUMMARY_TOKEN: token,
    SOURCE_LIMIT: { limit: async () => ({ success: !limited }) }, INGEST_LIMIT: { limit: async () => ({ success: true }) } };
  const send = (resource, method, body, auth) => worker.fetch(new Request(url + resource, { method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), headers: { 'Content-Type': 'application/json',
      'CF-Connecting-IP': '192.0.2.55', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) } }), env);
  assert.equal((await send('/v1/reports', 'POST', { ...report, endpoint: '192.0.2.55' })).status, 400);
  assert.equal((await send('/v1/reports', 'POST', { ...report, excess: 'a'.repeat(9000) })).status, 400);
  limited = true;
  assert.equal((await send('/v1/reports', 'POST', report)).status, 429);
  limited = false;
  assert.equal((await send('/v1/reports', 'POST', report)).status, 204);
  assert.equal((await send('/v1/reports', 'POST', report)).status, 204);
  assert.equal((await send('/v1/summary', 'GET')).status, 401);
  const snapshot = await (await send('/v1/summary', 'GET', undefined, token)).json();
  assert.equal(snapshot.rows[0].total, 3);
  assert.equal((await send('/v1/reports', 'POST', { ...report, id: '01'.repeat(16) })).status, 204);
  assert.equal((await send('/v1/summary', 'POST', { watermark: snapshot.watermark }, token)).status, 204);
  assert.deepEqual(db.prepare('SELECT events IS NOT NULL AS pending FROM packets ORDER BY seq').all()
    .map(row => row.pending), [0, 1]);
  assert.equal((await send('/v1/reports', 'POST', report)).status, 204);
  const later = await (await send('/v1/summary', 'GET', undefined, token)).json();
  assert.equal(later.rows[0].total, 6);
  assert.equal(db.prepare('SELECT events FROM packets WHERE seq > ?').get(snapshot.watermark).events.includes('192.0.2.'), false);
  const { events } = require('../lib/BugReportSchema');
  const mainEvents = Object.entries(events).filter(([code]) => code.startsWith('MAIN_'))
    .map(([code, [component, phase, role]]) => ({ ...report.events[0], code, component, phase, role, count: 1 }));
  const packet = { ...report, id: '02'.repeat(16), events: mainEvents };
  assert.equal((await send('/v1/reports', 'POST', packet)).status, 204);
  const summary = await (await send('/v1/summary', 'GET', undefined, token)).json();
  assert.deepEqual(summary.rows.filter(row => row.code.startsWith('MAIN_')).map(row => row.code),
    mainEvents.map(row => row.code).sort());
  const published = [];
  await publish({ collector: url + '/v1/reports', collectorToken: token, githubToken: 'test',
    fetcher: async (target, options) => {
      const uri = new URL(target);
      if (uri.origin === url) return send(uri.pathname, options.method,
        options.body && JSON.parse(options.body), token);
      if (options.method === 'POST') published.push(JSON.parse(options.body).title);
      return Response.json([]);
    } });
  for (const { code } of mainEvents) assert.ok(published.includes(`[Automatic] control: ${code}`));
  db.close();
});

test('daily Actions retry does not create a duplicate issue after failed acknowledgement', async () => {
  const issues = [];
  let allowAck = false;
  const calls = [];
  const row = { code: 'CELL_START_FAILED', panel: '0.1.6', awg: '3.x', os: 'ubuntu', osVersion: '26.04', count: 3, total: 3 };
  const fetcher = async (target, options) => {
    const uri = new URL(target);
    const isCollector = uri.origin === url;
    assert.equal(options.headers.Authorization, `Bearer ${isCollector ? token : 'github-local-test'}`);
    calls.push([uri.pathname, options.method]);
    if (isCollector) {
      if (options.method === 'GET') return Response.json({ watermark: 1, rows: [row] });
      assert.deepEqual(JSON.parse(options.body), { watermark: 1 });
      return new Response(null, { status: allowAck ? 204 : 503 });
    }
    if (uri.pathname.includes('/labels/')) return Response.json({ name: 'automatic-bug-report' });
    if (options.method === 'GET') return Response.json(issues);
    assert.equal(options.method, 'POST');
    issues.push({ ...JSON.parse(options.body), number: 7, user: { login: 'github-actions[bot]' } });
    return Response.json(issues[0], { status: 201 });
  };
  const options = { collector: url + '/v1/reports', collectorToken: token, githubToken: 'github-local-test', fetcher };
  await assert.rejects(publish(options), /503/);
  allowAck = true;
  await publish(options);
  assert.equal(issues.length, 1);
  assert.match(issues[0].body, /last 30 UTC days: \*\*3\*\*/);
  assert.equal(calls.at(-1)[1], 'POST');
});
