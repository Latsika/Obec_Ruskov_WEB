'use strict';
/*
 * Podnety občanov – aj bez prihlásenia.
 *  - Verejný formulár /podnet: kategória, predmet, text, miesto, voliteľná fotka/PDF, voliteľný kontakt.
 *  - Občan dostane kód a kľúč (napr. PN-2026-0007 + kľúč) na sledovanie stavu; kľúč je v DB iba ako hash.
 *  - Každý podnet sa automaticky zapíše do priestoru Zastupiteľstvo (téma „Podnety občanov“) a do nemenného registra.
 *  - Podnet sa nedá zmazať ani prepísať (DB poistky); meniť sa dá iba stav, vždy s odôvodnením a záznamom v registri.
 *  - Ochrana proti spamu bez služieb tretích strán: časový token, skryté pole, limit na IP adresu (IP sa neukladá).
 *  - Kontakt na občana vidí iba starosta a úrad; poslanci vidia obsah podnetu bez osobných údajov.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { contentHash } = require('./ledger');
const imgclean = require('./imgclean');

const CATEGORIES = ['Cesty a doprava', 'Verejný poriadok a bezpečnosť', 'Životné prostredie a zeleň', 'Odpady', 'Osvetlenie', 'Žiadosť o odstránenie', 'Návrh pre zastupiteľstvo', 'Pochvala', 'Iné'];
const STATUS = { prijaty: 'Prijatý', v_rieseni: 'V riešení', na_zastupitelstvo: 'Zaradený na zastupiteľstvo', vybaveny: 'Vybavený', odlozeny: 'Odložený' };
const REASON_REQUIRED = ['vybaveny', 'odlozeny'];

module.exports = function register({ route, need, json, HttpError, readJson, readBody, db, audit, sec, cfg, ledger, notify, clientIp }) {
  const q = (sql) => db.prepare(sql);
  const formKey = crypto.randomBytes(32); // podpis časových tokenov formulára (platí do reštartu)
  const submitLimiter = sec.createLimiter({ windowMs: 60 * 60e3, max: 5 });
  const statusLimiter = sec.createLimiter({ windowMs: 15 * 60e3, max: 30 });
  const pendingFiles = new Map(); // fileId → token formulára (príloha patrí k jednému odoslaniu)
  const dir = path.join(cfg.uploadsDir, 'council');

  const signToken = (ts) => `${ts}.${crypto.createHmac('sha256', formKey).update(String(ts)).digest('base64url').slice(0, 22)}`;
  function checkToken(t) {
    const [ts, sig] = String(t || '').split('.');
    if (!ts || signToken(ts) !== `${ts}.${sig}`) throw new HttpError(400, 'Formulár vypršal. Obnovte stránku a skúste to znova.');
    const age = Date.now() - Number(ts);
    if (age < 3000) throw new HttpError(400, 'Formulár bol odoslaný príliš rýchlo. Skúste to znova o pár sekúnd.');
    if (age > 3 * 3600e3) throw new HttpError(400, 'Formulár vypršal. Obnovte stránku a skúste to znova.');
  }
  const members = () => q(`SELECT id FROM users WHERE active = 1 AND pass_hash <> '!' AND (role IN ('admin','mayor','deputy') OR council_access = 1)`).all();
  const isLead = (u) => ['mayor', 'admin'].includes(u.role);
  const councilMember = (ctx) => { const u = need(ctx); if (!u.council) throw new HttpError(403, 'Iba pre členov Zastupiteľstva.'); return u; };
  const seal = () => { const h = ledger.head(); return { seq: h.seq, hash: h.hash, ts: h.ts }; };
  const history = (id) => q("SELECT ts, actor_name, action, summary FROM council_ledger WHERE entity = 'podnet' AND entity_id = ? ORDER BY seq").all(String(id));

  // ---------- verejné
  route('GET', '/api/podnety/form', (ctx) => json(ctx.res, 200, { token: signToken(Date.now()), categories: CATEGORIES, seal: seal() }));
  route('GET', '/api/podnety/seal', (ctx) => json(ctx.res, 200, seal()));

  route('POST', '/api/podnety/file', { csrf: false }, async (ctx) => {
    const p = ctx.url.searchParams;
    checkToken(p.get('token'));
    if (!submitLimiter.hit('f|' + clientIp(ctx.req)).allowed) throw new HttpError(429, 'Príliš veľa pokusov. Skúste to neskôr.');
    const filename = sec.cleanText(p.get('filename'), 120).replace(/[/\\]/g, '_');
    const ext = filename.split('.').pop().toLowerCase();
    if (!['jpg', 'jpeg', 'png', 'pdf'].includes(ext)) throw new HttpError(400, 'Priložiť môžete fotku (JPG, PNG) alebo PDF.');
    let buf = await readBody(ctx.req, 10 * 1024 * 1024);
    const MAGIC = { pdf: [0x25, 0x50, 0x44, 0x46], png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff], jpeg: [0xff, 0xd8, 0xff] };
    if (!buf.length || !MAGIC[ext].every((b, i) => buf[i] === b)) throw new HttpError(400, 'Obsah súboru nezodpovedá jeho prípone.');
    buf = imgclean.clean(buf, ext); // GPS poloha a údaje o telefóne preč
    const id = crypto.randomUUID(); const stored = `${id}.${ext === 'jpeg' ? 'jpg' : ext}`;
    fs.writeFileSync(path.join(dir, stored), buf, { mode: 0o640, flag: 'wx' });
    q('INSERT INTO council_files (id, filename, stored_name, mime, size, sha256, uploaded_by) VALUES (?,?,?,?,?,?,NULL)')
      .run(id, filename, stored, ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : 'image/jpeg', buf.length, sec.sha256(buf));
    ledger.append({ actor: { name: 'občan' }, action: 'file.upload', entity: 'file', entityId: id, summary: `Príloha k podnetu (${buf.length} B)`, dataHash: sec.sha256(buf) });
    pendingFiles.set(id, p.get('token'));
    json(ctx.res, 201, { id, size: buf.length });
  });

  route('POST', '/api/podnety', { csrf: false }, async (ctx) => {
    const b = await readJson(ctx.req);
    if (b.website) throw new HttpError(400, 'Formulár sa nepodarilo odoslať.'); // skryté pole – vypĺňajú ho iba roboty
    checkToken(b.token);
    if (!submitLimiter.hit(clientIp(ctx.req)).allowed) throw new HttpError(429, 'Z tohto pripojenia prišlo veľa podnetov. Skúste to o hodinu alebo zavolajte na úrad.');
    const category = CATEGORIES.includes(b.category) ? b.category : 'Iné';
    const subject = sec.cleanText(b.subject, 160); const body = sec.cleanText(b.body, 5000); const location = sec.cleanText(b.location, 200);
    if (subject.length < 3) throw new HttpError(400, 'Napíšte stručný predmet podnetu.');
    if (body.length < 10) throw new HttpError(400, 'Popíšte podnet aspoň jednou vetou.');
    const anonymous = b.anonymous === true || !ctx.session;
    const name = anonymous && !b.contact_name ? null : sec.cleanText(b.contact_name || ctx.session?.user.name, 120) || null;
    const email = sec.cleanText(b.contact_email || (!anonymous ? ctx.session?.user.email : ''), 254) || null;
    const phone = sec.cleanText(b.contact_phone, 30) || null;
    if (email && !sec.EMAIL_RE.test(email)) throw new HttpError(400, 'E-mail nie je platný.');
    if ((name || email || phone) && b.consent !== true) throw new HttpError(400, 'Ak uvádzate kontakt, potvrďte súhlas so spracovaním údajov.');
    let fileId = null;
    if (b.file_id) {
      if (pendingFiles.get(String(b.file_id)) !== b.token) throw new HttpError(400, 'Príloha nepatrí k tomuto formuláru.');
      fileId = String(b.file_id); pendingFiles.delete(fileId);
    }
    const year = new Date().getFullYear();
    const n = q("SELECT COUNT(*) c FROM podnety WHERE code LIKE ?").get(`PN-${year}-%`).c + 1;
    const code = `PN-${year}-${String(n).padStart(4, '0')}`;
    const key = sec.randomToken(9).replace(/[-_]/g, 'x');

    db.exec('BEGIN IMMEDIATE');
    try {
      const t = q("INSERT INTO council_threads (title, category, created_by) VALUES (?, 'Podnety občanov', NULL)").run(`Podnet ${code}: ${subject}`);
      const tid = Number(t.lastInsertRowid);
      const r = q(`INSERT INTO podnety (code, key_hash, category, subject, body, location, file_id, contact_name, contact_email, contact_phone, citizen_id, thread_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(code, sec.sha256(key), category, subject, body, location, fileId, name, email, phone, anonymous ? null : ctx.session?.user.id ?? null, tid);
      const pid = Number(r.lastInsertRowid);
      const p = q('SELECT * FROM podnety WHERE id = ?').get(pid);
      const actor = { name: anonymous ? 'občan (anonymne)' : 'občan' };
      ledger.append({ actor, action: 'podnet.create', entity: 'podnet', entityId: pid, summary: `Podnet ${code} prijatý (${category})`, dataHash: contentHash.podnet(p) });
      const th = q('SELECT * FROM council_threads WHERE id = ?').get(tid);
      ledger.append({ actor, action: 'thread.create', entity: 'thread', entityId: tid, summary: `Téma k podnetu ${code}`, dataHash: contentHash.thread(th) });
      const m = q('INSERT INTO council_messages (thread_id, user_id, body, file_id) VALUES (?,NULL,?,?)')
        .run(tid, `Podnet od občana ${code}\nKategória: ${category}${location ? `\nMiesto: ${location}` : ''}\n\n${body}`, fileId);
      const msg = q('SELECT * FROM council_messages WHERE id = ?').get(Number(m.lastInsertRowid));
      ledger.append({ actor, action: 'message.create', entity: 'message', entityId: msg.id, summary: `Text podnetu ${code} v téme #${tid}`, dataHash: contentHash.message(msg) });
      db.exec('COMMIT');
      for (const mbr of members()) notify(mbr.id, null, `Nový podnet občana ${code}`, `${category}: ${subject}`, { url: `/zastupitelstvo#p${pid}`, topic: code }).catch(() => {});
      json(ctx.res, 201, { code, key, status: STATUS.prijaty, seal: seal() });
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  });

  route('POST', '/api/podnety/status', { csrf: false }, async (ctx) => {
    if (!statusLimiter.hit(clientIp(ctx.req)).allowed) throw new HttpError(429, 'Príliš veľa pokusov.');
    const b = await readJson(ctx.req);
    const p = q('SELECT * FROM podnety WHERE code = ?').get(String(b.code || '').trim().toUpperCase());
    if (!p || !crypto.timingSafeEqual(Buffer.from(p.key_hash), Buffer.from(sec.sha256(String(b.key || '').trim())))) throw new HttpError(404, 'Podnet s týmto kódom a kľúčom sme nenašli.');
    json(ctx.res, 200, { code: p.code, category: p.category, subject: p.subject, created_at: p.created_at, status: p.status, status_label: STATUS[p.status],
      status_reason: p.status_reason, public_reply: p.public_reply,
      history: history(p.id).filter((h) => !h.action.startsWith('podnet.hide')).map((h) => ({ ts: h.ts, text: h.summary })) });
  });

  // ---------- Zastupiteľstvo
  const view = (p, u) => ({
    id: p.id, code: p.code, category: p.category, subject: p.subject, body: p.hidden && !p.reveal ? null : p.body, location: p.location,
    file: p.file_id ? { id: p.file_id, filename: p.filename, size: p.size } : null,
    status: p.status, status_label: STATUS[p.status], status_reason: p.status_reason, public_reply: p.public_reply, hidden: !!p.hidden,
    thread_id: p.thread_id, created_at: p.created_at,
    // kontakt vidí iba starosta a úrad (minimalizácia osobných údajov)
    contact: isLead(u) ? { name: p.contact_name, email: p.contact_email, phone: p.contact_phone, registered: !!p.citizen_id } : { anonymous: !p.contact_name && !p.contact_email && !p.contact_phone },
  });
  const getPodnet = (id) => {
    const p = q('SELECT p.*, f.filename, f.size FROM podnety p LEFT JOIN council_files f ON f.id = p.file_id WHERE p.id = ?').get(Number(id));
    if (!p) throw new HttpError(404, 'Podnet neexistuje.');
    return p;
  };

  route('GET', '/api/council/podnety', (ctx) => {
    const u = councilMember(ctx);
    const rows = q('SELECT p.*, f.filename, f.size FROM podnety p LEFT JOIN council_files f ON f.id = p.file_id ORDER BY p.id DESC LIMIT 500').all();
    json(ctx.res, 200, { podnety: rows.map((p) => view(p, u)), statuses: STATUS, canManage: isLead(u) });
  });
  route('GET', '/api/council/podnety/:id', (ctx) => {
    const u = councilMember(ctx);
    const p = getPodnet(ctx.params.id); p.reveal = true; // člen si môže skrytý obsah zobraziť – nič nezmizne
    audit(u.id, 'podnet.view', p.code);
    json(ctx.res, 200, { podnet: view(p, u), history: history(p.id), statuses: STATUS, canManage: isLead(u) });
  });
  route('POST', '/api/council/podnety/:id/status', async (ctx) => {
    const u = councilMember(ctx); if (!isLead(u)) throw new HttpError(403, 'Stav podnetu mení starosta alebo úrad.');
    const b = await readJson(ctx.req); const p = getPodnet(ctx.params.id);
    if (!STATUS[b.status]) throw new HttpError(400, 'Neplatný stav.');
    const reason = sec.cleanText(b.reason, 500);
    if (REASON_REQUIRED.includes(b.status) && reason.length < 5) throw new HttpError(400, 'Pri vybavení alebo odložení uveďte odôvodnenie.');
    q("UPDATE podnety SET status = ?, status_reason = ?, updated_at = datetime('now') WHERE id = ?").run(b.status, reason, p.id);
    ledger.append({ actor: u, action: 'podnet.status', entity: 'podnet', entityId: p.id, summary: `${STATUS[p.status]} → ${STATUS[b.status]}${reason ? ': ' + reason : ''}`, dataHash: contentHash.state(b.status, reason) });
    if (p.citizen_id) notify(p.citizen_id, null, `Podnet ${p.code}: ${STATUS[b.status]}`, reason || 'Stav vášho podnetu sa zmenil.', { url: `/podnet#${p.code}`, topic: p.code }).catch(() => {});
    json(ctx.res, 200, { ok: true });
  });
  route('POST', '/api/council/podnety/:id/reply', async (ctx) => {
    const u = councilMember(ctx); if (!isLead(u)) throw new HttpError(403, 'Odpoveď občanovi zverejňuje starosta alebo úrad.');
    const b = await readJson(ctx.req); const p = getPodnet(ctx.params.id); const text = sec.cleanText(b.text, 3000);
    if (text.length < 5) throw new HttpError(400, 'Napíšte odpoveď.');
    q("UPDATE podnety SET public_reply = ?, updated_at = datetime('now') WHERE id = ?").run(text, p.id);
    ledger.append({ actor: u, action: 'podnet.reply', entity: 'podnet', entityId: p.id, summary: `Odpoveď občanovi: ${text.slice(0, 200)}`, dataHash: contentHash.state('reply', text) });
    if (p.citizen_id) notify(p.citizen_id, null, `Odpoveď na podnet ${p.code}`, text.slice(0, 160), { url: `/podnet#${p.code}`, topic: p.code }).catch(() => {});
    json(ctx.res, 200, { ok: true });
  });
  route('POST', '/api/council/podnety/:id/hide', async (ctx) => {
    const u = councilMember(ctx); if (!isLead(u)) throw new HttpError(403, 'Iba starosta alebo úrad.');
    const b = await readJson(ctx.req); const p = getPodnet(ctx.params.id); const reason = sec.cleanText(b.reason, 300);
    if (b.hidden && reason.length < 5) throw new HttpError(400, 'Uveďte dôvod skrytia (napr. vulgárny obsah).');
    q('UPDATE podnety SET hidden = ? WHERE id = ?').run(b.hidden ? 1 : 0, p.id);
    ledger.append({ actor: u, action: b.hidden ? 'podnet.hide' : 'podnet.unhide', entity: 'podnet', entityId: p.id, summary: b.hidden ? `Obsah skrytý v zozname: ${reason}` : 'Obsah znova zobrazený', dataHash: contentHash.state(b.hidden ? 'hidden' : 'shown', reason) });
    json(ctx.res, 200, { ok: true });
  });

  // anonymizácia kontaktov po 2 rokoch od uzavretia (GDPR) – text podnetu a register ostávajú
  const purge = () => q("UPDATE podnety SET contact_name = NULL, contact_email = NULL, contact_phone = NULL WHERE status IN ('vybaveny','odlozeny') AND updated_at < datetime('now','-730 days')").run();
  purge(); setInterval(purge, 24 * 3600e3).unref();

  return { STATUS, getPodnet };
};
