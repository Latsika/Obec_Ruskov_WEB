'use strict';
/*
 * Priestor Zastupiteľstvo – neverejná komunikácia poslancov, starostu a obecného úradu.
 * Prístup: starosta, poslanci, administrátor a zamestnanci s povoleným prístupom – vždy s 2FA.
 *  - Diskusie (vlákna) podľa tém, prílohy (materiály), potvrdenia o prečítaní.
 *  - Zasadnutia OZ s programom a potvrdzovaním účasti.
 *  - Nové príspevky a zasadnutia → push upozornenia členom.
 * Správy sa nedajú natrvalo zmazať (evidencia), autor ich môže do 15 minút stiahnuť.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CATEGORIES = ['Všeobecné', 'Rozpočet a financie', 'Zasadnutia OZ', 'Investície a projekty', 'Podnety občanov', 'Personálne'];
const ITEM_STATUS = { navrhnuty: 'Navrhnutý', zaradeny: 'Zaradený do programu', prerokovany: 'Prerokovaný', presunuty: 'Presunutý', stiahnuty: 'Stiahnutý' };
const ROLE_SK = { mayor: 'starosta', deputy: 'poslanec', admin: 'obecný úrad', employee: 'obecný úrad', editor: 'obecný úrad', citizen: 'občan' };

const { contentHash } = require('./ledger');

module.exports = function register({ route, need, json, HttpError, readJson, readBody, db, audit, sec, cfg, checkUpload, notify, ledger, backupsDir }) {
  const q = (sql) => db.prepare(sql);
  const dir = path.join(cfg.uploadsDir, 'council');
  fs.mkdirSync(dir, { recursive: true, mode: 0o750 });

  const member = (ctx) => {
    const u = need(ctx);
    if (!u.council) throw new HttpError(403, 'Priestor Zastupiteľstvo je dostupný iba poslancom, starostovi a poverenému úradu.');
    return u;
  };
  const isLead = (u) => ['mayor', 'admin'].includes(u.role);
  const members = () => q(`SELECT id, name, role, title, last_login_at FROM users WHERE active = 1 AND pass_hash <> '!'
    AND (role IN ('admin','mayor','deputy') OR council_access = 1) ORDER BY CASE role WHEN 'mayor' THEN 0 WHEN 'deputy' THEN 1 ELSE 2 END, name`).all();
  const row = (table, id) => q(`SELECT * FROM ${table} WHERE id = ?`).get(Number(id));
  const logThread = (u, id, summary) => ledger.append({ actor: u, action: 'thread.create', entity: 'thread', entityId: id, summary, dataHash: contentHash.thread(row('council_threads', id)) });
  const logMessage = (u, id, summary) => ledger.append({ actor: u, action: 'message.create', entity: 'message', entityId: id, summary, dataHash: contentHash.message(row('council_messages', id)) });
  const tellOthers = (authorId, title, body, url, topic) => {
    for (const m of members()) if (m.id !== authorId) notify(m.id, null, title, body, { url, topic }).catch(() => {});
  };

  route('GET', '/api/council/members', (ctx) => { member(ctx); json(ctx.res, 200, { members: members().map((m) => ({ ...m, role_sk: ROLE_SK[m.role] })), categories: CATEGORIES }); });

  // ---------- prílohy
  route('POST', '/api/council/files', async (ctx) => {
    const u = member(ctx);
    const filename = sec.cleanText(ctx.url.searchParams.get('filename'), 150).replace(/[/\\]/g, '_');
    const buf = await readBody(ctx.req, cfg.maxUploadMb * 1024 * 1024);
    const { ext, mime } = checkUpload(filename, buf);
    const id = crypto.randomUUID(); const stored = `${id}.${ext}`;
    fs.writeFileSync(path.join(dir, stored), buf, { mode: 0o640, flag: 'wx' });
    q('INSERT INTO council_files (id, filename, stored_name, mime, size, sha256, uploaded_by) VALUES (?,?,?,?,?,?,?)').run(id, filename, stored, mime, buf.length, sec.sha256(buf), u.id);
    ledger.append({ actor: u, action: 'file.upload', entity: 'file', entityId: id, summary: `Príloha ${filename} (${buf.length} B)`, dataHash: sec.sha256(buf) });
    audit(u.id, 'council.file_upload', filename);
    json(ctx.res, 201, { id, filename, size: buf.length });
  });
  route('GET', '/api/council/files/:id', (ctx) => {
    const u = member(ctx);
    const f = q('SELECT * FROM council_files WHERE id = ?').get(ctx.params.id); if (!f) throw new HttpError(404, 'Súbor neexistuje.');
    const buf = fs.readFileSync(path.join(dir, path.basename(f.stored_name)));
    if (sec.sha256(buf) !== f.sha256) throw new HttpError(500, 'Kontrola integrity súboru zlyhala.');
    audit(u.id, 'council.file_download', f.filename);
    ctx.res.writeHead(200, { 'Content-Type': f.mime, 'Content-Length': buf.length, 'Cache-Control': 'private, no-store',
      'Content-Disposition': `attachment; filename="${f.filename.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.filename)}` });
    ctx.res.end(buf);
  });

  // ---------- diskusie
  route('GET', '/api/council/threads', (ctx) => {
    const u = member(ctx);
    const rows = q(`SELECT t.*, cu.name author,
        (SELECT COUNT(*) FROM council_messages m WHERE m.thread_id = t.id AND m.deleted_at IS NULL) messages,
        (SELECT COUNT(*) FROM council_messages m WHERE m.thread_id = t.id AND m.deleted_at IS NULL AND m.id > COALESCE((SELECT last_read_id FROM council_reads r WHERE r.thread_id = t.id AND r.user_id = ?), 0) AND COALESCE(m.user_id, 0) <> ?) unread,
        (SELECT body FROM council_messages m WHERE m.thread_id = t.id AND m.deleted_at IS NULL ORDER BY m.id DESC LIMIT 1) last_body,
        (SELECT COALESCE(uu.name, 'Občan') FROM council_messages m LEFT JOIN users uu ON uu.id = m.user_id WHERE m.thread_id = t.id AND m.deleted_at IS NULL ORDER BY m.id DESC LIMIT 1) last_author
      FROM council_threads t LEFT JOIN users cu ON cu.id = t.created_by ORDER BY t.pinned DESC, t.last_activity DESC LIMIT 200`).all(u.id, u.id);
    json(ctx.res, 200, { threads: rows.map((r) => ({ ...r, last_body: (r.last_body || '').slice(0, 140) })) });
  });

  route('POST', '/api/council/threads', async (ctx) => {
    const u = member(ctx); const b = await readJson(ctx.req);
    const title = sec.cleanText(b.title, 160); const body = sec.cleanText(b.body, 10000);
    if (title.length < 3 || !body) throw new HttpError(400, 'Vyplňte názov aj text príspevku.');
    const cat = CATEGORIES.includes(b.category) ? b.category : 'Všeobecné';
    const fileId = b.file_id && q('SELECT id FROM council_files WHERE id = ? AND uploaded_by = ?').get(String(b.file_id), u.id) ? String(b.file_id) : null;
    const t = q('INSERT INTO council_threads (title, category, created_by) VALUES (?,?,?)').run(title, cat, u.id);
    const tid = Number(t.lastInsertRowid);
    const m = q('INSERT INTO council_messages (thread_id, user_id, body, file_id) VALUES (?,?,?,?)').run(tid, u.id, body, fileId);
    logThread(u, tid, `Nová téma: ${title}`); logMessage(u, Number(m.lastInsertRowid), `Úvodný príspevok v téme #${tid}`);
    q('INSERT OR REPLACE INTO council_reads (thread_id, user_id, last_read_id) VALUES (?,?,?)').run(tid, u.id, Number(m.lastInsertRowid));
    audit(u.id, 'council.thread_create', title);
    tellOthers(u.id, `Nová téma: ${title}`, `${u.name}: ${body.slice(0, 140)}`, `/zastupitelstvo#t${tid}`, `t${tid}`);
    json(ctx.res, 201, { id: tid });
  });

  route('GET', '/api/council/threads/:id', (ctx) => {
    const u = member(ctx); const id = Number(ctx.params.id);
    const t = q('SELECT t.*, cu.name author FROM council_threads t LEFT JOIN users cu ON cu.id = t.created_by WHERE t.id = ?').get(id);
    if (!t) throw new HttpError(404, 'Téma neexistuje.');
    const msgs = q(`SELECT m.id, m.user_id, m.body, m.created_at, m.deleted_at, u.name author, u.role, u.title, f.id file_id, f.filename, f.size file_size
      FROM council_messages m LEFT JOIN users u ON u.id = m.user_id LEFT JOIN council_files f ON f.id = m.file_id WHERE m.thread_id = ? ORDER BY m.id`).all(id)
      .map((m) => (m.deleted_at ? { ...m, withdrawn_body: m.body, body: '' } : m)).map((m) => ({ ...m, role_sk: ROLE_SK[m.role] || '' }));
    const lastId = msgs.length ? msgs[msgs.length - 1].id : 0;
    q('INSERT INTO council_reads (thread_id, user_id, last_read_id) VALUES (?,?,?) ON CONFLICT(thread_id, user_id) DO UPDATE SET last_read_id = excluded.last_read_id').run(id, u.id, lastId);
    const reads = q('SELECT r.user_id, r.last_read_id FROM council_reads r WHERE r.thread_id = ?').all(id);
    const all = members();
    const seenLast = reads.filter((r) => r.last_read_id >= lastId).map((r) => r.user_id);
    json(ctx.res, 200, { thread: t, messages: msgs, canModerate: isLead(u), me: u.id,
      readBy: all.filter((m) => seenLast.includes(m.id)).map((m) => m.name), notRead: all.filter((m) => !seenLast.includes(m.id)).map((m) => m.name) });
  });

  route('POST', '/api/council/threads/:id/messages', async (ctx) => {
    const u = member(ctx); const id = Number(ctx.params.id); const b = await readJson(ctx.req);
    const t = q('SELECT * FROM council_threads WHERE id = ?').get(id); if (!t) throw new HttpError(404, 'Téma neexistuje.');
    if (t.closed && !isLead(u)) throw new HttpError(400, 'Téma je uzavretá.');
    const body = sec.cleanText(b.body, 10000);
    const fileId = b.file_id && q('SELECT id FROM council_files WHERE id = ? AND uploaded_by = ?').get(String(b.file_id), u.id) ? String(b.file_id) : null;
    if (!body && !fileId) throw new HttpError(400, 'Napíšte správu.');
    const m = q('INSERT INTO council_messages (thread_id, user_id, body, file_id) VALUES (?,?,?,?)').run(id, u.id, body || '(príloha)', fileId);
    logMessage(u, Number(m.lastInsertRowid), `Príspevok v téme #${id}`);
    q("UPDATE council_threads SET last_activity = datetime('now') WHERE id = ?").run(id);
    q('INSERT INTO council_reads (thread_id, user_id, last_read_id) VALUES (?,?,?) ON CONFLICT(thread_id, user_id) DO UPDATE SET last_read_id = excluded.last_read_id').run(id, u.id, Number(m.lastInsertRowid));
    tellOthers(u.id, `${t.title}`, `${u.name}: ${(body || 'príloha').slice(0, 160)}`, `/zastupitelstvo#t${id}`, `t${id}`);
    json(ctx.res, 201, { id: Number(m.lastInsertRowid) });
  });

  route('DELETE', '/api/council/messages/:id', (ctx) => {
    const u = member(ctx);
    const m = q("SELECT *, (julianday('now') - julianday(created_at)) * 1440 AS age FROM council_messages WHERE id = ?").get(Number(ctx.params.id));
    if (!m || m.deleted_at) throw new HttpError(404, 'Správa neexistuje.');
    if (!(m.user_id === u.id && m.age <= 15) && !isLead(u)) throw new HttpError(403, 'Svoju správu môžete stiahnuť do 15 minút; neskôr iba starosta.');
    q("UPDATE council_messages SET deleted_at = datetime('now') WHERE id = ?").run(m.id);
    ledger.append({ actor: u, action: 'message.withdraw', entity: 'message', entityId: m.id, summary: `Správa #${m.id} stiahnutá ${m.user_id === u.id ? 'autorom' : 'starostom/úradom'} (pôvodné znenie zostáva v databáze)`, dataHash: contentHash.message(m) });
    audit(u.id, 'council.message_withdraw', `#${m.id} (obsah zachovaný v DB pre evidenciu)`);
    json(ctx.res, 200, { ok: true });
  });

  route('PATCH', '/api/council/threads/:id', async (ctx) => {
    const u = member(ctx); if (!isLead(u)) throw new HttpError(403, 'Iba starosta alebo administrátor.');
    const b = await readJson(ctx.req); const id = Number(ctx.params.id);
    if (b.pinned !== undefined) q('UPDATE council_threads SET pinned = ? WHERE id = ?').run(b.pinned ? 1 : 0, id);
    if (b.closed !== undefined) q('UPDATE council_threads SET closed = ? WHERE id = ?').run(b.closed ? 1 : 0, id);
    audit(u.id, 'council.thread_update', `#${id} ${JSON.stringify(b)}`);
    ledger.append({ actor: u, action: 'thread.update', entity: 'thread', entityId: id, summary: [b.pinned !== undefined ? (b.pinned ? 'pripnutá' : 'odopnutá') : '', b.closed !== undefined ? (b.closed ? 'uzavretá' : 'znovu otvorená') : ''].filter(Boolean).join(', ') || 'zmena', dataHash: contentHash.state(JSON.stringify(b)) });
    json(ctx.res, 200, { ok: true });
  });

  // ---------- zasadnutia
  route('GET', '/api/council/meetings', (ctx) => {
    const u = member(ctx); const mem = members();
    const rows = q('SELECT m.*, cu.name author FROM meetings m LEFT JOIN users cu ON cu.id = m.created_by ORDER BY m.starts_at DESC LIMIT 50').all();
    for (const m of rows) {
      const rs = q('SELECT r.user_id, r.answer, r.note, u.name FROM meeting_rsvp r JOIN users u ON u.id = r.user_id WHERE r.meeting_id = ?').all(m.id);
      m.mine = rs.find((r) => r.user_id === u.id)?.answer || null;
      m.counts = { yes: rs.filter((r) => r.answer === 'yes').length, no: rs.filter((r) => r.answer === 'no').length, excused: rs.filter((r) => r.answer === 'excused').length, none: mem.length - rs.length };
      m.items = q('SELECT id, seq, title, description, proposer_name, source, podnet_id, status, status_reason, resolution, created_at FROM meeting_items WHERE meeting_id = ? ORDER BY seq').all(m.id)
        .map((it) => ({ ...it, status_label: ITEM_STATUS[it.status], podnet_code: it.podnet_id ? q('SELECT code FROM podnety WHERE id = ?').get(it.podnet_id)?.code : null }));
      m.rsvp = mem.map((x) => ({ name: x.name, role: ROLE_SK[x.role], answer: rs.find((r) => r.user_id === x.id)?.answer || null, note: rs.find((r) => r.user_id === x.id)?.note || '' }));
    }
    json(ctx.res, 200, { meetings: rows, canCreate: isLead(u), me: u.id, itemStatus: ITEM_STATUS });
  });
  route('POST', '/api/council/meetings', async (ctx) => {
    const u = member(ctx); if (!isLead(u)) throw new HttpError(403, 'Zasadnutie zvoláva starosta.');
    const b = await readJson(ctx.req);
    const title = sec.cleanText(b.title, 160) || 'Zasadnutie obecného zastupiteľstva';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '') || !/^\d{2}:\d{2}$/.test(b.time || '')) throw new HttpError(400, 'Zadajte dátum a čas.');
    const agenda = sec.cleanText(b.agenda, 5000); const place = sec.cleanText(b.place, 160);
    const t = q("INSERT INTO council_threads (title, category, created_by) VALUES (?, 'Zasadnutia OZ', ?)").run(`${title} – ${b.date.split('-').reverse().join('. ')}`, u.id);
    const tid = Number(t.lastInsertRowid);
    const mm = q('INSERT INTO council_messages (thread_id, user_id, body) VALUES (?,?,?)').run(tid, u.id, `Zvolávam ${title.toLowerCase()} na ${b.date.split('-').reverse().join('. ')} o ${b.time}${place ? ', ' + place : ''}.\n\nNávrh programu:\n${agenda || '(bude doplnený)'}\n\nMateriály a pripomienky pridávajte do tejto témy. Potvrďte, prosím, účasť v časti Zasadnutia.`);
    const r = q('INSERT INTO meetings (title, starts_at, place, agenda, created_by, thread_id) VALUES (?,?,?,?,?,?)').run(title, `${b.date} ${b.time}`, place, agenda, u.id, tid);
    logThread(u, tid, `Téma k zasadnutiu ${b.date}`); logMessage(u, Number(mm.lastInsertRowid), 'Pozvánka na zasadnutie');
    ledger.append({ actor: u, action: 'meeting.create', entity: 'meeting', entityId: Number(r.lastInsertRowid), summary: `Zvolané: ${title}, ${b.date} ${b.time}`, dataHash: contentHash.meeting(row('meetings', r.lastInsertRowid)) });
    audit(u.id, 'council.meeting_create', `${title} ${b.date}`);
    tellOthers(u.id, 'Zvolané zasadnutie OZ', `${title}: ${b.date.split('-').reverse().join('. ')} o ${b.time}${place ? ', ' + place : ''}. Potvrďte účasť.`, '/zastupitelstvo#zasadnutia', `m${r.lastInsertRowid}`);
    json(ctx.res, 201, { id: Number(r.lastInsertRowid), thread_id: tid });
  });
  route('POST', '/api/council/meetings/:id/rsvp', async (ctx) => {
    const u = member(ctx); const b = await readJson(ctx.req);
    if (!['yes', 'no', 'excused'].includes(b.answer)) throw new HttpError(400, 'Neplatná odpoveď.');
    if (!q('SELECT 1 FROM meetings WHERE id = ?').get(Number(ctx.params.id))) throw new HttpError(404, 'Zasadnutie neexistuje.');
    q(`INSERT INTO meeting_rsvp (meeting_id, user_id, answer, note) VALUES (?,?,?,?)
       ON CONFLICT(meeting_id, user_id) DO UPDATE SET answer = excluded.answer, note = excluded.note, updated_at = datetime('now')`).run(Number(ctx.params.id), u.id, b.answer, sec.cleanText(b.note, 200));
    ledger.append({ actor: u, action: 'meeting.rsvp', entity: 'meeting', entityId: Number(ctx.params.id), summary: `Účasť: ${{ yes: 'príde', no: 'nepríde', excused: 'ospravedlnený' }[b.answer]}`, dataHash: contentHash.state(b.answer, sec.cleanText(b.note, 200)) });
    json(ctx.res, 200, { ok: true });
  });
  route('PATCH', '/api/council/meetings/:id', async (ctx) => {
    const u = member(ctx); if (!isLead(u)) throw new HttpError(403, 'Iba starosta.');
    const b = await readJson(ctx.req); if (!['planned', 'done', 'cancelled'].includes(b.status)) throw new HttpError(400, 'Neplatný stav.');
    q('UPDATE meetings SET status = ? WHERE id = ?').run(b.status, Number(ctx.params.id));
    ledger.append({ actor: u, action: 'meeting.status', entity: 'meeting', entityId: Number(ctx.params.id), summary: `Stav zasadnutia: ${{ planned: 'plánované', done: 'uskutočnené', cancelled: 'zrušené' }[b.status]}`, dataHash: contentHash.state(b.status) });
    if (b.status === 'cancelled') tellOthers(u.id, 'Zasadnutie OZ zrušené', 'Zvolané zasadnutie bolo zrušené. Podrobnosti v Zastupiteľstve.', '/zastupitelstvo#zasadnutia', `m${ctx.params.id}`);
    json(ctx.res, 200, { ok: true });
  });

  // ---------- body programu zasadnutí (nedajú sa zmazať – iba stiahnuť alebo presunúť s odôvodnením)
  function addItem(u, meetingId, { title, description, source = 'member', podnetId = null }) {
    const m = q('SELECT * FROM meetings WHERE id = ?').get(Number(meetingId));
    if (!m) throw new HttpError(404, 'Zasadnutie neexistuje.');
    if (m.status !== 'planned') throw new HttpError(400, 'Do uskutočneného alebo zrušeného zasadnutia sa body nepridávajú.');
    title = sec.cleanText(title, 200); description = sec.cleanText(description, 3000);
    if (title.length < 3) throw new HttpError(400, 'Zadajte názov bodu.');
    const seq = (q('SELECT MAX(seq) s FROM meeting_items WHERE meeting_id = ?').get(m.id).s || 0) + 1;
    const status = isLead(u) ? 'zaradeny' : 'navrhnuty';
    const r = q('INSERT INTO meeting_items (meeting_id, seq, title, description, proposer_id, proposer_name, source, podnet_id, status) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(m.id, seq, title, description, u.id, u.name, source, podnetId, status);
    const it = row('meeting_items', r.lastInsertRowid);
    ledger.append({ actor: u, action: 'item.create', entity: 'item', entityId: it.id, summary: `Bod ${seq} (${ITEM_STATUS[status]}) na zasadnutie ${m.starts_at.slice(0, 10)}: ${title}`, dataHash: contentHash.item(it) });
    tellOthers(u.id, isLead(u) ? 'Nový bod programu' : 'Návrh bodu programu', `${u.name}: ${title}`, '/zastupitelstvo#zasadnutia', `m${m.id}`);
    return it;
  }
  route('POST', '/api/council/meetings/:id/items', async (ctx) => {
    const u = member(ctx); const b = await readJson(ctx.req);
    const it = addItem(u, ctx.params.id, { title: b.title, description: b.description });
    json(ctx.res, 201, { id: it.id });
  });
  route('POST', '/api/council/items/:id/status', async (ctx) => {
    const u = member(ctx); const b = await readJson(ctx.req);
    const it = row('meeting_items', ctx.params.id); if (!it) throw new HttpError(404, 'Bod neexistuje.');
    if (!ITEM_STATUS[b.status] || b.status === 'navrhnuty') throw new HttpError(400, 'Neplatný stav.');
    const own = it.proposer_id === u.id && it.status === 'navrhnuty' && b.status === 'stiahnuty';
    if (!isLead(u) && !own) throw new HttpError(403, 'Stav bodu mení starosta; navrhovateľ môže svoj návrh stiahnuť.');
    const reason = sec.cleanText(b.reason, 500); const resolution = sec.cleanText(b.resolution, 500);
    if (['stiahnuty', 'presunuty'].includes(b.status) && reason.length < 5) throw new HttpError(400, 'Pri stiahnutí alebo presune bodu uveďte odôvodnenie.');
    q('UPDATE meeting_items SET status = ?, status_reason = ?, resolution = ? WHERE id = ?').run(b.status, reason, resolution || it.resolution, it.id);
    ledger.append({ actor: u, action: 'item.status', entity: 'item', entityId: it.id, summary: `Bod ${it.seq} „${it.title.slice(0, 80)}“: ${ITEM_STATUS[it.status]} → ${ITEM_STATUS[b.status]}${reason ? ' – ' + reason : ''}${resolution ? ' · ' + resolution : ''}`, dataHash: contentHash.state(b.status, reason) });
    tellOthers(u.id, 'Zmena v programe zasadnutia', `Bod „${it.title.slice(0, 60)}“: ${ITEM_STATUS[b.status]}${reason ? ' – ' + reason : ''}`, '/zastupitelstvo#zasadnutia', `i${it.id}`);
    json(ctx.res, 200, { ok: true });
  });
  // podnet občana → návrh bodu programu
  route('POST', '/api/council/podnety/:id/to-meeting', async (ctx) => {
    const u = member(ctx); const b = await readJson(ctx.req);
    const p = q('SELECT * FROM podnety WHERE id = ?').get(Number(ctx.params.id)); if (!p) throw new HttpError(404, 'Podnet neexistuje.');
    const it = addItem(u, b.meeting_id, { title: `Podnet občana ${p.code}: ${p.subject}`, description: `${p.category}${p.location ? ' · ' + p.location : ''}`, source: 'podnet', podnetId: p.id });
    if (isLead(u) && p.status !== 'na_zastupitelstvo') {
      q("UPDATE podnety SET status = 'na_zastupitelstvo', status_reason = ?, updated_at = datetime('now') WHERE id = ?").run(`Bod programu zasadnutia č. ${it.seq}`, p.id);
      ledger.append({ actor: u, action: 'podnet.status', entity: 'podnet', entityId: p.id, summary: `Zaradený na zastupiteľstvo ako bod ${it.seq}`, dataHash: contentHash.state('na_zastupitelstvo', `Bod programu zasadnutia č. ${it.seq}`) });
    } else {
      ledger.append({ actor: u, action: 'podnet.proposed', entity: 'podnet', entityId: p.id, summary: `${u.name} navrhol zaradiť podnet na zastupiteľstvo`, dataHash: contentHash.state('proposed', String(it.id)) });
    }
    json(ctx.res, 201, { item_id: it.id });
  });

  // ---------- register záznamov a jeho overenie
  route('GET', '/api/council/ledger', (ctx) => {
    member(ctx);
    const before = Number(ctx.url.searchParams.get('before')) || 1e12;
    const rows = q('SELECT seq, ts, actor_name, action, entity, entity_id, summary, hash FROM council_ledger WHERE seq < ? ORDER BY seq DESC LIMIT 100').all(before);
    json(ctx.res, 200, { entries: rows, head: ledger.head() });
  });
  route('POST', '/api/council/ledger/verify', (ctx) => {
    const u = member(ctx);
    const r = ledger.verify(backupsDir);
    audit(u.id, 'ledger.verify', r.ok ? `ok (${r.entries})` : `PROBLÉM: ${r.problems.length}`);
    if (!r.ok) for (const m of q("SELECT id FROM users WHERE role IN ('admin','mayor') AND active = 1").all()) notify(m.id, null, 'Register Zastupiteľstva: zistená nezhoda', r.problems[0], { url: '/zastupitelstvo#zaznamy', topic: 'ledger' }).catch(() => {});
    json(ctx.res, 200, r);
  });
};
