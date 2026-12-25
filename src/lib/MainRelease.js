'use strict';

const crypto = require('node:crypto');
const net = require('node:net');
const { exact, key, stable, sign, verify } = require('./MaintenanceProof');

// Separate BEP 44 namespace. Even a valid address locator or a maintenance
// command must never be interpretable as a release announcement.
const salt = Buffer.from('awg-easy-3/main-release/v1');
const lifetime = 45 * 60 * 1000;
const invalid = () => { throw new Error('Invalid Main release'); };
const signer = x => x.authorityKey ?? x.controllerKey;
function targetForRelease(trust) {
  if (!key(signer(trust))) invalid();
  return crypto.createHash('sha1').update(Buffer.from(signer(trust), 'base64url')).update(salt).digest();
}
function material(release) {
  const v = Buffer.from(JSON.stringify(release));
  if (v.length > 768) invalid();
  const bytes = Buffer.concat([Buffer.from('4:salt' + salt.length + ':'), salt,
    Buffer.from('3:seqi' + release.seq + 'e1:v' + v.length + ':'), v]);
  return { v, bytes };
}

function announce({ controller, authority, softwareVersion, host, port, transport, seq, now = Date.now() }) {
  const release = sign({ version: 1, controllerKey: controller.publicKey, authorityKey: authority?.publicKey ?? null,
    softwareVersion, host, port, transport, seq, issuedAt: now, expiresAt: now + lifetime },
  controller.privateKey, salt.toString());
  const proof = crypto.sign(null, material(release).bytes, (authority ?? controller).privateKey).toString('base64url');
  return validateNotice({ release, proof }, release, now);
}

// Validate both the controller and the current restore authority. Historical
// records stay readable for crash recovery, but cannot start a fresh operation.
function validateNotice(notice, trust, now) {
  if (!exact(notice, ['release', 'proof']) || typeof notice.proof !== 'string'
    || !/^[A-Za-z0-9_-]{86}$/.test(notice.proof)) invalid();
  const x = notice.release;
  if (!exact(x, ['version', 'controllerKey', 'authorityKey', 'softwareVersion', 'host', 'port',
    'transport', 'seq', 'issuedAt', 'expiresAt', 'signature']) || x.version !== 1
    || !key(x.controllerKey) || x.controllerKey !== trust.controllerKey
    || x.authorityKey !== null && !key(x.authorityKey)
    || Object.hasOwn(trust, 'authorityKey') && x.authorityKey !== trust.authorityKey
    || !stable(x.softwareVersion) || !net.isIPv4(x.host) || !Number.isInteger(x.port)
    || x.port < 1 || x.port > 65535 || !['legacy', 'shared'].includes(x.transport)
    || !Number.isSafeInteger(x.seq) || x.seq < 1 || !Number.isSafeInteger(x.issuedAt)
    || x.issuedAt < 0 || !Number.isSafeInteger(x.expiresAt) || x.expiresAt !== x.issuedAt + lifetime
    || now !== undefined && (!Number.isSafeInteger(now) || x.issuedAt > now + 60000 || x.expiresAt <= now)) invalid();
  verify(x, trust.controllerKey, salt.toString());
  const pub = crypto.createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: signer(x) } });
  const sig = Buffer.from(notice.proof, 'base64url');
  if (sig.toString('base64url') !== notice.proof || !crypto.verify(null, material(x).bytes, pub, sig)) invalid();
  return notice;
}

function releaseItem(notice) {
  const x = notice.release;
  const { v, bytes } = material(x);
  return { k: Buffer.from(signer(x), 'base64url'), salt: Buffer.from(salt), seq: x.seq, v,
    sign(message) {
      if (!bytes.equals(message)) invalid();
      return Buffer.from(notice.proof, 'base64url');
    } };
}
function decodeItem(item, trust, now = Date.now()) {
  if (!Buffer.isBuffer(item?.v) || item.v.length > 768 || !Buffer.isBuffer(item.sig)
    || item.sig.length !== 64 || !Buffer.isBuffer(item.k) || !item.k.equals(Buffer.from(signer(trust), 'base64url'))
    || !Buffer.isBuffer(item.salt) || !item.salt.equals(salt)) invalid();
  const release = JSON.parse(item.v.toString('utf8'));
  if (release?.seq !== item.seq || !material(release).v.equals(item.v)) invalid();
  return validateNotice({ release, proof: item.sig.toString('base64url') }, trust, now);
}

// This envelope is local only. It binds a public notice to one registered
// Cell, and can represent only an update. The Cell signs the host request.
function releaseUpdate(notice, cellKey) {
  const { controllerKey, authorityKey, softwareVersion } = notice.release;
  const id = crypto.createHash('sha256').update(JSON.stringify([notice.proof, cellKey])).digest('hex').slice(0, 32);
  return { version: 2, id, action: 'update', cellKey, controllerKey, authorityKey, targetVersion: softwareVersion, notice };
}
function verifyReleaseUpdate(value, anchor, now) {
  validateNotice(value.notice, anchor, now);
  const expected = releaseUpdate(value.notice, anchor.cellKey);
  if (!key(anchor.cellKey) || !exact(value, Object.keys(expected))
    || Object.keys(expected).some(k => expected[k] !== value[k])) invalid();
  return value;
}

module.exports = { announce, validateNotice, releaseItem, decodeItem, targetForRelease,
  releaseSalt: () => Buffer.from(salt), releaseUpdate, verifyReleaseUpdate };
