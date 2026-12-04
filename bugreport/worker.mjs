import schema from '../src/lib/BugReportSchema.js';

const DAY = 86400000;
const snapshotSql = `WITH breakdown AS (
  SELECT code, panel, awg, os, os_version AS osVersion, SUM(count) AS count
    FROM daily WHERE day >= ? GROUP BY code, panel, awg, os, os_version
), ranked AS (
  SELECT *, SUM(count) OVER (PARTITION BY code) AS total,
    ROW_NUMBER() OVER (PARTITION BY code ORDER BY count DESC, panel, awg, os, osVersion) AS position
    FROM breakdown
)
SELECT code, panel, awg, os, osVersion, count, total FROM ranked WHERE position <= 12 ORDER BY code, position`;

const empty = status => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });

async function readJson(request) {
  if (!request.body || request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return null;
  if (Number(request.headers.get('Content-Length')) > schema.maxBytes) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    let size = 0;
    let text = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      size += value.byteLength;
      if (size > schema.maxBytes) return null;
      text += decoder.decode(value, { stream: true });
    }
  } catch { return null; }
  finally { void reader.cancel().catch(() => {}); }
}

async function authorized(request, token) {
  if (typeof token !== 'string' || token.length < 32) return false;
  const supplied = request.headers.get('Authorization') ?? '';
  if (supplied.length > 256) return false;
  const encode = value => new TextEncoder().encode(value);
  const [expected, actual] = await Promise.all([`Bearer ${token}`, supplied]
    .map(value => crypto.subtle.digest('SHA-256', encode(value)).then(bytes => new Uint8Array(bytes))));
  return expected.reduce((diff, value, index) => diff | (value ^ actual[index]), 0) === 0;
}

async function ingest(request, env) {
  // The trusted edge uses the address only for its short-lived rate counter.
  // It is never included in the report, D1 data, logs, or the GitHub request.
  const source = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (!(await env.SOURCE_LIMIT.limit({ key: source })).success
    || !(await env.INGEST_LIMIT.limit({ key: 'reports' })).success) return empty(429);
  const packet = await readJson(request);
  if (!schema.validPacket(packet)) return empty(400);
  const rows = packet.events.map(({ code, panel, awg, os, osVersion, count }) =>
    ({ code, panel, awg, os, osVersion, count }));
  await env.REPORTS.prepare('INSERT INTO packets (id, received, events) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING')
    .bind(packet.id, Date.now(), JSON.stringify(rows)).run();
  return empty(204);
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (url.pathname === '/v1/reports' && request.method === 'POST') return await ingest(request, env);
      if (url.pathname !== '/v1/summary') return empty(404);
      if (!await authorized(request, env.SUMMARY_TOKEN)) return empty(401);
      if (request.method === 'GET') {
        const [watermark, summary] = await env.REPORTS.batch([
          env.REPORTS.prepare('SELECT COALESCE(MAX(seq), 0) AS watermark FROM packets'),
          env.REPORTS.prepare(snapshotSql).bind(Math.floor(Date.now() / DAY) - 29),
        ]);
        return Response.json({ watermark: watermark.results[0].watermark, rows: summary.results },
          { headers: { 'Cache-Control': 'no-store' } });
      }
      if (request.method === 'POST') {
        const body = await readJson(request);
        if (!body || Object.keys(body).length !== 1 || !Number.isSafeInteger(body.watermark) || body.watermark < 0) return empty(400);
        await env.REPORTS.prepare('UPDATE packets SET events = NULL WHERE seq <= ? AND events IS NOT NULL')
          .bind(body.watermark).run();
        return empty(204);
      }
      return empty(405);
    } catch { return empty(503); }
  },

  async scheduled(_event, env) {
    const now = Date.now();
    await env.REPORTS.batch([
      env.REPORTS.prepare('DELETE FROM packets WHERE received < ?').bind(now - 14 * DAY),
      env.REPORTS.prepare('DELETE FROM daily WHERE day < ?').bind(Math.floor(now / DAY) - 29),
    ]);
  },
};
