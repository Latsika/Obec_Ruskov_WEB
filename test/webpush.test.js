'use strict';
// Overenie šifrovania Web Push oficiálnym testovacím vektorom z RFC 8291 (sekcia 5 / príloha A).
const assert = require('node:assert');
const wp = require('../lib/webpush');
const u = (s) => Buffer.from(s, 'base64url');
const out = wp.encrypt('When I grow up, I want to be a watermelon',
  'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', 'BTBZMqHH6r4Tts7J_aSIgg',
  { asPrivate: u('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'), salt: u('DGv6ra1nlYgDCS1FRnbzlw') });
assert.strictEqual(out.toString('base64url'),
  'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml' +
  'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT' +
  'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
assert.ok(wp.validEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
assert.ok(!wp.validEndpoint('https://169.254.169.254/latest'));
assert.ok(!wp.validEndpoint('http://fcm.googleapis.com/x'));
console.log('✓ Web Push: šifrovanie zodpovedá RFC 8291, ochrana proti SSRF funguje');
