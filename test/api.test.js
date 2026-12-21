'use strict';
// Integračný test API: spustí server s dočasnými dátami a overí kľúčové scenáre.
const { spawn } = require('node:child_process');
const assert = require('node:assert');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const totp = require('../lib/totp');
const http = require('node:http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruskov-test-'));
const PORT = 3900 + Math.floor(Math.random() * 90); const B = `http://localhost:${PORT}`;
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, BACKUP_DIR: path.join(dir, 'backups'), ADMIN_PASSWORD: 'Admin-Test-Heslo-2026', SEED_DEMO: '1', API_RATE_PER_MIN: '5000' }, stdio: 'pipe' });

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
  // POST s podvrhnutou hlavičkou Host (fetch ju nedovolí zmeniť, preto node:http)
  const postWithHost = (url, body, host) => new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(B + url, { method: 'POST', headers: { Host: host, Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let out = ''; res.on('data', (c) => { out += c; }); res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(out || 'null') }));
    });
    req.on('error', reject); req.end(data);
  });
  // surové telo (napr. CSV súbor)
  const upload = async (url, text, method = 'POST') => {
    const r = await fetch(B + url, { method, headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'text/csv' }, body: text });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  // stiahnutie binárneho súboru (hlavičky + telo)
  const raw = async (method, url) => { const r = await fetch(B + url, { method, headers: { Cookie: cookie } }); return { status: r.status, headers: r.headers, body: Buffer.from(await r.arrayBuffer()) }; };
  return { call, postWithHost, upload, raw, async refresh() { const r = await call('GET', '/api/me'); csrf = r.data.csrf; return r.data; } };
}
// E-maily na localhoste končia ako .eml v DATA_DIR/outbox; počká, kým ich je pre adresu aspoň `count`.
async function waitForMail(to, count) {
  const outbox = path.join(dir, 'outbox');
  const decode = (s) => s.replace(/=\?UTF-8\?B\?([^?]+)\?=(\r\n )?/g, (_, b) => Buffer.from(b, 'base64').toString('utf8'));
  for (let i = 0; i < 50; i++) {
    const mails = (fs.existsSync(outbox) ? fs.readdirSync(outbox).sort() : []).map((f) => {
      const [head, body] = fs.readFileSync(path.join(outbox, f), 'utf8').split('\r\n\r\n');
      const field = (n) => (head.match(new RegExp(`^${n}: (.*(?:\\r\\n .*)*)`, 'm')) || [])[1] || '';
      return { to: field('To'), subject: decode(field('Subject')), text: Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8') };
    }).filter((m) => m.to === to);
    if (mails.length >= count) return mails;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`E-mail pre ${to} neprišiel (čakám ${count}).`);
}
const nextWorkday =() => { const d = new Date(); do d.setDate(d.getDate() + 1); while ([0, 4, 6].includes(d.getDay())); return d.toISOString().slice(0, 10); }; // matrika nemá Št

(async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(B + '/api/health'); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
  const anon = client();
  // 1) počet kusov predlžuje termín
  const day = nextWorkday();
  const s1 = (await anon.call('GET', `/api/booking/slots?service=2&date=${day}&qty=1`)).data;
  const s10 = (await anon.call('GET', `/api/booking/slots?service=2&date=${day}&qty=10`)).data;
  assert.strictEqual(s1.duration, 15); assert.strictEqual(s10.duration, 80);
  assert.ok(s1.slots.length > s10.slots.length, 'dlhší termín má menej možných začiatkov');
  // 2) registrácia: konto je neaktívne, kým občan neklikne na odkaz z e-mailu
  const cit = client();
  const reg = { name: 'Test Občan', email: 'obcan@test.sk', password: 'dlhe testovacie heslo 1', consent: true };
  assert.strictEqual((await cit.call('POST', '/api/auth/register', reg)).status, 201);
  assert.strictEqual((await cit.refresh()).user, null, 'po registrácii nie je občan prihlásený');
  const login = () => cit.call('POST', '/api/auth/login', { email: reg.email, password: reg.password });
  const blocked = await login();
  assert.strictEqual(blocked.status, 403); assert.strictEqual(blocked.data.code, 'email_unverified');
  const mail1 = await waitForMail(reg.email, 1);
  assert.match(mail1[0].subject, /Potvrďte svoju e-mailovú adresu/);
  const verifyToken = mail1[0].text.match(/\/overenie#([\w-]+)/)[1];
  // rovnaká odpoveď pri existujúcej adrese; majiteľovi príde ďalší odkaz (konto ešte nie je overené)
  assert.strictEqual((await anon.call('POST', '/api/auth/register', { ...reg, name: 'Niekto Iný' })).status, 201);
  // opätovné poslanie: neznáma adresa má rovnakú odpoveď; limit 3 za hodinu na adresu
  assert.strictEqual((await anon.call('POST', '/api/auth/verify/resend', { email: 'nikto@test.sk' })).status, 200);
  assert.strictEqual((await anon.call('POST', '/api/auth/verify/resend', { email: reg.email })).status, 200);
  assert.strictEqual((await anon.call('POST', '/api/auth/verify/resend', { email: reg.email })).status, 429, 'najviac 3 odkazy za hodinu');
  assert.strictEqual((await waitForMail(reg.email, 3)).length, 3);
  assert.strictEqual((await anon.call('POST', '/api/auth/verify', { token: 'zly-token' })).status, 400);
  assert.strictEqual((await anon.call('POST', '/api/auth/verify', { token: verifyToken })).status, 200);
  assert.strictEqual((await anon.call('POST', '/api/auth/verify', { token: verifyToken })).status, 400, 'odkaz je jednorazový');
  assert.strictEqual((await login()).status, 200);
  // overené konto: registrácia s jeho adresou pošle iba upozornenie, nie odkaz
  assert.strictEqual((await anon.call('POST', '/api/auth/register', { ...reg, email: 'MATRIKA@ruskov.local' })).status, 201);
  const notice = await waitForMail('matrika@ruskov.local', 1);
  assert.match(notice[0].subject, /Pokus o registráciu/); assert.doesNotMatch(notice[0].text, /overenie#/);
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
  // odkaz v pozvánke sa nesmie dať presmerovať podvrhnutou hlavičkou Host
  const inv = await adm.postWithHost('/api/admin/invites', { name: 'Test Poslanec', email: 'poslanec@test.sk', role: 'deputy' }, 'utocnik.example');
  assert.strictEqual(inv.status, 201, JSON.stringify(inv.data));
  assert.ok(inv.data.link.startsWith(`http://localhost:${PORT}/aktivacia#`), inv.data.link);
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
  // 9) viac oddelení na jedného zamestnanca (ukážkový Tomáš Varga: Dane a majetok + Stavebný úrad)
  const staffLogin = async (email) => { const c = client(); assert.strictEqual((await c.call('POST', '/api/auth/login', { email, password: 'Zamestnanec-2026!' })).status, 200); await c.refresh(); return c; };
  const varga = await staffLogin('majetok@ruskov.local'); const matrikarka = await staffLogin('matrika@ruskov.local');
  const vargaId = (await varga.refresh()).user.id;
  const vMeta = (await varga.call('GET', '/api/staff/services')).data;
  assert.strictEqual(vMeta.departments.length, 2, 'Varga vidí obe svoje oddelenia');
  assert.strictEqual((await matrikarka.call('GET', '/api/staff/services')).data.departments.length, 1);
  const stavebny = vMeta.departments.find((d) => d.name.startsWith('Stavebný')).id;
  const matrikaId = (await adm.call('GET', '/api/admin/users')).data.departments.find((d) => d.name.startsWith('Matrika')).id;
  const svcBody = { name: 'Konzultácia – test viac oddelení', duration_min: 15, buffer_min: 0, staff: [vargaId] };
  const svc = await varga.call('POST', '/api/staff/services', { ...svcBody, department_id: stavebny });
  assert.strictEqual(svc.status, 201, JSON.stringify(svc.data));
  assert.strictEqual((await varga.call('POST', '/api/staff/services', { ...svcBody, department_id: matrikaId })).status, 403, 'na cudzom oddelení nie');
  assert.strictEqual((await matrikarka.call('PUT', `/api/staff/services/${svc.data.id}`, { ...svcBody, department_id: stavebny })).status, 404);
  // telefonická objednávka u Vargu na službu Stavebného úradu
  const avail = (await varga.call('GET', `/api/booking/availability?service=${svc.data.id}&days=21`)).data.days.find((d) => d.free > 0);
  const slot = (await varga.call('GET', `/api/booking/slots?service=${svc.data.id}&date=${avail.date}`)).data.slots[0];
  const phone = await varga.call('POST', '/api/staff/bookings', { service_id: svc.data.id, date: avail.date, time: slot.time, guest_name: 'Telefonický Občan' });
  assert.strictEqual(phone.status, 201, JSON.stringify(phone.data));
  // admin odoberie Stavebný úrad: termín ostane a príde v zozname na presun, Varga už službu nevybavuje
  const vRow = (await adm.call('GET', '/api/admin/users')).data.users.find((u) => u.id === vargaId);
  const keep = vRow.departments.filter((d) => d.department_id !== stavebny);
  const put = await adm.call('PUT', `/api/admin/users/${vargaId}/departments`, { departments: keep });
  assert.strictEqual(put.status, 200, JSON.stringify(put.data));
  assert.deepStrictEqual(put.data.toReassign.map((b) => b.code), [phone.data.code]);
  assert.ok(!(await adm.call('GET', '/api/staff/services')).data.services.find((s) => s.id === svc.data.id).staff.includes(vargaId));
  assert.strictEqual((await varga.call('GET', '/api/staff/services')).data.departments.length, 1);
  const depUser = (await adm.call('GET', '/api/admin/users')).data.users.find((u) => u.role === 'deputy');
  assert.strictEqual((await adm.call('PUT', `/api/admin/users/${depUser.id}/departments`, { departments: [{ department_id: stavebny }] })).status, 400, 'poslanec nemá oddelenie');
  // pozvánka zamestnanca s oddelením: pozícia patrí k oddeleniu; poslanec oddelenie nedostane
  const invEmp = await adm.call('POST', '/api/admin/invites', { name: 'Nová Referentka', email: 'referentka@test.sk', role: 'employee', department_id: stavebny, title: 'referentka' });
  assert.strictEqual(invEmp.status, 201, JSON.stringify(invEmp.data));
  await adm.call('POST', '/api/admin/invites', { name: 'Ďalší Poslanec', email: 'poslanec2@test.sk', role: 'deputy', department_id: stavebny });
  const after = (await adm.call('GET', '/api/admin/users')).data.users;
  assert.deepStrictEqual(after.find((u) => u.email === 'referentka@test.sk').departments, [{ department_id: stavebny, title: 'referentka' }]);
  assert.deepStrictEqual(after.find((u) => u.email === 'poslanec2@test.sk').departments, []);
  // 9b) Kontakty na zamestnancov: spravuje iba admin, fotka iba so súhlasom a bez skrytých údajov, e-mail zakódovaný
  const pub = (await anon.call('GET', '/api/contacts')).data;
  assert.ok(pub.contacts.length >= 4, 'ukážkové kontakty');
  assert.deepStrictEqual(pub.departments.map((d) => d.slug), ['vedenie-obce', 'matrika', 'stavebny-urad', 'dane-majetok', 'socialna-starostlivost', 'skolska-jedalen', 'prevadzka-udrzba'], 'oddelenia podľa obecruskov.sk/kontakt');
  const vedenieId = pub.departments[0].id;
  assert.deepStrictEqual((await anon.call('GET', '/api/departments')).data.departments.map((d) => d.slug), ['matrika', 'stavebny-urad', 'dane-majetok'], 'sekcia Úrad iba so záložkou');
  const jana = pub.contacts.find((c) => c.first_name === 'Jana');
  assert.strictEqual(jana.email, undefined, 'verejný zoznam neposiela e-mail ako text');
  assert.strictEqual(Buffer.from(jana.email_enc, 'base64').toString('utf8').split('').reverse().join(''), 'matrika@ruskov.local');
  assert.strictEqual(pub.contacts.find((c) => c.first_name === 'Tomáš').departments.length, 2, 'kontakt vo viacerých oddeleniach');
  assert.strictEqual((await matrikarka.call('GET', '/api/admin/contacts')).status, 403, 'zamestnanec kontakty nespravuje');
  assert.strictEqual((await matrikarka.call('POST', '/api/admin/contacts', { first_name: 'X', last_name: 'Y', position: 'Z' })).status, 403);
  const newContact = (body) => adm.call('POST', '/api/admin/contacts', body);
  assert.strictEqual((await newContact({ first_name: 'Eva', position: 'kontrolórka' })).status, 400, 'chýba priezvisko');
  assert.strictEqual((await newContact({ first_name: 'Eva', last_name: 'Test', position: 'kontrolórka', phone: 'volaj mi' })).status, 400, 'neplatný telefón');
  assert.strictEqual((await newContact({ first_name: 'Eva', last_name: 'Test', position: 'kontrolórka', email: 'nie-je-email' })).status, 400, 'neplatný e-mail');
  assert.strictEqual((await newContact({ first_name: 'Eva', last_name: 'Test', position: 'kontrolórka', department_ids: [9999] })).status, 400, 'neexistujúce oddelenie');
  assert.strictEqual((await newContact({ first_name: 'Eva', last_name: 'Test', position: 'kontrolórka' })).status, 400, 'oddelenie je povinné');
  const eva = await newContact({ degree: 'Mgr.', first_name: 'Eva', last_name: 'Test', position: 'hlavná kontrolórka', phone: '+421 55 123 45 67', email: 'Kontrolor@Ruskov.local', visible: false, department_ids: [vedenieId] });
  assert.strictEqual(eva.status, 201, JSON.stringify(eva.data));
  const evaId = eva.data.contact.id;
  assert.strictEqual(eva.data.contact.email, 'kontrolor@ruskov.local', 'admin vidí e-mail, uložený malými písmenami');
  assert.ok(!(await anon.call('GET', '/api/contacts')).data.contacts.some((c) => c.id === evaId), 'skrytý kontakt nie je verejný');
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xe0, 0x00, 0x07]), Buffer.from('JFIF\0'),
    Buffer.from([0xff, 0xe1, 0x00, 0x11]), Buffer.from('Exif\0\0GPS48.70N'), Buffer.from([0xff, 0xfe, 0x00, 0x08]), Buffer.from('autor!'),
    Buffer.from([0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0x33, 0xff, 0xd9])]);
  assert.strictEqual((await adm.upload(`/api/admin/contacts/${evaId}/photo`, jpeg, 'PUT')).status, 400, 'bez súhlasu sa fotka neuloží');
  assert.strictEqual((await adm.upload(`/api/admin/contacts/${evaId}/photo?consent=1`, Buffer.from('nie je obrázok'), 'PUT')).status, 400, 'iba JPG alebo PNG');
  assert.strictEqual((await matrikarka.upload(`/api/admin/contacts/${evaId}/photo?consent=1`, jpeg, 'PUT')).status, 403);
  const up = await adm.upload(`/api/admin/contacts/${evaId}/photo?consent=1`, jpeg, 'PUT');
  assert.strictEqual(up.status, 200, JSON.stringify(up.data));
  assert.ok(up.data.contact.photo && up.data.contact.photo_consent_at && up.data.contact.photo_consent_by_name, 'zaznamenaný súhlas (kedy a kto)');
  assert.strictEqual((await fetch(B + up.data.contact.photo)).status, 404, 'fotka skrytého kontaktu nie je verejná');
  assert.strictEqual((await adm.call('PUT', `/api/admin/contacts/${evaId}`, { first_name: 'Eva', last_name: 'Test', position: 'hlavná kontrolórka', visible: true, department_ids: [vedenieId] })).status, 200);
  const photoRes = await fetch(B + up.data.contact.photo);
  const stored = Buffer.from(await photoRes.arrayBuffer());
  assert.strictEqual(photoRes.headers.get('content-type'), 'image/jpeg');
  assert.ok(stored.includes(Buffer.from('JFIF')) && !stored.includes(Buffer.from('Exif')) && !stored.includes(Buffer.from('GPS')) && !stored.includes(Buffer.from('autor')), 'skryté údaje sú odstránené');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.alloc(13), Buffer.alloc(4),
    Buffer.from([0, 0, 0, 11]), Buffer.from('tEXtAuthor\0Jano'), Buffer.alloc(4), Buffer.from([0, 0, 0, 0]), Buffer.from('IEND'), Buffer.alloc(4)]);
  const upPng = await adm.upload(`/api/admin/contacts/${evaId}/photo?consent=1`, png, 'PUT');
  assert.strictEqual(upPng.status, 200, JSON.stringify(upPng.data));
  const pngStored = Buffer.from(await (await fetch(B + upPng.data.contact.photo)).arrayBuffer());
  assert.ok(pngStored.includes(Buffer.from('IHDR')) && !pngStored.includes(Buffer.from('Jano')), 'PNG bez textových údajov');
  assert.strictEqual((await fetch(B + up.data.contact.photo.replace(/\?.*/, ''))).status, 200, 'stará fotka je nahradená novou');
  const publicEva = (await anon.call('GET', '/api/contacts')).data.contacts.find((c) => c.id === evaId);
  assert.ok(publicEva.photo && publicEva.departments[0].slug === 'vedenie-obce', 'kontakt vo Vedení obce je verejný s fotkou');
  // oddelenia spravuje admin: nové, úprava, skrytie, zmazanie iba nepoužívaného
  assert.strictEqual((await matrikarka.call('GET', '/api/admin/departments')).status, 403, 'zamestnanec oddelenia nespravuje');
  const newDept = (body) => adm.call('POST', '/api/admin/departments', body);
  assert.strictEqual((await newDept({ name: '' })).status, 400, 'chýba názov');
  assert.strictEqual((await newDept({ name: 'Školská jedáleň' })).status, 400, 'rovnaký názov');
  assert.strictEqual((await newDept({ name: 'Knižnica', email: 'zle' })).status, 400, 'neplatný e-mail');
  const lib = await newDept({ name: 'Obecná knižnica', phone: '+421 55 000 00 09', email: 'kniznica@ruskov.local', agenda: 'Výpožičky\n\nPodujatia', on_home: false });
  assert.strictEqual(lib.status, 201, JSON.stringify(lib.data));
  assert.deepStrictEqual([lib.data.department.slug, lib.data.department.agenda], ['obecna-kniznica', ['Výpožičky', 'Podujatia']], 'slug bez diakritiky, prázdne riadky agendy sa vynechajú');
  const libId = lib.data.department.id;
  const libPub = (await anon.call('GET', '/api/contacts')).data.departments.find((d) => d.id === libId);
  assert.strictEqual(Buffer.from(libPub.email_enc, 'base64').toString('utf8').split('').reverse().join(''), 'kniznica@ruskov.local', 'spoločný e-mail oddelenia je zakódovaný');
  assert.ok(!(await anon.call('GET', '/api/departments')).data.departments.some((d) => d.id === libId), 'bez záložky v sekcii Úrad');
  assert.strictEqual((await adm.call('PUT', `/api/admin/departments/${libId}`, { name: 'Obecná knižnica', on_home: true })).status, 200);
  assert.ok((await anon.call('GET', '/api/departments')).data.departments.some((d) => d.id === libId), 'záložka v sekcii Úrad zapnutá');
  assert.strictEqual((await adm.call('PUT', `/api/admin/contacts/${evaId}`, { first_name: 'Eva', last_name: 'Test', position: 'hlavná kontrolórka', department_ids: [libId] })).status, 200);
  const delUsed = await adm.call('DELETE', `/api/admin/departments/${libId}`);
  assert.deepStrictEqual([delUsed.status, /kontakt/.test(delUsed.data.error)], [409, true], 'používané oddelenie sa nedá zmazať');
  assert.strictEqual((await adm.call('PUT', `/api/admin/departments/${libId}`, { name: 'Obecná knižnica', visible: false, on_home: true })).status, 200);
  const hiddenPub = (await anon.call('GET', '/api/contacts')).data;
  assert.ok(!hiddenPub.departments.some((d) => d.id === libId) && !hiddenPub.contacts.some((c) => c.id === evaId), 'skryté oddelenie a jeho kontakty nie sú verejné');
  assert.ok(!(await anon.call('GET', '/api/departments')).data.departments.some((d) => d.id === libId), 'skryté oddelenie nie je ani v sekcii Úrad');
  assert.strictEqual((await adm.call('PUT', `/api/admin/contacts/${evaId}`, { first_name: 'Eva', last_name: 'Test', position: 'hlavná kontrolórka', department_ids: [vedenieId] })).status, 200);
  assert.strictEqual((await adm.call('DELETE', `/api/admin/contacts/${evaId}/photo`)).status, 200, 'odvolanie súhlasu');
  assert.strictEqual((await fetch(B + upPng.data.contact.photo)).status, 404, 'fotka je odstránená');
  assert.strictEqual((await adm.call('DELETE', `/api/admin/contacts/${evaId}/photo`)).status, 404);
  assert.strictEqual((await adm.call('DELETE', `/api/admin/contacts/${evaId}`)).status, 200);
  assert.ok(!(await anon.call('GET', '/api/contacts')).data.contacts.some((c) => c.id === evaId), 'kontakt je zmazaný');
  assert.strictEqual((await adm.call('DELETE', `/api/admin/departments/${libId}`)).status, 200, 'nepoužívané oddelenie sa zmaže');
  assert.ok(!(await adm.call('GET', '/api/admin/departments')).data.departments.some((d) => d.id === libId));
  assert.strictEqual((await fetch(B + '/kontakty')).status, 200, 'stránka Kontakty');
  // 10) Poslať mail: odosielateľ vidí iba mená, každý adresát dostane e-mail s odkazom na odhlásenie a kópiu v konte
  const citId = (await cit.refresh()).user.id;
  assert.strictEqual((await cit.call('GET', '/api/mail/meta')).status, 403, 'občan neposiela hromadné e-maily');
  const found = (await matrikarka.call('GET', '/api/mail/recipients?q=Test+Ob%C4%8Dan')).data;
  assert.deepStrictEqual(found.people, [{ id: citId, name: 'Test Občan' }], 'iba číslo konta a meno, bez e-mailu');
  assert.strictEqual((await matrikarka.call('GET', '/api/mail/recipients?q=Test+Ob%C4%8Dan&service=2')).data.total, 1, 'má rezerváciu na službu 2');
  assert.strictEqual((await matrikarka.call('GET', '/api/mail/recipients?q=Test+Ob%C4%8Dan&service=2&to=2000-01-01')).data.total, 0);
  const msg = { subject: 'Odstávka vody v piatok', body: 'Vážení občania,\nv piatok nepôjde voda.' };
  assert.strictEqual((await matrikarka.call('POST', '/api/mail/send', { ...msg, subject: '', user_ids: [citId] })).status, 400);
  assert.strictEqual((await matrikarka.call('POST', '/api/mail/test', msg)).status, 200);
  // adresátom je každé konto s odberom bez ohľadu na funkciu – aj zamestnanec sám sebe
  const self = (await matrikarka.call('GET', '/api/mail/recipients?q=Nov%C3%A1kov%C3%A1')).data.people;
  assert.strictEqual(self.length, 1, 'matrikárka je vo výbere adresátov');
  assert.strictEqual((await matrikarka.call('POST', '/api/mail/send', { ...msg, user_ids: [self[0].id] })).data.recipients, 1, 'zamestnanec si pošle správu sám');
  assert.ok((await waitForMail('matrika@ruskov.local', 3)).some((m) => m.subject === msg.subject), 'e-mail prišiel zamestnankyni');
  assert.match((await waitForMail('matrika@ruskov.local', 2))[1].subject, /^\[SKÚŠKA\] Odstávka vody/);
  const sent = await matrikarka.call('POST', '/api/mail/send', { ...msg, user_ids: [citId, 999999] });
  assert.strictEqual(sent.status, 201, JSON.stringify(sent.data)); assert.strictEqual(sent.data.recipients, 1, 'neexistujúce konto sa vynechá');
  const got = (await waitForMail(reg.email, 4))[3];
  assert.strictEqual(got.subject, msg.subject); assert.match(got.text, /v piatok nepôjde voda/);
  const unsub = got.text.match(/\/odhlasit#([\w.-]+)/)[1];
  let copy = null;
  for (let i = 0; i < 30 && !copy; i++) { copy = (await cit.call('GET', '/api/notifications')).data.notifications.find((n) => n.title === msg.subject); if (!copy) await new Promise((r) => setTimeout(r, 100)); }
  assert.ok(copy, 'kópia správy je v upozorneniach konta');
  assert.strictEqual((await matrikarka.call('GET', '/api/mail/meta')).data.campaigns[0].recipients, 1);
  assert.strictEqual((await anon.call('POST', '/api/mail/unsubscribe', { token: `${citId}.${'x'.repeat(32)}` })).status, 400, 'podvrhnutý odkaz');
  assert.strictEqual((await anon.call('POST', '/api/mail/unsubscribe', { token: unsub })).status, 200);
  assert.strictEqual((await cit.call('GET', '/api/account/mail-preferences')).data.mail_info, false);
  assert.strictEqual((await matrikarka.call('GET', '/api/mail/recipients?q=Test+Ob%C4%8Dan')).data.total, 0, 'odhlásený občan nie je vo výbere');
  assert.strictEqual((await matrikarka.call('POST', '/api/mail/send', { ...msg, user_ids: [citId] })).status, 400, 'ani keď ho prehliadač pošle');
  assert.strictEqual((await cit.call('PUT', '/api/account/mail-preferences', { mail_info: true })).data.mail_info, true);
  // 11) Odpady: verejné súčty, môj odpad, nahratie CSV, priradenie nádoby, skryté malé súčty
  const sum = (await anon.call('GET', '/api/waste/summary')).data;
  assert.ok(sum.totals.length && sum.last.length && sum.byMonth.length, 'ukážkové váženia sú verejne v súčtoch');
  assert.ok(!JSON.stringify(sum).includes('RU-0'), 'verejne žiadne čísla nádob');
  assert.strictEqual((await anon.call('GET', '/api/waste/mine')).status, 401);
  const demoCit = client();
  assert.strictEqual((await demoCit.call('POST', '/api/auth/login', { email: 'obcan@ruskov.local', password: 'Obcan-2026!' })).status, 200);
  const dm = (await demoCit.call('GET', '/api/waste/mine')).data;
  assert.deepStrictEqual(dm.bins, ['RU-0042', 'RU-0043']); assert.ok(dm.allTime.length && dm.last.length);
  assert.deepStrictEqual(dm.sizes.map((b) => b.chip_no), ['DEMO-0042', 'DEMO-0043'], 'ukážkové nádoby majú čísla čipov');
  assert.deepStrictEqual((await cit.call('GET', '/api/waste/mine')).data.bins, [], 'cudzia nádoba nie je vidieť');
  assert.strictEqual((await cit.upload('/api/waste/import', 'x')).status, 403, 'občan nenahráva');
  const csv = 'datum;cislo_nadoby;druh;hmotnost_kg\n1. 3. 2001;T-1;Sklo;4,5\n2001-03-01;T-2;sklo;5\n2001-03-01;T-3;kamene;5\nzly;T-4;sklo;1\n';
  const dry = (await matrikarka.upload('/api/waste/import?dry=1&name=test.csv', csv)).data;
  assert.deepStrictEqual([dry.rowsNew, dry.rowsUpdated, dry.rowsRejected, dry.newBins], [2, 0, 2, 2]);
  assert.deepStrictEqual(dry.errors.map((e) => e.line), [4, 5]);
  assert.strictEqual((await anon.call('GET', '/api/waste/summary?year=2001')).data.totals.length, 0, 'kontrola nič neuložila');
  const imp = (await matrikarka.upload('/api/waste/import?name=test.csv', csv)).data;
  assert.strictEqual(imp.rowsNew, 2, JSON.stringify(imp));
  assert.strictEqual((await matrikarka.upload('/api/waste/import?name=test.csv', csv)).data.rowsUpdated, 2, 'opätovné nahratie prepíše, nezdvojí');
  const y2001 = (await anon.call('GET', '/api/waste/summary?year=2001')).data;
  assert.deepStrictEqual(y2001.totals, [{ type: 'sklo', kg: null, bins: 2 }], 'súčet z 2 nádob sa nezobrazí');
  assert.strictEqual((await matrikarka.upload('/api/waste/import', 'nic;tu;nie\n1;2;3')).status, 400);
  // majitelia nádob: eviduje úrad (aj zamestnanec), menovci na rovnakom čísle domu sa rozlišujú st./ml.
  const newOwner = (who, body) => who.call('POST', '/api/waste/owners', body);
  assert.strictEqual((await newOwner(cit, { first_name: 'Ján', last_name: 'Test', house_no: '7' })).status, 403, 'občan majiteľov nezakladá');
  assert.strictEqual((await newOwner(matrikarka, { first_name: 'Ján', last_name: 'Test' })).status, 400, 'bez čísla domu');
  assert.strictEqual((await newOwner(matrikarka, { first_name: 'Ján', last_name: 'Test', house_no: '7', name_suffix: 'jr.' })).status, 400, 'iba st. alebo ml.');
  const ownerRes = await newOwner(matrikarka, { first_name: 'Ján', last_name: 'Test', house_no: ' 7 ', street: 'Pod lesom' });
  assert.strictEqual(ownerRes.status, 200, JSON.stringify(ownerRes.data)); const ownerId = ownerRes.data.id;
  assert.strictEqual((await newOwner(matrikarka, { first_name: 'Jan', last_name: 'TEST', house_no: '7' })).status, 409, 'menovec bez rozlíšenia (aj bez diakritiky)');
  const younger = await newOwner(matrikarka, { first_name: 'Ján', last_name: 'Test', house_no: '7', name_suffix: 'ml.', street: 'Pod lesom' });
  assert.strictEqual(younger.status, 200); assert.ok(/st\./.test(younger.data.warning), 'upozornenie doplniť st. menovcovi');
  assert.strictEqual((await newOwner(matrikarka, { first_name: 'Ján', last_name: 'Test', house_no: '7', name_suffix: 'ml.' })).status, 409, 'rovnaké rozlíšenie');
  assert.strictEqual((await matrikarka.call('PUT', `/api/waste/owners/${ownerId}`, { first_name: 'Ján', last_name: 'Test', name_suffix: 'st.', house_no: '7', street: 'Pod lesom' })).data.warning, null);
  assert.strictEqual((await matrikarka.call('GET', '/api/waste/owners?q=pod lesom')).data.owners.length, 2, 'hľadanie podľa ulice');
  // nádoba sa priraďuje majiteľovi; bez čísla čipu nie
  const assign = (who, code, body) => who.call('PUT', `/api/waste/bins/${code}`, body);
  assert.strictEqual((await assign(cit, 'T-1', { owner_id: ownerId })).status, 403, 'občan nádoby nepriraďuje');
  assert.strictEqual((await assign(matrikarka, 'T-1', { owner_id: 999999, chip_no: 'X-001' })).status, 400, 'neexistujúci majiteľ');
  assert.strictEqual((await assign(matrikarka, 'T-1', { owner_id: ownerId })).status, 400, 'bez čísla čipu sa nádoba nepriradí');
  assert.strictEqual((await assign(matrikarka, 'T-1', { owner_id: ownerId, chip_no: 'a b!' })).status, 400, 'neplatné číslo čipu');
  assert.strictEqual((await assign(matrikarka, 'T-1', { owner_id: ownerId, chip_no: 'DEMO-0042' })).status, 400, 'čip už má iná nádoba');
  assert.strictEqual((await assign(matrikarka, 'T-1', { owner_id: ownerId, chip_no: ' 9002 5000 0000 001 ' })).status, 200, 'zamestnanec priradí nádobu');
  assert.deepStrictEqual((await cit.call('GET', '/api/waste/mine?year=2001')).data.bins, [], 'bez spárovania občan nádobu nevidí');
  // spárovanie s kontom na úrade podľa e-mailu
  const link = (who, email) => who.call('POST', `/api/waste/owners/${ownerId}/accounts`, { email });
  assert.strictEqual((await link(matrikarka, 'matrika@ruskov.local')).status, 400, 'iba konto občana');
  assert.strictEqual((await link(matrikarka, reg.email)).status, 200);
  assert.strictEqual((await link(matrikarka, reg.email)).status, 400, 'už spárované');
  const citWaste = (await cit.call('GET', '/api/waste/mine?year=2001')).data;
  assert.deepStrictEqual(citWaste.bins, ['T-1']); assert.deepStrictEqual(citWaste.period, [{ type: 'sklo', kg: 4.5, collections: 1 }]);
  assert.strictEqual(citWaste.sizes[0].chip_no, '900250000000001', 'medzery sa odstránia, občan vidí číslo čipu');
  assert.strictEqual((await assign(adm, 'T-1', { chip_no: null })).status, 400, 'priradenej nádobe sa čip nezmaže');
  const binRow = (await matrikarka.call('GET', '/api/waste/admin?q=T-1')).data.bins[0];
  assert.strictEqual(binRow.owner_id, ownerId); assert.strictEqual(binRow.address, 'Ruskov 7, Pod lesom');
  assert.strictEqual((await adm.call('GET', '/api/waste/admin?q=900250000000001')).data.bins[0].code, 'T-1', 'nádoba sa nájde podľa čipu');
  assert.strictEqual((await cit.call('GET', `/api/waste/owners/${ownerId}`)).status, 403, 'občan kartu majiteľa nevidí');
  assert.strictEqual((await anon.call('POST', '/api/waste/ingest', { records: [] })).status, 404, 'API firmy je bez tokenu vypnuté');
  // 12) poplatky: veľkosť nádoby, ceny, zaplatená suma, preplatok a nedoplatok
  assert.strictEqual((await assign(adm, 'T-1', { size_l: 300 })).status, 400, 'iba 110, 120, 240, 1100 l');
  assert.strictEqual((await assign(matrikarka, 'T-1', { size_l: 240 })).status, 200);
  assert.deepStrictEqual((await cit.call('GET', '/api/waste/mine?year=2001')).data.bins, ['T-1'], 'zmena veľkosti nezruší priradenie');
  assert.strictEqual((await cit.call('PUT', '/api/waste/prices', { year: 2001, prices: { chip: '3' } })).status, 403, 'občan ceny nemení');
  assert.strictEqual((await matrikarka.call('PUT', '/api/waste/prices', { year: 2001, prices: { chip: 'abc' } })).status, 400);
  assert.strictEqual((await matrikarka.call('PUT', '/api/waste/prices', { year: 2001, prices: { handling_240: '2,00', chip: '3', per_kg: '0,10' } })).status, 200, 'zamestnanec zadáva ceny');
  assert.strictEqual((await cit.call('GET', '/api/waste/my-fee?year=2001')).data.owners[0].total_cents, 545, '1 vývoz × 2 € + čip 3 € + 4,5 kg × 0,10 €');
  const ownerCard = async () => (await matrikarka.call('GET', `/api/waste/owners/${ownerId}?year=2001`)).data;
  const card = await ownerCard();
  assert.strictEqual(card.fee.balance_cents, null, 'bez zaplatenej sumy');
  assert.strictEqual(card.fee.lines[0].chip_no, '900250000000001', 'zamestnanec vidí číslo čipu na karte majiteľa');
  assert.deepStrictEqual(card.accounts.map((a) => a.email), [reg.email], 'zamestnanec vidí e-maily spárovaných kont');
  // výmena čipu (napr. stratený): nádoba ostáva, údaje sa nemenia, starý čip sa natrvalo zablokuje
  const replaceChip = (who, code, body) => who.call('POST', `/api/waste/bins/${code}/chip-replace`, body);
  assert.strictEqual((await replaceChip(adm, 'T-2', { chip_no: 'NEW-002', reason: 'lost' })).status, 400, 'nádoba bez čipu sa nevymieňa');
  assert.strictEqual((await replaceChip(adm, 'T-1', { chip_no: 'NEW-001', reason: 'zjedol pes' })).status, 400, 'neplatný dôvod');
  assert.strictEqual((await replaceChip(adm, 'T-1', { chip_no: 'DEMO-0042', reason: 'lost' })).status, 400, 'nové číslo má iná nádoba');
  assert.strictEqual((await replaceChip(matrikarka, 'T-1', { chip_no: 'NEW-001', reason: 'lost' })).status, 403, 'čip vymieňa iba admin');
  assert.strictEqual((await assign(adm, 'T-1', { chip_no: 'NEW-001' })).status, 400, 'existujúci čip sa nedá prepísať, iba vymeniť');
  assert.strictEqual((await replaceChip(adm, 'T-1', { chip_no: 'new-001', reason: 'lost', note: 'stratený pri vývoze' })).status, 200);
  const afterReplace = (await cit.call('GET', '/api/waste/mine?year=2001')).data;
  assert.strictEqual(afterReplace.sizes[0].chip_no, 'NEW-001', 'občan vidí nový čip');
  assert.deepStrictEqual(afterReplace.period, [{ type: 'sklo', kg: 4.5, collections: 1 }], 'váženia ostali pri nádobe');
  assert.strictEqual((await assign(adm, 'T-2', { chip_no: '900250000000001' })).status, 400, 'starý čip je zablokovaný');
  assert.strictEqual((await replaceChip(adm, 'T-1', { chip_no: '900250000000001', reason: 'other' })).status, 400, 'starý čip sa nedá vrátiť');
  const chipHistory = (await ownerCard()).chipHistory;
  assert.deepStrictEqual(chipHistory.map((x) => [x.bin_code, x.chip_no, x.reason, x.replaced_by, x.note]), [['T-1', '900250000000001', 'lost', 'NEW-001', 'stratený pri vývoze']], 'história čipov na karte majiteľa');
  assert.strictEqual((await adm.call('GET', '/api/waste/admin?q=900250000000001')).data.bins[0].code, 'T-1', 'nádoba sa nájde aj podľa starého čipu');
  assert.strictEqual((await matrikarka.call('GET', '/api/waste/owners?q=900250000000001')).data.owners[0].id, ownerId, 'majiteľ sa nájde podľa starého čipu');
  const pay = (who, paid) => who.call('PUT', '/api/waste/payments', { owner_id: ownerId, year: 2001, paid });
  assert.strictEqual((await pay(matrikarka, '1,234')).status, 400, 'najviac 2 desatinné miesta');
  assert.strictEqual((await pay(matrikarka, '5,00')).data.fee.balance_cents, 45, 'nedoplatok 0,45 €');
  assert.strictEqual((await pay(matrikarka, '6')).data.fee.balance_cents, -55, 'preplatok 0,55 €');
  assert.strictEqual((await cit.call('GET', '/api/waste/my-fee?year=2001')).data.owners[0].balance_cents, -55);
  assert.strictEqual((await pay(cit, '999')).status, 403, 'občan si platbu nezapíše');
  // podnikatelia a firmy: IČO, sídlo, každá prevádzka samostatne, cenník podľa kategórie
  const biz = { owner_type: 'business_fo', first_name: 'Ján', last_name: 'Test', company_name: 'Ján Test – Stolárstvo', ico: '35763469', seat: 'Hlavná 1, 040 01 Košice', house_no: '7' };
  assert.strictEqual((await newOwner(matrikarka, { ...biz, ico: '12345678' })).status, 400, 'IČO s chybnou kontrolnou číslicou');
  assert.strictEqual((await newOwner(matrikarka, { ...biz, seat: '' })).status, 400, 'podnikateľ bez sídla');
  assert.strictEqual((await newOwner(matrikarka, { ...biz, dic: '123' })).status, 400, 'DIČ má 10 číslic');
  assert.strictEqual((await newOwner(matrikarka, { ...biz, ic_dph: '2020123456' })).status, 400, 'IČ DPH s predponou SK');
  assert.strictEqual((await newOwner(matrikarka, { ...biz, owner_type: 'firma' })).status, 400, 'neplatný typ');
  const bizRes = await newOwner(matrikarka, { ...biz, ico: '3576 3469', dic: '2020123456', ic_dph: 'sk2020123456' });
  assert.strictEqual(bizRes.status, 200, 'menovec občana na rovnakom čísle domu neprekáža podnikateľovi: ' + JSON.stringify(bizRes.data));
  assert.strictEqual((await newOwner(matrikarka, biz)).status, 409, 'tá istá prevádzka sa nezaloží dvakrát');
  assert.strictEqual((await newOwner(matrikarka, { ...biz, premises: 'Predajňa' })).status, 200, 'iná prevádzka na tom istom čísle domu');
  const po = { owner_type: 'business_po', company_name: 'Test s. r. o.', ico: '151653', seat: 'Bratislava', house_no: '200', contact_person: 'Mária Testová' };
  assert.strictEqual((await newOwner(matrikarka, { ...po, company_name: '' })).status, 400, 'firma bez obchodného mena');
  const poRes = await newOwner(matrikarka, po); assert.strictEqual(poRes.status, 200, 'firma bez mena a priezviska');
  const poCard = (await matrikarka.call('GET', `/api/waste/owners/${poRes.data.id}?year=2001`)).data.owner;
  assert.deepStrictEqual([poCard.ico, poCard.first_name, poCard.name, poCard.type_label], ['00151653', null, 'Test s. r. o.', 'firma – PO'], 'IČO doplnené nulami');
  const bizCard = (await matrikarka.call('GET', `/api/waste/owners/${bizRes.data.id}?year=2001`)).data.owner;
  assert.deepStrictEqual([bizCard.ico, bizCard.dic, bizCard.ic_dph], ['35763469', '2020123456', 'SK2020123456']);
  const foundBiz = (await matrikarka.call('GET', '/api/waste/owners?q=35763469')).data.owners;
  assert.deepStrictEqual(foundBiz.map((o) => o.name).sort(), ['Ján Test – Stolárstvo', 'Ján Test – Stolárstvo – Predajňa'], 'hľadanie podľa IČO nájde obe prevádzky');
  assert.strictEqual((await assign(matrikarka, 'T-2', { owner_id: bizRes.data.id, chip_no: 'BIZ-002', size_l: 240 })).status, 200);
  const bizFee = async () => (await matrikarka.call('GET', `/api/waste/owners/${bizRes.data.id}?year=2001`)).data.fee;
  let bf = await bizFee();
  assert.deepStrictEqual([bf.category, bf.ownPrices, bf.total_cents], ['business_fo', false, 550], 'podnikateľ predvolene platí ako občan: 2 € + 3 € + 5 kg × 0,10 €');
  const setPrices = (body) => matrikarka.call('PUT', '/api/waste/prices', { year: 2001, ...body });
  assert.strictEqual((await setPrices({ category: 'podnik', prices: {} })).status, 400, 'neplatná kategória');
  assert.strictEqual((await setPrices({ category: 'business_fo', own: true, prices: { handling_240: '4', chip: '3', per_kg: '0,10', flat: '10' } })).status, 200);
  bf = await bizFee();
  assert.deepStrictEqual([bf.ownPrices, bf.flat_cents, bf.total_cents], [true, 1000, 1750], 'vlastné ceny podnikateľov a ročný paušál');
  assert.strictEqual((await cit.call('GET', '/api/waste/my-fee?year=2001')).data.owners[0].total_cents, 545, 'cena občana sa nezmenila');
  const pricesFo = (await matrikarka.call('GET', '/api/waste/prices?year=2001&category=business_fo')).data;
  assert.strictEqual(pricesFo.own, true); assert.strictEqual(pricesFo.items.find((i) => i.item === 'flat').price_e4, 100000);
  assert.strictEqual((await setPrices({ category: 'business_fo', own: false })).status, 200);
  assert.strictEqual((await bizFee()).total_cents, 550, 'späť na ceny občanov');
  // konto podnikateľa sa spáruje so všetkými jeho prevádzkami
  const premises = (await matrikarka.call('GET', '/api/waste/owners?q=35763469')).data.owners.map((o) => o.id);
  for (const id of premises) assert.strictEqual((await matrikarka.call('POST', `/api/waste/owners/${id}/accounts`, { email: reg.email })).status, 200);
  const regFee = (await cit.call('GET', '/api/waste/my-fee?year=2001')).data.owners;
  assert.strictEqual(regFee.length, 3, 'domácnosť a dve prevádzky pod jedným kontom');
  assert.deepStrictEqual((await cit.call('GET', '/api/waste/mine?year=2001')).data.bins, ['T-1', 'T-2']);
  for (const id of premises) { const accs = (await matrikarka.call('GET', `/api/waste/owners/${id}`)).data.accounts; assert.strictEqual((await matrikarka.call('DELETE', `/api/waste/owners/${id}/accounts/${accs[0].id}`)).status, 200); }
  // párovací kód: úrad ho vytvorí, občan ho zadá; platí pre domácnosť, pri firme pre všetky prevádzky s rovnakým IČO
  const pair = (who, code, confirm) => who.call('POST', '/api/waste/pair', confirm ? { code, confirm: true } : { code });
  await demoCit.refresh(); // bezpečnostný token pre POST
  assert.strictEqual((await cit.call('POST', `/api/waste/owners/${ownerId}/pair-code`)).status, 403, 'občan kód nevytvára');
  const pc1 = (await matrikarka.call('POST', `/api/waste/owners/${ownerId}/pair-code`)).data;
  assert.match(pc1.code, /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/, 'kód bez zameniteľných znakov');
  assert.deepStrictEqual(pc1.owners.map((o) => o.name), ['Ján Test st.']);
  assert.ok((await matrikarka.call('GET', `/api/waste/owners/${ownerId}`)).data.pairCode.expires_at > '2026', 'karta ukazuje platnosť, nie kód');
  assert.ok(!JSON.stringify((await matrikarka.call('GET', `/api/waste/owners/${ownerId}`)).data).includes(pc1.code), 'kód sa neukladá čitateľne');
  assert.strictEqual((await pair(matrikarka, pc1.code)).status, 403, 'iba občianske konto');
  const preview = await pair(demoCit, pc1.code.toLowerCase().replace('-', ' '));
  assert.strictEqual(preview.status, 200, 'malé písmená a medzera namiesto pomlčky: ' + JSON.stringify(preview.data)); assert.deepStrictEqual(preview.data.owners.map((o) => o.address), ['Ruskov 7, Pod lesom']);
  assert.deepStrictEqual((await demoCit.call('GET', '/api/waste/my-fee?year=2001')).data.owners.length, 1, 'náhľad ešte nespároval');
  assert.strictEqual((await pair(demoCit, pc1.code, true)).status, 200);
  assert.ok((await demoCit.call('GET', '/api/waste/mine?year=2001')).data.bins.includes('T-1'), 'druhý člen domácnosti vidí nádobu');
  const note = (await cit.call('GET', '/api/notifications')).data.notifications[0];
  assert.ok(note.title.includes('Nové konto') && note.body.includes('Ján Test st.'), 'spárované konto dostalo upozornenie');
  assert.strictEqual((await pair(demoCit, pc1.code, true)).status, 400, 'už spárované');
  const pcBiz = (await matrikarka.call('POST', `/api/waste/owners/${bizRes.data.id}/pair-code`)).data;
  assert.deepStrictEqual([pcBiz.ico, pcBiz.owners.length], ['35763469', 2], 'jeden kód pre všetky prevádzky s rovnakým IČO');
  assert.strictEqual((await matrikarka.call('GET', `/api/waste/owners/${bizRes.data.id}`)).data.pairCode.allPremises, true);
  assert.strictEqual((await pair(demoCit, pcBiz.code, true)).data.linked, 2, 'spárované obe prevádzky');
  assert.strictEqual((await demoCit.call('DELETE', `/api/waste/my-owners/${ownerId}`)).status, 200, 'občan sa sám odpojí');
  assert.strictEqual((await demoCit.call('DELETE', `/api/waste/my-owners/${ownerId}`)).status, 404);
  for (const id of premises) assert.strictEqual((await demoCit.call('DELETE', `/api/waste/my-owners/${id}`)).status, 200);
  assert.ok(!(await demoCit.call('GET', '/api/waste/mine?year=2001')).data.bins.includes('T-1'), 'po odpojení nádobu nevidí');
  // etapa C: registrácia s typom, adresou a kódom; menovci; Moje údaje; návrhy spárovania; import platiteľov z CSV
  const newbie = client();
  const nb = { account_type: 'person', first_name: 'Jan', last_name: 'Test', house_no: '7', email: 'novy@test.sk', password: 'dlhe testovacie heslo 2', consent: true };
  const register = (body) => newbie.call('POST', '/api/auth/register', body);
  assert.strictEqual((await register({ ...nb, namesake_confirmed: true, pair_code: 'ZZZZ-ZZZZ' })).status, 400, 'chybný kód z úradu');
  assert.strictEqual((await register({ ...nb, account_type: 'business_fo', company_name: 'Test', ico: '12345678' })).status, 400, 'neplatné IČO pri registrácii');
  assert.strictEqual((await register({ ...nb, last_name: '' })).status, 400, 'bez priezviska');
  const ns = await register(nb);
  assert.strictEqual(ns.status, 409); assert.strictEqual(ns.data.code, 'namesake'); assert.match(ns.data.error, /Ruskov 7/, 'upozornenie na menovca');
  assert.strictEqual((await register({ ...nb, namesake_confirmed: true, pair_code: pc1.code.toLowerCase() })).status, 201);
  const nbToken = (await waitForMail(nb.email, 1))[0].text.match(/\/overenie#([\w-]+)/)[1];
  assert.strictEqual((await anon.call('POST', '/api/auth/verify', { token: nbToken })).status, 200);
  assert.strictEqual((await newbie.call('POST', '/api/auth/login', { email: nb.email, password: nb.password })).status, 200);
  await newbie.refresh();
  assert.deepStrictEqual((await newbie.call('GET', '/api/waste/my-fee?year=2001')).data.owners.map((o) => o.id), [ownerId], 'spárované po potvrdení e-mailu');
  assert.ok((await newbie.call('GET', '/api/notifications')).data.notifications.some((n) => n.title.includes('Konto je spárované')));
  const prof = (await newbie.call('GET', '/api/account/profile')).data;
  assert.deepStrictEqual([prof.profile.first_name, prof.profile.house_no, prof.complete], ['Jan', '7', true]);
  assert.strictEqual((await matrikarka.call('GET', '/api/account/profile')).status, 403, 'Moje údaje iba pre občianske konto');
  const putProfile = (body) => newbie.call('PUT', '/api/account/profile', body);
  assert.strictEqual((await putProfile({ account_type: 'business_fo', first_name: 'Jan', last_name: 'Test', company_name: 'Jan Test', ico: '1' })).status, 400);
  assert.strictEqual((await putProfile({ account_type: 'business_fo', first_name: 'Jan', last_name: 'Test', company_name: 'Jan Test', ico: '35763469' })).status, 200);
  const sugg = (await matrikarka.call('GET', `/api/waste/owners/${bizRes.data.id}`)).data.suggestions;
  assert.deepStrictEqual(sugg.map((x) => x.email), [nb.email], 'návrh spárovania podľa IČO');
  assert.strictEqual((await putProfile({ account_type: 'person', first_name: 'Jan', last_name: 'Test', house_no: '7' })).status, 409, 'menovec aj pri úprave údajov');
  assert.strictEqual((await putProfile({ account_type: 'person', first_name: 'Jan', last_name: 'Test', house_no: '7', namesake_confirmed: true })).status, 200);
  assert.strictEqual((await newbie.call('GET', '/api/account/export')).data.account.house_no, '7', 'údaje sú v exporte');
  const ownersCsv = 'typ;meno;priezvisko;st_ml;cislo_domu;ulica;obchodne_meno;ico;sidlo\nobčan;Eva;Import;;300;;;;\nobčan;Eva;Import;;300;;;;\nfirma;;;;301;;Import s. r. o.;31333532;Košice\npodnikateľ;Ján;X;;302;;Y;12345678;Košice\nmimozemšťan;A;B;;1;;;;\n';
  assert.strictEqual((await cit.upload('/api/waste/owners/import?dry=1', ownersCsv)).status, 403, 'občan neimportuje');
  assert.strictEqual((await matrikarka.upload('/api/waste/owners/import?dry=1', 'a;b\n1;2')).status, 400, 'chýbajúce stĺpce');
  const oDry = (await matrikarka.upload('/api/waste/owners/import?dry=1', ownersCsv)).data;
  assert.deepStrictEqual([oDry.rowsNew, oDry.rowsRejected, oDry.errors.map((e) => e.line)], [2, 3, [3, 5, 6]], JSON.stringify(oDry));
  assert.strictEqual((await matrikarka.call('GET', '/api/waste/owners?q=import')).data.owners.length, 0, 'kontrola nič neuložila');
  assert.strictEqual((await matrikarka.upload('/api/waste/owners/import', ownersCsv)).data.rowsNew, 2);
  assert.deepStrictEqual((await matrikarka.call('GET', '/api/waste/owners?q=import')).data.owners.map((o) => o.name).sort(), ['Eva Import', 'Import s. r. o.']);
  const pc2 = (await matrikarka.call('POST', `/api/waste/owners/${ownerId}/pair-code`)).data;
  assert.strictEqual((await pair(demoCit, pc1.code)).status, 400, 'nový kód zrušil starý');
  for (let i = 0; i < 3; i++) assert.strictEqual((await pair(demoCit, 'AAAA-AAAA')).status, 400); // + chybný kód pri registrácii z tej istej IP
  assert.strictEqual((await pair(demoCit, pc2.code)).status, 429, 'po 5 chybných kódoch za hodinu je párovanie zablokované');
  // odpojenie konta: nádoby, platby aj majiteľ ostávajú ako evidencia obce
  assert.strictEqual((await matrikarka.call('DELETE', `/api/waste/owners/${ownerId}/accounts/${card.accounts[0].id}`)).status, 200);
  assert.strictEqual((await matrikarka.call('DELETE', `/api/waste/owners/${ownerId}/accounts/${card.accounts[0].id}`)).status, 404, 'už odpojené');
  assert.deepStrictEqual((await cit.call('GET', '/api/waste/mine?year=2001')).data.bins, [], 'po odpojení občan nádobu nevidí');
  assert.deepStrictEqual((await cit.call('GET', '/api/waste/my-fee?year=2001')).data.owners, []);
  const kept = await ownerCard();
  assert.deepStrictEqual([kept.fee.lines.length, kept.fee.paid_cents, kept.accounts.map((a) => a.email)], [1, 600, [nb.email]], 'nádoba a platba ostali pri majiteľovi (ostalo iba konto spárované kódom pri registrácii)');
  const demoFee = (await demoCit.call('GET', '/api/waste/my-fee')).data.owners[0];
  assert.ok(demoFee.pricesSet && demoFee.lines.length === 2 && demoFee.paid_cents === 9000, 'ukážkový občan: 2 nádoby, ceny aj platba');
  assert.strictEqual(demoFee.address, 'Ruskov 42, Hlavná', 'ukážkový majiteľ má adresu');
  // 14) Elektronická podateľňa: oddelenie alebo spoločný zoznam, prevzatie, posunutie, odpoveď, stavy, starosta a zástupca
  assert.strictEqual((await anon.call('POST', '/api/filings', { subject: 'x', body: 'xxxxxxxxxxxx' })).status, 401, 'iba prihlásený');
  const fForm = (await demoCit.call('GET', '/api/filings/form')).data;
  const deptId = (slugName) => fForm.departments.find((d) => d.name.startsWith(slugName)).id;
  const matrikaDept = deptId('Matrika'); const vedenieDept = deptId('Vedenie obce');
  const file = (body) => demoCit.call('POST', '/api/filings', body);
  assert.strictEqual((await file({ subject: '', body: 'Dlhší text podania.' })).status, 400, 'chýba predmet');
  assert.strictEqual((await file({ subject: 'Krátke', body: 'krátke' })).status, 400, 'príliš krátky text');
  assert.strictEqual((await file({ subject: 'Zlé oddelenie', body: 'Dlhší text podania.', department_id: 9999 })).status, 400);
  const f1Res = await file({ subject: 'Potvrdenie o pobyte', body: 'Prosím o potvrdenie o trvalom pobyte.', department_id: matrikaDept });
  assert.strictEqual(f1Res.status, 201, JSON.stringify(f1Res.data));
  const f1 = f1Res.data.filing;
  const f2 = (await file({ subject: 'Otázka na úrad', body: 'Neviem, kam patrí moja otázka o oplotení.', department_id: null })).data.filing;
  assert.match(f1.code, /^POD-\d{4}-0001$/); assert.match(f2.code, /^POD-\d{4}-0002$/);
  assert.strictEqual(f2.department, 'Spoločný zoznam (pridelí úrad)');
  assert.ok((await waitForMail('obcan@ruskov.local', 1)).some((mm) => mm.subject.startsWith(`Potvrdenie o prijatí podania ${f1.code}`)), 'potvrdenie o prijatí e-mailom');
  assert.strictEqual((await demoCit.call('GET', '/api/staff/filings')).status, 403, 'občan nevidí podateľňu úradu');
  const ids = async (c, box) => (await c.call('GET', `/api/staff/filings?box=${box}`)).data.filings.map((x) => x.code);
  assert.deepStrictEqual(await ids(matrikarka, 'departments'), [f1.code], 'matrikárka vidí podanie svojho oddelenia');
  assert.deepStrictEqual(await ids(matrikarka, 'pool'), [f2.code], 'spoločný zoznam vidia všetci zamestnanci');
  assert.deepStrictEqual(await ids(varga, 'all'), [f2.code], 'Varga nevidí podanie matriky');
  assert.strictEqual((await varga.call('GET', `/api/staff/filings/${f1.id}`)).status, 404);
  const notes = async (c) => (await c.call('GET', '/api/notifications')).data.notifications.map((n) => n.title);
  assert.ok((await notes(matrikarka)).includes(`Nové podanie ${f1.code}`), 'upozornenie oddeleniu');
  assert.ok((await notes(varga)).includes(`Nové podanie ${f2.code}`) && !(await notes(varga)).includes(`Nové podanie ${f1.code}`), 'spoločný zoznam upozorní všetkých zamestnancov');
  assert.strictEqual((await varga.call('POST', `/api/staff/filings/${f2.id}/take`)).status, 200);
  assert.deepStrictEqual(await ids(varga, 'mine'), [f2.code], 'prevzaté');
  const assignFiling = (c, id, body) => c.call('POST', `/api/staff/filings/${id}/assign`, body);
  assert.strictEqual((await assignFiling(varga, f2.id, { department_id: matrikaDept })).status, 400, 'posunutie bez dôvodu');
  assert.strictEqual((await assignFiling(varga, f2.id, { department_id: matrikaDept, assignee_id: vargaId, reason: 'patrí na matriku' })).status, 400, 'Varga nepracuje na matrike');
  const matrikarkaId = (await matrikarka.refresh()).user.id;
  assert.strictEqual((await assignFiling(varga, f2.id, { department_id: matrikaDept, assignee_id: matrikarkaId, reason: 'patrí na matriku' })).status, 200);
  assert.strictEqual((await varga.call('GET', `/api/staff/filings/${f2.id}`)).status, 404, 'po posunutí ho Varga už nevidí');
  assert.ok((await notes(matrikarka)).includes(`Pridelené podanie ${f2.code}`));
  const sf = (c, id, path, body) => c.call('POST', `/api/staff/filings/${id}/${path}`, body);
  assert.strictEqual((await sf(matrikarka, f1.id, 'reply', { text: 'Potvrdenie si môžete vyzdvihnúť v piatok.' })).status, 200);
  assert.strictEqual((await sf(matrikarka, f1.id, 'note', { text: 'Overiť v evidencii.' })).status, 200);
  const citView = async () => (await demoCit.call('GET', `/api/filings/mine/${f1.code}`)).data;
  let cv = await citView();
  assert.strictEqual(cv.filing.status, 'vybavuje_sa', 'po odpovedi sa vybavuje');
  assert.ok(cv.events.some((e) => e.kind === 'reply') && !cv.events.some((e) => e.kind === 'note'), 'občan vidí odpoveď, nie internú poznámku');
  assert.ok((await notes(demoCit)).includes(`Odpoveď na podanie ${f1.code}`));
  assert.strictEqual((await sf(matrikarka, f1.id, 'status', { status: 'caka_na_obcana' })).status, 400, 'čo má občan doplniť');
  assert.strictEqual((await sf(matrikarka, f1.id, 'status', { status: 'caka_na_obcana', reason: 'Doplňte, prosím, dátum narodenia.' })).status, 200);
  assert.strictEqual((await demoCit.call('POST', `/api/filings/mine/${f1.code}/reply`, { text: 'Narodil som sa 1. 1. 1980.' })).status, 200);
  assert.strictEqual((await citView()).filing.status, 'vybavuje_sa', 'doplnenie vráti podanie úradu');
  assert.strictEqual((await cit.call('GET', `/api/filings/mine/${f1.code}`)).status, 404, 'cudzie podanie občan nevidí');
  // zástupca starostu: vidí všetko a prideľuje, vybavuje iba Vedenie obce
  assert.strictEqual((await adm.call('PATCH', `/api/admin/users/${depUser.id}`, { deputy_mayor: true })).status, 200);
  const lead = client();
  assert.strictEqual((await lead.call('POST', '/api/auth/login', { email: 'poslanec@test.sk', password: 'zelene pole pri lese 9' })).data.setup2fa, true);
  await lead.refresh();
  const lSecret = (await lead.call('POST', '/api/mfa/totp/setup')).data.secret.replace(/ /g, '');
  assert.strictEqual((await lead.call('POST', '/api/mfa/totp/enable', { code: totp.hotp(totp.unbase32(lSecret), totp.step()) })).status, 200);
  assert.deepStrictEqual((await ids(lead, 'all')).sort(), [f1.code, f2.code].sort(), 'zástupca vidí všetky podania');
  assert.strictEqual((await sf(lead, f1.id, 'reply', { text: 'Odpoveď.' })).status, 403, 'podanie matriky vybavuje matrika');
  assert.strictEqual((await assignFiling(lead, f1.id, { department_id: vedenieDept, reason: 'vec pre starostu' })).status, 403, 'podanie matriky zástupca iba číta');
  const poolF = (await file({ subject: 'Otázka bez oddelenia', body: 'Kam patrí žiadosť o súpis?', department_id: null })).data.filing;
  assert.strictEqual((await assignFiling(lead, poolF.id, { department_id: matrikaDept, reason: 'patrí na matriku' })).status, 403, 'spoločný zoznam zástupca iba číta');
  assert.strictEqual((await sf(lead, poolF.id, 'take')).status, 403, 'zo spoločného zoznamu zástupca nepreberá');
  const toLead = await assignFiling(matrikarka, f1.id, { assignee_id: depUser.id });
  assert.ok(toLead.status === 400 && /Vedenie obce/.test(toLead.data.error), 'podanie matriky sa nedá prideliť priamo zástupcovi');
  assert.strictEqual((await assignFiling(matrikarka, f1.id, { department_id: vedenieDept, reason: 'vec pre starostu' })).status, 200, 'matrika posúva na Vedenie obce');
  assert.strictEqual((await sf(lead, f1.id, 'reply', { text: 'Vybavím osobne.' })).status, 200, 'Vedenie obce vybavuje sám');
  assert.strictEqual((await sf(lead, f1.id, 'status', { status: 'vybavene', reason: 'Vybavené osobne.' })).status, 200);
  assert.strictEqual((await demoCit.call('POST', `/api/filings/mine/${f1.code}/reply`, { text: 'Ešte niečo.' })).status, 400, 'uzavreté podanie sa nedopĺňa');
  assert.strictEqual((await matrikarka.call('GET', `/api/staff/filings/${f1.id}`)).status, 404, 'po posunutí na Vedenie ho matrikárka nevidí');
  const delVedenie = await adm.call('DELETE', `/api/admin/departments/${vedenieDept}`);
  assert.deepStrictEqual([delVedenie.status, /podanie/.test(delVedenie.data.error)], [409, true], 'oddelenie s podaniami sa nedá zmazať');
  assert.deepStrictEqual((await demoCit.call('GET', '/api/filings/mine')).data.filings.map((x) => x.code).sort(), [f1.code, f2.code, poolF.code].sort());
  // etapa B: prílohy (nahratie, kontrola, nemennosť, oprávnenia) a potvrdenie o prijatí
  const upFile = (c, name, buf) => c.upload(`/api/filings/files?filename=${encodeURIComponent(name)}`, buf, 'POST');
  const pdf = Buffer.from('%PDF-1.4\n% test\n%%EOF');
  assert.strictEqual((await upFile(anon, 'a.pdf', pdf)).status, 401, 'iba prihlásený');
  assert.strictEqual((await upFile(demoCit, 'virus.exe', pdf)).status, 400, 'nepovolený formát');
  assert.strictEqual((await upFile(demoCit, 'doklad.pdf', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))).status, 400, 'obsah nezodpovedá prípone');
  // nad 25 MB: server odpovie 413 a spojenie ukončí (klient to môže vidieť aj ako prerušené spojenie)
  const big = await upFile(demoCit, 'velky.pdf', Buffer.concat([pdf, Buffer.alloc(25 * 1024 * 1024)])).catch(() => ({ status: 'prerušené' }));
  assert.ok([413, 'prerušené'].includes(big.status), 'nad 25 MB sa neuloží');
  assert.strictEqual((await demoCit.call('GET', '/api/filings/mine')).status, 200);
  const exifJpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 7]), Buffer.from('JFIF\0'), Buffer.from([0xff, 0xe1, 0, 0x11]), Buffer.from('Exif\0\0GPS48.70N'), Buffer.from([0xff, 0xda, 0, 2, 1, 2, 0xff, 0xd9])]);
  const pf1 = (await upFile(demoCit, 'žiadosť.pdf', pdf)).data.file; const pf2 = (await upFile(demoCit, 'foto.jpg', exifJpg)).data.file;
  assert.ok(pf1.id && pf2.id, 'nahraté');
  assert.strictEqual((await fetch(B + `/api/filings/files/${pf1.id}`)).status, 401);
  assert.strictEqual((await cit.call('GET', `/api/filings/files/${pf1.id}`)).status, 404, 'cudzí neodoslaný súbor');
  assert.strictEqual((await cit.call('DELETE', `/api/filings/files/${pf1.id}`)).status, 404, 'cudzí súbor sa nedá odobrať');
  const extra = (await upFile(demoCit, 'navyse.pdf', pdf)).data.file;
  assert.strictEqual((await demoCit.call('DELETE', `/api/filings/files/${extra.id}`)).status, 200, 'neodoslanú prílohu možno odobrať');
  const six = [];
  for (let i = 0; i < 6; i++) six.push((await upFile(demoCit, `s${i}.pdf`, pdf)).data.file.id);
  assert.strictEqual((await file({ subject: 'Priveľa príloh', body: 'Dlhší text podania.', file_ids: six })).status, 400, 'najviac 5 príloh');
  for (const id of six) await demoCit.call('DELETE', `/api/filings/files/${id}`);
  const f3res = await file({ subject: 'Žiadosť s prílohami', body: 'Prikladám žiadosť a fotku.', department_id: matrikaDept, file_ids: [pf1.id, pf2.id] });
  assert.strictEqual(f3res.status, 201, JSON.stringify(f3res.data));
  const f3 = f3res.data.filing;
  assert.strictEqual((await file({ subject: 'Znova', body: 'Tá istá príloha druhýkrát.', file_ids: [pf1.id] })).status, 400, 'odoslaná príloha sa nedá použiť znova');
  const rc = (await demoCit.call('GET', `/api/filings/mine/${f3.code}/receipt`)).data.receipt;
  assert.ok(/^[0-9a-f]{64}$/.test(rc.content_sha256) && rc.files.length === 2 && rc.code === f3.code && rc.files[0].sha256.length === 64, 'potvrdenie s prílohami a odtlačkom');
  assert.strictEqual((await cit.call('GET', `/api/filings/mine/${f3.code}/receipt`)).status, 404, 'cudzie potvrdenie nie');
  assert.strictEqual((await matrikarka.call('GET', `/api/staff/filings/${f3.id}/receipt`)).data.receipt.code, f3.code, 'úrad vytlačí potvrdenie');
  const f3view = (await matrikarka.call('GET', `/api/staff/filings/${f3.id}`)).data;
  assert.deepStrictEqual(f3view.events[0].files.map((x) => x.filename).sort(), ['foto.jpg', 'žiadosť.pdf'], 'prílohy pri podaní');
  assert.strictEqual((await varga.call('GET', `/api/filings/files/${pf1.id}`)).status, 404, 'zamestnanec iného oddelenia prílohu nestiahne');
  const cleaned = await matrikarka.raw('GET', `/api/filings/files/${pf2.id}`);
  assert.strictEqual(cleaned.status, 200);
  assert.match(cleaned.headers.get('content-disposition'), /^attachment;/, 'vždy na stiahnutie');
  assert.ok(!cleaned.body.includes(Buffer.from('GPS')) && cleaned.body.includes(Buffer.from('JFIF')), 'z fotky sú odstránené skryté údaje');
  const ans = (await upFile(matrikarka, 'potvrdenie.pdf', pdf)).data.file;
  assert.strictEqual((await sf(matrikarka, f3.id, 'reply', { text: 'Posielam potvrdenie.', file_ids: [ans.id] })).status, 200, 'odpoveď s prílohou');
  const citEvents = (await demoCit.call('GET', `/api/filings/mine/${f3.code}`)).data.events;
  const ansEvent = citEvents.find((e) => e.kind === 'reply');
  assert.strictEqual(ansEvent.files[0].filename, 'potvrdenie.pdf', 'občan vidí prílohu odpovede');
  assert.strictEqual((await demoCit.raw('GET', `/api/filings/files/${ans.id}`)).status, 200, 'občan stiahne prílohu od úradu');
  const cf = (await upFile(demoCit, 'doplnok.pdf', pdf)).data.file;
  assert.strictEqual((await demoCit.call('POST', `/api/filings/mine/${f3.code}/reply`, { text: '', file_ids: [cf.id] })).status, 200, 'doplnenie iba prílohou');
  const rawF = new DatabaseSync(path.join(dir, 'ruskov.db'));
  assert.throws(() => rawF.exec(`DELETE FROM filing_files WHERE id = '${pf1.id}'`), /nedá zmazať/);
  assert.throws(() => rawF.exec(`UPDATE filing_files SET filing_id = NULL WHERE id = '${pf1.id}'`), /nedá presunúť/);
  assert.throws(() => rawF.exec(`UPDATE filing_files SET sha256 = 'x' WHERE id = '${pf1.id}'`), /nedá prepísať/);
  assert.throws(() => rawF.exec(`UPDATE filings SET content_sha256 = 'x' WHERE id = ${f3.id}`), /nedá prepísať/);
  assert.throws(() => rawF.exec('DELETE FROM filings'), /nedá zmazať/);
  assert.throws(() => rawF.exec("UPDATE filings SET body = 'prepísané'"), /nedá prepísať/);
  assert.throws(() => rawF.exec('DELETE FROM filing_events'), /nedá zmazať/);
  assert.throws(() => rawF.exec("UPDATE filing_events SET text = 'prepísané'"), /nedá prepísať/);
  // etapa C: zmena lehoty, pripomienky, prehľad pre vedenie, export pre registratúru
  const localDay = (shift = 0) => { const d = new Date(Date.now() + shift * 864e5); return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Bratislava' }).format(d); };
  const waitNote = async (c, title) => {
    for (let i = 0; i < 30; i++) { if ((await c.call('GET', '/api/notifications')).data.notifications.some((n) => n.title === title)) return true; await new Promise((r) => setTimeout(r, 100)); }
    return false;
  };
  const due = (c, id, body) => sf(c, id, 'deadline', body);
  assert.strictEqual((await due(matrikarka, f3.id, { due_date: localDay(-1), reason: 'x' })).status, 400, 'lehota nie v minulosti');
  assert.strictEqual((await due(matrikarka, f3.id, { due_date: '2026-02-30', reason: 'x' })).status, 400, 'neplatný dátum');
  assert.strictEqual((await due(matrikarka, f3.id, { due_date: localDay(400), reason: 'x' })).status, 400, 'najviac rok dopredu');
  assert.strictEqual((await due(matrikarka, f3.id, { due_date: localDay(3) })).status, 400, 'dôvod je povinný');
  assert.strictEqual((await due(varga, f3.id, { due_date: localDay(3), reason: 'x' })).status, 404, 'cudzie oddelenie lehotu nemení');
  assert.strictEqual((await due(matrikarka, f3.id, { due_date: localDay(3), reason: 'Čakáme na vyjadrenie.' })).status, 200, 'zmena lehoty');
  assert.strictEqual((await due(matrikarka, f3.id, { due_date: localDay(3), reason: 'znova' })).status, 400, 'rovnaká lehota');
  const f3after = (await matrikarka.call('GET', `/api/staff/filings/${f3.id}`)).data;
  assert.ok(f3after.filing.due_date === localDay(3) && f3after.events.some((e) => e.kind === 'note' && /Lehota zmenená/.test(e.text) && e.detail === 'Čakáme na vyjadrenie.' && !e.visible_to_citizen), 'zmena lehoty v internej histórii');
  assert.ok(!(await demoCit.call('GET', `/api/filings/mine/${f3.code}`)).data.events.some((e) => /Lehota/.test(e.text)), 'občan internú zmenu lehoty nevidí');
  assert.ok(await waitNote(matrikarka, `Blíži sa lehota podania ${f3.code}`), 'pripomienka pred lehotou oddeleniu');
  assert.ok((await matrikarka.call('GET', '/api/staff/filings?box=all')).data.filings.find((x) => x.id === f3.id).due_soon, 'v zozname: blíži sa');
  rawF.exec(`UPDATE filings SET due_date = '${localDay(-2)}' WHERE id = ${f3.id}`); // simulácia uplynutej lehoty
  assert.strictEqual((await sf(matrikarka, f3.id, 'status', { status: 'pridelene' })).status, 200);
  assert.ok(await waitNote(matrikarka, `Podanie ${f3.code} je po lehote`), 'upozornenie po lehote oddeleniu');
  assert.ok(await waitNote(lead, `Podanie ${f3.code} je po lehote`), 'upozornenie po lehote aj vedeniu');
  assert.strictEqual((await matrikarka.call('GET', '/api/staff/filings/overview')).status, 403, 'prehľad iba pre vedenie a admina');
  const ov = (await lead.call('GET', '/api/staff/filings/overview')).data;
  assert.ok(ov.total.overdue >= 1 && ov.overdue.some((x) => x.code === f3.code) && ov.departments.some((d) => d.department_id === matrikaDept && d.overdue >= 1), 'prehľad: po lehote');
  assert.ok(ov.departments.some((d) => d.closed_30 >= 1 && d.avg_days !== null), 'prehľad: vybavené za 30 dní');
  assert.strictEqual((await adm.call('GET', '/api/staff/filings/overview')).status, 200, 'admin vidí prehľad');
  const csvRes = (c, q) => c.raw('GET', `/api/staff/filings/export${q}`);
  assert.strictEqual((await csvRes(matrikarka, '?from=2026-13-01&to=2026-12-31')).status, 400, 'neplatný dátum exportu');
  assert.strictEqual((await csvRes(matrikarka, `?from=${localDay()}&to=${localDay(-5)}`)).status, 400, 'od musí byť pred do');
  assert.strictEqual((await csvRes(demoCit, '')).status, 403, 'občan export nestiahne');
  assert.strictEqual((await demoCit.call('POST', '/api/filings', { subject: '=HYPERLINK("http://zle.sk")', body: 'Skúška vzorca v exporte.', department_id: matrikaDept })).status, 201);
  const mx = await csvRes(matrikarka, `?from=2020-01-01&to=${localDay()}`);
  const mxText = mx.body.toString('utf8');
  assert.ok(mx.status === 200 && /text\/csv/.test(mx.headers.get('content-type')) && /^attachment;/.test(mx.headers.get('content-disposition')), 'export je CSV na stiahnutie');
  assert.ok(mxText.startsWith('\ufeffČíslo podania;Prijaté;'), 'UTF-8 s BOM a bodkočiarkami pre Excel');
  assert.ok(mxText.includes(f3.code) && !mxText.includes(f1.code), 'matrikárka exportuje iba podania, ktoré vidí');
  assert.ok(mxText.includes("\"'=HYPERLINK(\"\"http://zle.sk\"\")\""), 'vzorec je v exporte neškodný');
  const lx = (await csvRes(lead, `?from=${localDay()}&to=${localDay()}`)).body.toString('utf8');
  const f1line = lx.split('\r\n').find((l) => l.startsWith(f1.code + ';'));
  assert.ok(f1line && f1line.split(';')[9] !== '' && lx.includes(f2.code), 'vedenie exportuje všetko, uzavreté s dátumom uzavretia');
  // reporty pre vedenie obce a poslancov: iba súhrnné čísla
  assert.strictEqual((await matrikarka.call('GET', '/api/reports')).status, 403, 'zamestnanec reporty nemá');
  assert.strictEqual((await demoCit.call('GET', '/api/reports/filings')).status, 403, 'občan reporty nemá');
  const posl = client();
  assert.strictEqual((await posl.call('POST', '/api/auth/login', { email: 'poslanec1@ruskov.local', password: 'Zamestnanec-2026!' })).data.setup2fa, true);
  await posl.refresh();
  const pSecret = (await posl.call('POST', '/api/mfa/totp/setup')).data.secret.replace(/ /g, '');
  assert.strictEqual((await posl.call('POST', '/api/mfa/totp/enable', { code: totp.hotp(totp.unbase32(pSecret), totp.step()) })).status, 200);
  const kinds = (await posl.call('GET', '/api/reports')).data.kinds.map((k) => k.id);
  assert.deepStrictEqual(kinds, ['visits', 'podnety', 'filings', 'deadlines', 'waste', 'eservices', 'traffic'], 'poslanec vidí zoznam reportov');
  const rq = (c, kind, q) => c.call('GET', `/api/reports/${kind}${q}`);
  assert.strictEqual((await rq(posl, 'filings', '?from=2026-02-30&to=2026-03-01')).status, 400, 'neplatný dátum reportu');
  assert.strictEqual((await rq(posl, 'filings', `?from=${localDay()}&to=${localDay(-1)}`)).status, 400, 'od musí byť pred do');
  assert.strictEqual((await rq(posl, 'filings', `?from=${localDay(-800)}&to=${localDay()}`)).status, 400, 'najviac 2 roky');
  assert.strictEqual((await rq(posl, 'nieco', '')).status, 404, 'neznámy report');
  const period = `?from=${localDay(-200)}&to=${localDay()}`;
  const reports = {};
  for (const k of kinds) {
    const r = await rq(posl, k, period);
    assert.strictEqual(r.status, 200, `report ${k}`);
    assert.ok(Array.isArray(r.data.sections) && r.data.sections.length && r.data.from === localDay(-200), `report ${k} má sekcie a obdobie`);
    reports[k] = r.data;
  }
  const fStats = Object.fromEntries(reports.filings.sections[0].items);
  assert.ok(fStats['Prijaté podania'] >= 3, 'report podateľne počíta prijaté podania');
  assert.ok(String(fStats['Uzavreté v lehote']).includes('%'), 'report podateľne počíta vybavenie v lehote');
  assert.ok(reports.waste.sections.some((x) => x.title.startsWith('Poplatky za rok')), 'report odpadov obsahuje súčty poplatkov');
  assert.ok(reports.visits.sections[0].items.some(([k]) => k === 'Vybavení ľudia'), 'report vybavených ľudí');
  const allText = JSON.stringify(reports);
  assert.ok(!allText.includes('@') && !allText.includes(f1.code) && !allText.includes('HYPERLINK'), 'reporty neobsahujú e-maily, čísla ani texty podaní');
  assert.strictEqual((await rq(lead, 'filings', period)).status, 200, 'zástupca starostu vidí reporty');
  assert.strictEqual((await rq(adm, 'deadlines', period)).status, 200, 'admin vidí reporty');
  const repCsv = await posl.raw('GET', `/api/reports/filings${period}&format=csv`);
  const rcText = repCsv.body.toString('utf8');
  assert.ok(repCsv.status === 200 && /text\/csv/.test(repCsv.headers.get('content-type')) && rcText.startsWith('\ufeffPodateľňa\r\nObdobie: '), 'report ako CSV pre Excel');
  assert.ok((await adm.call('GET', '/api/admin/audit')).data.audit.some((a) => a.action === 'report.export'), 'stiahnutie reportu je v audite');
  rawF.close();
  assert.strictEqual((await fetch(B + '/podanie')).status, 200, 'stránka Podateľňa');
  console.log('✓ API: reporty pre vedenie a poslancov (iba súhrnné čísla, oprávnenia, obdobie, CSV, audit), podateľňa (lehoty a pripomienky, prehľad pre vedenie, export pre registratúru, prílohy s kontrolou a nemennosťou, potvrdenie o prijatí s odtlačkom, oddelenie alebo spoločný zoznam, prevzatie, posunutie, odpoveď a doplnenie, stavy, zástupca starostu, nemenná história), oddelenia (správa adminom, záložka v sekcii Úrad, skrytie, zmazanie iba nepoužívaného), kontakty na zamestnancov (iba admin, povinné oddelenie, fotka so súhlasom bez skrytých údajov, zakódovaný e-mail), odpady (verejné súčty bez čísel nádob, skryté malé súčty, môj odpad, CSV s kontrolou a prepisom, majitelia nádob, podnikatelia a firmy s IČO a prevádzkami, cenník podľa kategórie a paušál, párovací kód (domácnosť, prevádzky s rovnakým IČO, upozornenie, odpojenie občanom, obmedzenie pokusov), registrácia s typom, adresou a kódom, Moje údaje, návrhy spárovania, import platiteľov z CSV, menovci st./ml., spárovanie a odpojenie kont, priradenie nádob, výmena čipu, veľkosti, ceny, preplatok a nedoplatok), odkaz v pozvánke odolný voči podvrhnutej hlavičke Host, pozvánka s oddelením, Poslať mail, overenie e-mailu pri registrácii, viac oddelení na zamestnanca, počet kusov, kolízie termínov, povinné 2FA, záložné kódy, pozvánky, Zastupiteľstvo, podnety bez prihlásenia, nemenný register');
})().catch((e) => { console.error('✗', e.message); process.exitCode = 1; }).finally(() => { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
