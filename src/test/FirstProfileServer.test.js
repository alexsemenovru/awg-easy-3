'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { listenFirstProfile } = require('../lib/FirstProfileServer');
const { installerMessage } = require('../lib/InstallerI18n');

const nativeConfig = '[Interface]\nPrivateKey = synthetic-test-value\n';
const qr = Buffer.from('test QR bytes');
const fixture = async (t, options) => {
  const server = await listenFirstProfile({ nativeConfig, qr, language: 'ru',
    text: key => installerMessage('ru', key), ...options });
  t.after(server.close);
  return server;
};

test('the preview GET reveals no profile; only one same-origin POST opens a private session', async t => {
  const { url, port } = await fixture(t);
  const origin = `http://127.0.0.1:${port}`;
  const landing = await fetch(url);
  assert.equal(landing.status, 200);
  assert.equal(landing.headers.get('cache-control'), 'no-store');
  const body = await landing.text();
  assert.match(body, /Получить профиль/);
  assert.doesNotMatch(body, /PrivateKey|<img|<a /);
  assert.equal((await fetch(url, { method: 'POST', headers: { Origin: 'http://example.test' } })).status, 404);
  const claim = () => fetch(url, { method: 'POST', headers: { Origin: origin }, redirect: 'manual' });
  const claims = await Promise.all([claim(), claim()]);
  assert.deepEqual(claims.map(response => response.status).sort(), [303, 404]);
  const accepted = claims.find(response => response.status === 303);
  const sessionPath = accepted.headers.get('location');
  assert.match(sessionPath, /^\/profile\/[a-f0-9]{64}$/);
  const setCookie = accepted.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly; SameSite=Strict/);
  assert.ok(setCookie.includes(`Path=${sessionPath}`));
  const headers = { Cookie: setCookie.split(';')[0] };
  assert.equal((await fetch(url)).status, 404);
  assert.equal((await fetch(origin + sessionPath)).status, 404);
  assert.equal((await fetch(origin + sessionPath + '/config')).status, 404);
  const profile = await fetch(origin + sessionPath, { headers });
  assert.match(await profile.text(), /Скачать Home_Admin.conf/);
  const exported = await fetch(origin + sessionPath + '/config', { headers });
  assert.equal(exported.headers.get('cache-control'), 'no-store');
  assert.equal(exported.headers.get('content-disposition'), 'attachment; filename="Home_Admin.conf"');
  assert.equal(await exported.text(), nativeConfig);
  const image = await fetch(origin + sessionPath + '/qr', { headers });
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), qr);
});

test('rejects a foreign Host header and expired tickets and sessions', async t => {
  let time = 0;
  const first = await fixture(t, { now: () => time, ticketMs: 30_000, sessionMs: 5_000 });
  const origin = `http://127.0.0.1:${first.port}`;
  const wrongHost = await new Promise((resolve, reject) => {
    http.get(first.url, { headers: { Host: 'example.test' } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(wrongHost, 404);
  const claim = await fetch(first.url, { method: 'POST', headers: { Origin: origin }, redirect: 'manual' });
  const cookie = claim.headers.get('set-cookie').split(';')[0];
  time = 5_000;
  assert.equal((await fetch(origin + claim.headers.get('location'), { headers: { Cookie: cookie } })).status, 404);
  const second = await fixture(t, { now: () => time, ticketMs: 30_000 });
  time += 30_000;
  assert.equal((await fetch(second.url)).status, 404);
});
