'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);

// ---------- Heslá: scrypt (pamäťovo náročný, odolný voči GPU útokom) ----------
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 96 * 1024 * 1024 };

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password.normalize('NFKC'), salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  try {
    const [alg, N, r, p, saltB64, hashB64] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = await scrypt(password.normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length,
      { N: +N, r: +r, p: +p, maxmem: SCRYPT.maxmem });
    return crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}

// Hash, ktorý sa použije, keď používateľ neexistuje – aby odpoveď trvala rovnako dlho
// (útočník tak nezistí, ktoré e-maily sú registrované).
let dummyHash = null;
async function burnPasswordTime(password) {
  if (!dummyHash) dummyHash = await hashPassword('dummy-password-for-timing');
  await verifyPassword(password, dummyHash);
}

const COMMON = new Set(['123456789012', 'password1234', 'heslo1234567', 'qwertyuiopas', 'ruskov123456', 'administrator', '111111111111']);
function passwordProblem(pw, email = '') {
  if (typeof pw !== 'string' || pw.length < 12) return 'Heslo musí mať aspoň 12 znakov.';
  if (pw.length > 200) return 'Heslo je príliš dlhé.';
  if (COMMON.has(pw.toLowerCase())) return 'Toto heslo je príliš bežné.';
  if (email && pw.toLowerCase().includes(email.split('@')[0].toLowerCase())) return 'Heslo nesmie obsahovať váš e-mail.';
  if (new Set(pw).size < 5) return 'Heslo je príliš jednoduché.';
  return null;
}

const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

// ---------- Rate limiting (pamäťový, posuvné okno) ----------
function createLimiter({ windowMs, max }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, arr] of hits) if (!arr.length || now - arr[arr.length - 1] > windowMs) hits.delete(k);
  }, windowMs).unref();
  return {
    hit(key) {
      const now = Date.now();
      const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
      arr.push(now);
      hits.set(key, arr);
      return { allowed: arr.length <= max, retryAfterSec: Math.ceil((windowMs - (now - arr[0])) / 1000) };
    },
    reset(key) { hits.delete(key); },
  };
}

// GDPR: do auditného logu ukladáme len skrátenú IP (posledný oktet / posledných 80 bitov vynulované).
function anonymizeIp(ip = '') {
  ip = ip.replace(/^::ffff:/, '');
  if (ip.includes('.')) return ip.split('.').slice(0, 3).concat('0').join('.');
  if (ip.includes(':')) return ip.split(':').slice(0, 3).join(':') + '::';
  return 'unknown';
}

function securityHeaders(res, { prod }) {
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: blob:",
    "media-src 'self' blob:", "connect-src 'self'", "font-src 'self'", "object-src 'none'",
    "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
    ...(prod ? ['upgrade-insecure-requests'] : []),
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (prod) res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
}

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]{1,190}\.[a-z]{2,24}$/i;
const cleanText = (s, max = 500) => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);

module.exports = {
  hashPassword, verifyPassword, burnPasswordTime, passwordProblem,
  randomToken, sha256, createLimiter, anonymizeIp, securityHeaders, EMAIL_RE, cleanText,
};
