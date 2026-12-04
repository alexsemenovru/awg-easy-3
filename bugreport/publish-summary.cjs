'use strict';

const { events, validEvent } = require('../src/lib/BugReportSchema');

const label = 'automatic-bug-report';
const repository = 'alexsemenovru/awg-easy-3';
const api = `https://api.github.com/repos/${repository}`;

function render(code, rows) {
  const [component, phase, role] = events[code];
  return [`Component: ${component}`, `Phase: ${phase}`, `Role: ${role}`,
    '', `Occurrences in the last 30 UTC days: **${rows[0]?.total ?? 0}**`, '',
    '| Panel | AWG | Server OS | Occurrences |', '| --- | --- | --- | ---: |',
    ...rows.map(row => `| ${row.panel} | ${row.awg} | ${row.os} ${row.osVersion} | ${row.count} |`), '',
    'Up to 12 most frequent environments. This section is refreshed by GitHub Actions.'].join('\n');
}

async function publish({ collector, collectorToken, githubToken, fetcher = fetch }) {
  const url = new URL(collector);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || url.pathname !== '/v1/reports' || !collectorToken || !githubToken) throw new Error('Report publishing is not configured');
  url.pathname = '/v1/summary';
  async function request(target, { token, method = 'GET', body } = {}) {
    const response = await fetcher(target, { method, redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    if (!response.ok) throw new Error(`Report request failed (${response.status})`);
    return response;
  }
  const snapshot = await (await request(url.href, { token: collectorToken })).json();
  if (!Number.isSafeInteger(snapshot?.watermark) || snapshot.watermark < 0 || !Array.isArray(snapshot.rows)
    || snapshot.rows.length > Object.keys(events).length * 12) throw new Error('Invalid diagnostic summary');
  const groups = new Map();
  for (const { code, panel, awg, os, osVersion, count, total } of snapshot.rows) {
    if (!Object.hasOwn(events, code) || !Number.isSafeInteger(count) || count < 1
      || !Number.isSafeInteger(total) || total < count) throw new Error('Invalid diagnostic counters');
    const [component, phase, role] = events[code];
    if (!validEvent({ code, component, phase, role, panel, awg, os, osVersion, count: 1 })) throw new Error('Invalid diagnostic fields');
    const rows = groups.get(code) ?? [];
    if (rows.length >= 12 || rows.length && rows[0].total !== total) throw new Error('Invalid diagnostic groups');
    rows.push({ panel, awg, os, osVersion, count, total });
    groups.set(code, rows);
  }
  const gh = (suffix, method, body) => request(`${api}${suffix}`, { token: githubToken, method, body });
  if (groups.size) {
    // The label is normally provisioned once during deployment. A concurrent
    // creation cannot fork the Issues update because the workflow is serialized.
    try { await gh(`/labels/${label}`); }
    catch (error) {
      if (error.message !== 'Report request failed (404)') throw error;
      await gh('/labels', 'POST', { name: label, color: '156f90', description: 'Aggregate AWG-Easy 3 error counts' });
    }
  }
  const existing = new Map();
  for (let page = 1; page <= 10; page++) {
    const issues = await (await gh(`/issues?state=all&labels=${label}&per_page=100&page=${page}`)).json();
    for (const issue of issues) {
      if (!issue.pull_request && issue.user?.login === 'github-actions[bot]'
        && Number.isSafeInteger(issue.number) && !existing.has(issue.title)) existing.set(issue.title, issue);
    }
    if (issues.length < 100) break;
    if (page === 10) throw new Error('Issue list exceeded the reporting limit');
  }
  for (const [code, [component]] of Object.entries(events)) {
    const title = `[Automatic] ${component}: ${code}`;
    const issue = existing.get(title);
    if (!issue && !groups.has(code)) continue;
    const body = render(code, groups.get(code) ?? []);
    if (!issue) await gh('/issues', 'POST', { title, body, labels: [label] });
    else if (issue.body !== body) await gh(`/issues/${issue.number}`, 'PATCH', { body });
  }
  await request(url.href, { token: collectorToken, method: 'POST', body: { watermark: snapshot.watermark } });
}

if (require.main === module) publish({ collector: process.env.AWG_BUGREPORT_URL,
  collectorToken: process.env.AWG_BUGREPORT_SUMMARY_TOKEN, githubToken: process.env.GITHUB_TOKEN }).catch(() => {
  console.error('Bug-report summary failed; retry will reuse aggregate counts.');
  process.exitCode = 1;
});

module.exports = { publish };
