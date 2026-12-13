'use strict';
/*
 * Passkey / WebAuthn (Level 2) bez knižníc – prihlásenie odtlačkom prsta, Face ID, Windows Hello alebo PIN zariadenia.
 * Súkromný kľúč nikdy neopustí zariadenie; server uchováva iba verejný kľúč. Vyžadujeme overenie používateľa (UV).
 * Podporované algoritmy: ES256 (-7), RS256 (-257). Atestácia: „none“ (netreba identifikovať výrobcu).
 */
const crypto = require('node:crypto');
const b64u = (b) => Buffer.from(b).toString('base64url');
const unb64u = (s) => Buffer.from(String(s || ''), 'base64url');
const sha256 = (d) => crypto.createHash('sha256').update(d).digest();

// ---------- minimálny CBOR dekóder (RFC 8949) – stačí na attestationObject a COSE kľúč
function cbor(buf, pos = 0) {
  const ib = buf[pos++]; const major = ib >> 5; let ai = ib & 31; let len;
  if (ai < 24) len = ai;
  else if (ai === 24) len = buf[pos++];
  else if (ai === 25) { len = buf.readUInt16BE(pos); pos += 2; }
  else if (ai === 26) { len = buf.readUInt32BE(pos); pos += 4; }
  else if (ai === 27) { len = Number(buf.readBigUInt64BE(pos)); pos += 8; }
  else throw new Error('CBOR: nepodporovaná dĺžka');
  switch (major) {
    case 0: return { value: len, pos };
    case 1: return { value: -1 - len, pos };
    case 2: return { value: buf.subarray(pos, pos + len), pos: pos + len };
    case 3: return { value: buf.subarray(pos, pos + len).toString('utf8'), pos: pos + len };
    case 4: { const arr = []; for (let i = 0; i < len; i++) { const r = cbor(buf, pos); arr.push(r.value); pos = r.pos; } return { value: arr, pos }; }
    case 5: { const m = new Map(); for (let i = 0; i < len; i++) { const k = cbor(buf, pos); const v = cbor(buf, k.pos); m.set(k.value, v.value); pos = v.pos; } return { value: m, pos }; }
    case 7: return { value: ai === 20 ? false : ai === 21 ? true : null, pos };
    default: throw new Error('CBOR: nepodporovaný typ');
  }
}

function parseAuthData(ad) {
  if (ad.length < 37) throw new Error('Krátke authenticatorData');
  const out = { rpIdHash: ad.subarray(0, 32), flags: ad[32], signCount: ad.readUInt32BE(33) };
  out.up = !!(out.flags & 0x01); out.uv = !!(out.flags & 0x04);
  if (out.flags & 0x40) {
    const idLen = ad.readUInt16BE(53);
    out.credId = ad.subarray(55, 55 + idLen);
    const { value: cose, pos } = cbor(ad, 55 + idLen);
    out.cose = cose; out.coseBytes = ad.subarray(55 + idLen, pos);
  }
  return out;
}

function coseToKey(cose) {
  const kty = cose.get(1); const alg = cose.get(3);
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) {
    return { alg, key: crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(cose.get(-2)), y: b64u(cose.get(-3)) }, format: 'jwk' }) };
  }
  if (kty === 3 && alg === -257) {
    return { alg, key: crypto.createPublicKey({ key: { kty: 'RSA', n: b64u(cose.get(-1)), e: b64u(cose.get(-2)) }, format: 'jwk' }) };
  }
  throw new Error('Nepodporovaný typ kľúča zariadenia');
}

function checkClientData(clientDataB64, type, challenge, origin) {
  const raw = unb64u(clientDataB64); const cd = JSON.parse(raw.toString('utf8'));
  if (cd.type !== type) throw new Error('Nesprávny typ operácie');
  if (cd.challenge !== challenge) throw new Error('Výzva nesúhlasí (možný replay)');
  if (cd.origin !== origin) throw new Error('Nesprávny pôvod požiadavky');
  return raw;
}

/** Overenie registrácie nového passkey. Vráti údaje na uloženie. */
function verifyRegistration(cred, { challenge, origin, rpId }) {
  checkClientData(cred.response?.clientDataJSON, 'webauthn.create', challenge, origin);
  const att = cbor(unb64u(cred.response?.attestationObject)).value;
  const ad = parseAuthData(att.get('authData'));
  if (!ad.rpIdHash.equals(sha256(rpId))) throw new Error('Nesprávna doména (rpId)');
  if (!ad.up || !ad.uv) throw new Error('Zariadenie neoverilo používateľa (odtlačok/PIN)');
  if (!ad.credId) throw new Error('Chýbajú údaje o kľúči');
  const { alg, key } = coseToKey(ad.cose);
  return { id: b64u(ad.credId), publicKey: key.export({ format: 'der', type: 'spki' }).toString('base64'), alg, signCount: ad.signCount };
}

/** Overenie prihlásenia passkey. stored = { public_key, alg, sign_count } */
function verifyAssertion(cred, stored, { challenge, origin, rpId }) {
  const cdRaw = checkClientData(cred.response?.clientDataJSON, 'webauthn.get', challenge, origin);
  const adRaw = unb64u(cred.response?.authenticatorData);
  const ad = parseAuthData(adRaw);
  if (!ad.rpIdHash.equals(sha256(rpId))) throw new Error('Nesprávna doména (rpId)');
  if (!ad.up || !ad.uv) throw new Error('Zariadenie neoverilo používateľa');
  const key = crypto.createPublicKey({ key: Buffer.from(stored.public_key, 'base64'), format: 'der', type: 'spki' });
  const data = Buffer.concat([adRaw, sha256(cdRaw)]);
  const sig = unb64u(cred.response?.signature);
  const ok = stored.alg === -7 ? crypto.verify('sha256', data, { key, dsaEncoding: 'der' }, sig) : crypto.verify('sha256', data, key, sig);
  if (!ok) throw new Error('Neplatný podpis zariadenia');
  if ((stored.sign_count > 0 || ad.signCount > 0) && ad.signCount <= stored.sign_count) throw new Error('Počítadlo podpisov nesedí – možná kópia kľúča');
  return { signCount: ad.signCount };
}

module.exports = { cbor, parseAuthData, verifyRegistration, verifyAssertion, b64u, unb64u };
