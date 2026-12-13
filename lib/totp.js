'use strict';
// TOTP (RFC 6238) – 6-miestne kódy z aplikácie (Google Authenticator, Microsoft Authenticator, Aegis, 1Password…)
const crypto = require('node:crypto');
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(buf) {
  let bits = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0');
  let out = ''; for (let i = 0; i < bits.length; i += 5) out += A[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}
function unbase32(s) {
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = ''; for (const c of clean) bits += A.indexOf(c).toString(2).padStart(5, '0');
  const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
function hotp(key, counter, digits = 6) {
  const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(c).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, '0');
}
const step = (t = Date.now()) => Math.floor(t / 1000 / 30);
const generateSecret = () => base32(crypto.randomBytes(20));

/** Overí kód v okne ±1 krok (tolerancia hodín ±30 s). Vráti použitý krok alebo null. Kód z už použitého kroku odmietne (replay). */
function verify(secretB32, code, lastUsedStep = -1, t = Date.now()) {
  if (!/^\d{6}$/.test(String(code))) return null;
  const key = unbase32(secretB32); const now = step(t);
  for (const s of [now, now - 1, now + 1]) {
    if (s <= lastUsedStep) continue;
    const exp = hotp(key, s);
    if (crypto.timingSafeEqual(Buffer.from(exp), Buffer.from(String(code)))) return s;
  }
  return null;
}
const uri = (secret, account, issuer = 'Obec Ruskov') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

module.exports = { base32, unbase32, hotp, verify, generateSecret, uri, step };
