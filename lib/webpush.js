'use strict';
/*
 * Web Push bez externých knižníc.
 *  - VAPID (RFC 8292): server sa push službe preukazuje podpísaným JWT (ES256).
 *  - Šifrovanie obsahu (RFC 8291, aes128gcm): text notifikácie je šifrovaný end-to-end,
 *    push služba (Google/Mozilla/Apple) ho nevie prečítať – dôležité pre GDPR.
 */
const crypto = require('node:crypto');
const https = require('node:https');

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (s) => Buffer.from(String(s), 'base64url');

// Povolené push služby – ochrana proti SSRF (server neodošle požiadavku na ľubovoľnú adresu)
const ALLOWED_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/,
  /\.push\.apple\.com$/, /\.notify\.windows\.com$/, /^push\.services\.mozilla\.com$/];
function validEndpoint(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && ALLOWED_HOSTS.some((re) => re.test(u.hostname)); } catch { return false; }
}

function generateVapidKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const pub = publicKey.export({ format: 'jwk' });
  return { publicKey: b64u(Buffer.concat([Buffer.from([4]), unb64u(pub.x), unb64u(pub.y)])), privateJwk: jwk };
}

function vapidHeader(endpoint, keys, subject) {
  const aud = new URL(endpoint).origin;
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const key = crypto.createPrivateKey({ key: keys.privateJwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${payload}.${b64u(sig)}, k=${keys.publicKey}`;
}

// RFC 8291 – voliteľné parametre asPrivate/salt slúžia iba na overenie testovacím vektorom
function encrypt(payload, p256dh, auth, { asPrivate, salt } = {}) {
  const uaPublic = unb64u(p256dh); const authSecret = unb64u(auth);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new Error('Neplatné kľúče odberu');
  const ecdh = crypto.createECDH('prime256v1');
  if (asPrivate) ecdh.setPrivateKey(asPrivate); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  salt = salt || crypto.randomBytes(16);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

/** Odošle notifikáciu. Vráti { ok, gone } – gone=true znamená, že odber zanikol a treba ho zmazať. */
function send(sub, data, keys, subject, { ttl = 3600, urgency = 'high', topic } = {}) {
  return new Promise((resolve) => {
    if (!validEndpoint(sub.endpoint)) return resolve({ ok: false, gone: true, error: 'nepovolená push služba' });
    let body;
    try { body = encrypt(JSON.stringify(data), sub.p256dh, sub.auth); } catch (e) { return resolve({ ok: false, gone: true, error: e.message }); }
    const headers = { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', 'Content-Length': body.length,
      TTL: String(ttl), Urgency: urgency, Authorization: vapidHeader(sub.endpoint, keys, subject) };
    if (topic) headers.Topic = topic.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32); // novšia správa nahradí staršiu s rovnakou témou
    const req = https.request(sub.endpoint, { method: 'POST', headers, timeout: 10_000 }, (res) => {
      res.resume();
      resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, gone: res.statusCode === 404 || res.statusCode === 410, status: res.statusCode });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ ok: false, gone: false, error: e.message }));
    req.end(body);
  });
}

module.exports = { generateVapidKeys, encrypt, send, validEndpoint, vapidHeader };
