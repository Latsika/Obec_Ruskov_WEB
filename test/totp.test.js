'use strict';
// RFC 6238 príloha B – testovacie vektory (SHA-1, kľúč "12345678901234567890"), posledných 6 číslic
const assert = require('node:assert');
const t = require('../lib/totp');
const key = Buffer.from('12345678901234567890');
for (const [time, code] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']]) {
  assert.strictEqual(t.hotp(key, Math.floor(time / 30)), code, `čas ${time}`);
}
const sec = t.base32(key);
assert.strictEqual(sec, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
assert.strictEqual(t.verify(sec, '287082', -1, 59_000), 1);
assert.strictEqual(t.verify(sec, '287082', 1, 59_000), null, 'opakované použitie kódu musí zlyhať');
console.log('✓ TOTP: zodpovedá RFC 6238, opakované použitie kódu je zablokované');
