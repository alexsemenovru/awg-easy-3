'use strict';

const { randomBytes } = require('node:crypto');
const http = require('node:http');

const LOOPBACK = '127.0.0.1';
const TICKET_MS = 15 * 60_000;
const SESSION_MS = 5 * 60_000;
const secret = () => randomBytes(32).toString('hex');
const cookieName = 'awg3_first_profile';

const escapeHtml = value => String(value).replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const page = (language, title, content) => `<!doctype html><html lang="${language}" dir="${language === 'fa' ? 'rtl' : 'ltr'}">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><main><h1>${escapeHtml(title)}</h1>${content}</main></html>`;

async function listenFirstProfile({ nativeConfig, qr, language, text,
  ticketMs = TICKET_MS, sessionMs = SESSION_MS, now = Date.now }) {
  const ticket = `/${secret()}`;
  const profilePath = `/profile/${secret()}`;
  let expiresAt = now() + ticketMs;
  let session;
  let timer;
  const title = text('First Home profile for AmneziaWG');
  const claimPage = page(language, title, `<p>${escapeHtml(text('This link can be claimed once.'))}</p>
<form method="post"><button type="submit">${escapeHtml(text('Get profile'))}</button></form>`);
  const profilePage = page(language, title, `<p>${escapeHtml(text('Scan in AmneziaWG or download the configuration.'))}</p>
<img src="${profilePath}/qr" width="300" height="300" alt="AmneziaWG QR">
<p><a href="${profilePath}/config" download="Home_Admin.conf">${escapeHtml(text('Download Home_Admin.conf'))}</a></p>`);
  const server = http.createServer({ requestTimeout: 5000, headersTimeout: 4000, keepAliveTimeout: 1000 }, (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    const send = (type, body) => {
      response.setHeader('Content-Type', type);
      response.end(body);
    };
    if (!/^127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(request.headers.host ?? '') || now() >= expiresAt) {
      return response.writeHead(404).end();
    }
    if (!session && request.url === ticket) {
      if (request.method === 'GET') return send('text/html; charset=utf-8', claimPage);
      if (request.method === 'POST' && request.headers.origin === `http://${request.headers.host}`) {
        session = secret();
        expiresAt = now() + sessionMs;
        armExpiry(sessionMs);
        response.setHeader('Set-Cookie', `${cookieName}=${session}; Path=${profilePath}; HttpOnly; SameSite=Strict; Max-Age=${Math.ceil(sessionMs / 1000)}`);
        return response.writeHead(303, { Location: profilePath }).end();
      }
    }
    const hasSession = session && (request.headers.cookie ?? '').split(';')
      .some(cookie => cookie.trim() === `${cookieName}=${session}`);
    if (request.method === 'GET' && hasSession) {
      if (request.url === profilePath) return send('text/html; charset=utf-8', profilePage);
      if (request.url === `${profilePath}/qr`) return send('image/png', qr);
      if (request.url === `${profilePath}/config`) {
        response.setHeader('Content-Disposition', 'attachment; filename="Home_Admin.conf"');
        return send('application/octet-stream', nativeConfig);
      }
    }
    response.writeHead(404).end();
  });
  const close = () => {
    clearTimeout(timer);
    return new Promise((resolve, reject) => {
      server.close(error => error && error.code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : resolve());
      server.closeAllConnections?.();
    });
  };
  const armExpiry = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(() => close().catch(() => {}), ms);
    timer.unref();
  };
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: LOOPBACK, port: 0 }, () => { server.off('error', reject); resolve(); });
  });
  armExpiry(ticketMs);
  const port = server.address().port;
  return { port, url: `http://${LOOPBACK}:${port}${ticket}`, close };
}

module.exports = { listenFirstProfile };
