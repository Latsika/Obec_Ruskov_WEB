'use strict';
// Integračný test API: spustí server s dočasnými dátami a overí kľúčové scenáre.
const { spawn } = require('node:child_process');
const assert = require('node:assert');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const totp = require('../lib/totp');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruskov-test-'));
const PORT = 3900 + Math.floor(Math.random() * 90); const B = `http://localhost:${PORT}`;
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BACKUP_DIR: path.join(dir, 'backups'), ADMIN_PASSWORD: 'Admin-Test-Heslo-2026', SEED_DEMO: '1' }, stdio: 'pipe' });

function client() {
  let cookie = ''; let csrf = null;
  const call = async (method, url, body) => {
    const headers = { Cookie: cookie };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (csrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
    const r = await fetch(B + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const data = await r.json().catch(() => null);
    return { status: r.status, data };
  };
  return { call, async refresh() { const r = await call('GET', '/api/me'); csrf = r.data.csrf; return r.data; } };
}
const nextWorkday = () => { const d = new Date(); do d.setDate(d.getDate() + 1); while ([0, 4, 6].includes(d.getDay())); return d.toISOString().slice(0, 10); }; // matrika nemá Št

(async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(B + '/api/health'); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
  const anon = client();
  // 1) počet kusov predlžuje termín
  const day = nextWorkday();
  const s1 = (await anon.call('GET', `/api/booking/slots?service=2&date=${day}&qty=1`)).data;
  const s10 = (await anon.call('GET', `/api/booking/slots?service=2&date=${day}&qty=10`)).data;
  assert.strictEqual(s1.duration, 15); assert.strictEqual(s10.duration, 80);
  assert.ok(s1.slots.length > s10.slots.length, 'dlhší termín má menej možných začiatkov');
  // 2) občan si rezervuje 10 strán
  const cit = client();
  assert.strictEqual((await cit.call('POST', '/api/auth/register', { name: 'Test Občan', email: 'obcan@test.sk', password: 'dlhe testovacie heslo 1', consent: true })).status, 201);
  await cit.refresh();
  const t = s10.slots[0].time;
  const bk = await cit.call('POST', '/api/bookings', { service_id: 2, date: day, time: t, quantity: 10 });
  assert.strictEqual(bk.status, 201, JSON.stringify(bk.data));
  assert.strictEqual(bk.data.end_min - bk.data.start_min, 80); assert.strictEqual(bk.data.quantity, 10);
  const again = await cit.call('POST', '/api/bookings', { service_id: 1, date: day, time: t, quantity: 1 });
  assert.strictEqual(again.status, 409, 'obsadený čas sa nesmie dať rezervovať');
  // 3) občan nemá prístup do Zastupiteľstva
  assert.strictEqual((await cit.call('GET', '/api/council/threads')).status, 403);
  // 4) administrátor bez 2FA je obmedzený, po nastavení TOTP má prístup
  const adm = client();
  const l = await adm.call('POST', '/api/auth/login', { email: 'admin@ruskov.local', password: 'Admin-Test-Heslo-2026' });
  assert.strictEqual(l.data.setup2fa, true, JSON.stringify(l));
  await adm.refresh();
  assert.strictEqual((await adm.call('GET', '/api/admin/users')).status, 403);
  const setup = (await adm.call('POST', '/api/mfa/totp/setup')).data;
  const secret = setup.secret.replace(/ /g, ''); assert.ok(setup.qrSvg.startsWith('<svg'));
  const en = await adm.call('POST', '/api/mfa/totp/enable', { code: totp.hotp(totp.unbase32(secret), totp.step()) });
  assert.strictEqual(en.data.recoveryCodes.length, 10);
  assert.strictEqual((await adm.call('GET', '/api/admin/users')).status, 200);
  // 5) ďalšie prihlásenie vyžaduje 2. faktor; záložný kód funguje iba raz
  const adm2 = client();
  const l2 = await adm2.call('POST', '/api/auth/login', { email: 'admin@ruskov.local', password: 'Admin-Test-Heslo-2026' });
  assert.strictEqual(l2.data.mfa, true);
  assert.strictEqual((await adm2.call('POST', '/api/auth/mfa/totp', { token: l2.data.token, code: '000000' })).status, 401);
  assert.strictEqual((await adm2.call('POST', '/api/auth/mfa/totp', { token: l2.data.token, code: en.data.recoveryCodes[0] })).status, 200);
  const adm3 = client();
  const l3 = await adm3.call('POST', '/api/auth/login', { email: 'admin@ruskov.local', password: 'Admin-Test-Heslo-2026' });
  assert.strictEqual((await adm3.call('POST', '/api/auth/mfa/totp', { token: l3.data.token, code: en.data.recoveryCodes[0] })).status, 401, 'záložný kód nesmie fungovať 2×');
  // 6) pozvánka poslanca
  await adm.refresh();
  const inv = await adm.call('POST', '/api/admin/invites', { name: 'Test Poslanec', email: 'poslanec@test.sk', role: 'deputy' });
  const token = inv.data.link.split('#')[1];
  const dep = client();
  assert.strictEqual((await dep.call('POST', '/api/invite/accept', { token, password: 'zelene pole pri lese 9', consent: true })).data.setup2fa, true);
  await dep.refresh();
  assert.strictEqual((await dep.call('GET', '/api/council/threads')).status, 403, 'bez 2FA nesmie poslanec do Zastupiteľstva');
  assert.strictEqual((await dep.call('POST', '/api/invite/accept', { token, password: 'zelene pole pri lese 9', consent: true })).status, 400, 'odkaz je jednorazový');
  // 7) podnet bez prihlásenia → Zastupiteľstvo, sledovanie podľa kódu a kľúča
  const form = (await anon.call('GET', '/api/podnety/form')).data;
  assert.strictEqual((await anon.call('POST', '/api/podnety', { token: form.token, subject: 'Rýchly robot', body: 'xxxxxxxxxxxx' })).status, 400, 'príliš rýchle odoslanie = robot');
  await new Promise((r) => setTimeout(r, 3200));
  assert.strictEqual((await anon.call('POST', '/api/podnety', { token: form.token, website: 'spam', subject: 'Spam', body: 'xxxxxxxxxxxx' })).status, 400, 'skryté pole');
  const pn = await anon.call('POST', '/api/podnety', { token: form.token, category: 'Osvetlenie', subject: 'Nesvieti lampa', body: 'Pri kostole nesvieti lampa už týždeň.' });
  assert.strictEqual(pn.status, 201, JSON.stringify(pn.data));
  const st = await anon.call('POST', '/api/podnety/status', { code: pn.data.code, key: pn.data.key });
  assert.strictEqual(st.data.status, 'prijaty');
  assert.strictEqual((await anon.call('POST', '/api/podnety/status', { code: pn.data.code, key: 'zly-kluc' })).status, 404);
  // admin (s 2FA) vidí podnet v Zastupiteľstve, zmení stav s odôvodnením
  await adm.refresh();
  const list = (await adm.call('GET', '/api/council/podnety')).data.podnety;
  assert.ok(list.some((p) => p.code === pn.data.code));
  const pid = list.find((p) => p.code === pn.data.code).id;
  assert.strictEqual((await adm.call('POST', `/api/council/podnety/${pid}/status`, { status: 'odlozeny', reason: '' })).status, 400, 'odloženie bez odôvodnenia');
  assert.strictEqual((await adm.call('POST', `/api/council/podnety/${pid}/status`, { status: 'v_rieseni', reason: 'Objednaná oprava' })).status, 200);
  // 8) poistky v databáze: zmazanie a prepísanie sú zablokované aj priamym SQL
  process.removeAllListeners('warning');
  const { DatabaseSync } = require('node:sqlite');
  const raw = new DatabaseSync(path.join(dir, 'ruskov.db'));
  assert.throws(() => raw.exec('DELETE FROM podnety'), /nedá zmazať/);
  assert.throws(() => raw.exec("UPDATE podnety SET body = 'prepísané'"), /nedá meniť/);
  assert.throws(() => raw.exec('DELETE FROM council_ledger'), /nemenný/);
  assert.throws(() => raw.exec('DELETE FROM council_messages'), /nedá zmazať/);
  raw.close();
  const ver = (await adm.call('POST', '/api/council/ledger/verify')).data;
  assert.strictEqual(ver.ok, true, JSON.stringify(ver.problems));
  console.log('✓ API: počet kusov, kolízie termínov, povinné 2FA, záložné kódy, pozvánky, Zastupiteľstvo, podnety bez prihlásenia, nemenný register');
})().catch((e) => { console.error('✗', e.message); process.exitCode = 1; }).finally(() => { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
