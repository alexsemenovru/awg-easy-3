'use strict';
const crypto = require('node:crypto');
const exact = (x, keys) => x && typeof x === 'object' && !Array.isArray(x)
  && Object.keys(x).sort().join(',') === [...keys].sort().join(',');
const key = x => typeof x === 'string' && /^[A-Za-z0-9_-]{43}$/.test(x)
  && Buffer.from(x, 'base64url').toString('base64url') === x;
const stable = x => typeof x === 'string' && /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(x);
function newer(a, b) {
  if (!stable(a) || !stable(b)) throw new Error('Stable software version required');
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
function sign(value, privateKey, domain) {
  return { ...value, signature: crypto.sign(null, Buffer.from(JSON.stringify([domain, value])), privateKey).toString('base64url') };
}
function verify(value, publicKey, domain) {
  if (!value || !key(publicKey) || typeof value.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(value.signature)) throw new Error('Invalid maintenance proof');
  const { signature, ...body } = value;
  const k = crypto.createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: publicKey } });
  if (!crypto.verify(null, Buffer.from(JSON.stringify([domain, body])), k, Buffer.from(signature, 'base64url'))) throw new Error('Invalid maintenance signature');
  return value;
}
module.exports = { exact, key, stable, newer, sign, verify };
