'use strict';
/**
 * Electronic filing office (podateľňa), stage A.
 * - A signed-in user with a verified e-mail files a submission for a chosen department or leaves it to the office
 *   (department NULL = shared pool). They get a number (POD-YYYY-NNNN) and a receipt in the account and by e-mail.
 * - Employees see the pool, their departments and submissions assigned to them; they take, assign, move,
 *   change status, reply to the citizen and write internal notes.
 * - The mayor and the deputy mayor see everything (overview of the office) but handle, assign and move only
 *   submissions of the "Vedenie obce" department; everything else, including the pool, is read-only for them.
 *   A submission of another department cannot be assigned to them directly, only moved to "Vedenie obce".
 *   The admin can do everything.
 * - Content and history cannot be deleted or rewritten (database triggers); every step is an event in the history.
 * - Stage B: attachments (citizen when filing and adding information, office when replying), at most 5 per message,
 *   25 MB each; uploaded first, attached on sending, then immutable. Unsent uploads are removed after 24 hours.
 *   Receipt data with a SHA-256 fingerprint of the content for a printable receipt.
 * - Stage C: the handling employee can change the deadline (with a reason, recorded in the history). Reminder
 *   REMINDER_DAYS before the deadline to the assignee (or the department), and a notice when it is overdue (also to
 *   the mayor and the deputy mayor); not while waiting for the citizen. Overview for the leadership and the admin,
 *   CSV export of the register for a date range (only submissions the user can see).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const imgclean = require('./imgclean');
const { TZ, addDays, nowLocal, hhmm } = require('./time');
const fmtLocal = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

const STATUS = { prijate: 'Prijaté', pridelene: 'Pridelené', vybavuje_sa: 'Vybavuje sa', caka_na_obcana: 'Čaká na vás', vybavene: 'Vybavené', odlozene: 'Odložené' };
const STAFF_STATUS = { ...STATUS, caka_na_obcana: 'Čaká na občana' };
const CLOSED = ['vybavene', 'odlozene'];
const REASON_REQUIRED = ['caka_na_obcana', 'vybavene', 'odlozene'];
const DUE_DAYS = 30;
const LEADERSHIP_SLUG = 'vedenie-obce';
const MAX_FILES_PER_MESSAGE = 5;
const FILE_MAX_BYTES = 25 * 1024 * 1024;
const MAX_PENDING_FILES = 10;
const PENDING_FILE_HOURS = 24;
const REMINDER_DAYS = 5;
const MAX_DEADLINE_DAYS = 365;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (d) => { if (!DATE_RE.test(d)) return false; const t = new Date(d + 'T12:00:00Z'); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; };
const skDate = (d) => d.split('-').reverse().map(Number).join('. ');

module.exports = function register({ route, need, json, HttpError, readJson, readBody, db, audit, sec, cfg, checkUpload, notify, mailer, getSettings, siteOrigin }) {
  const q = (sql) => db.prepare(sql);
  const createLimiter = sec.createLimiter({ windowMs: 60 * 60 * 1000, max: 10 });
  const uploadLimiter = sec.createLimiter({ windowMs: 60 * 60 * 1000, max: 30 });
  const filesDir = path.join(cfg.uploadsDir, 'filings');
  fs.mkdirSync(filesDir, { recursive: true, mode: 0o750 });
  const filePath = (stored) => path.join(filesDir, path.basename(stored));

  const isLead = (u) => u.role === 'mayor' || (u.role === 'deputy' && u.deputyMayor);
  const isStaff = (u) => u.role === 'admin' || u.role === 'employee' || isLead(u);
  const leadershipId = () => q('SELECT id FROM departments WHERE slug = ?').get(LEADERSHIP_SLUG)?.id ?? -1;
  const myDepartments = (u) => (isLead(u) ? [...u.departments, leadershipId()] : u.departments);

  const canSee = (u, f) => u.role === 'admin' || isLead(u) || f.department_id === null || f.assignee_id === u.id || myDepartments(u).includes(f.department_id);
  // handle = take, reply, change status
  const canHandle = (u, f) => {
    if (u.role === 'admin') return true;
    if (isLead(u)) return f.department_id === leadershipId();
    return u.role === 'employee' && canSee(u, f);
  };
  const canAssign = (u, f) => canHandle(u, f);

  const staffUser = (ctx) => {
    const u = need(ctx);
    if (!isStaff(u)) throw new HttpError(403, 'Podateľňa je dostupná zamestnancom úradu, starostovi a zástupcovi starostu.');
    return u;
  };
  const getFiling = (id) => {
    const f = q('SELECT * FROM filings WHERE id = ?').get(Number(id));
    if (!f) throw new HttpError(404, 'Podanie neexistuje.');
    return f;
  };
  const visibleDepartment = (id) => q('SELECT id, slug, name FROM departments WHERE id = ? AND visible = 1').get(Number(id));

  function addEvent(filingId, actor, kind, { text = '', detail = '', toCitizen = false } = {}) {
    return Number(q('INSERT INTO filing_events (filing_id, actor_id, actor_name, kind, visible_to_citizen, text, detail) VALUES (?,?,?,?,?,?,?)')
      .run(filingId, actor?.id ?? null, actor?.name ?? 'Systém', kind, toCitizen ? 1 : 0, text, detail).lastInsertRowid);
  }

  // ---- attachments: the user's own unsent uploads, attached to an event when the message is sent
  function pendingFiles(u, rawIds) {
    const ids = [...new Set((Array.isArray(rawIds) ? rawIds : []).map(String))];
    if (ids.length > MAX_FILES_PER_MESSAGE) throw new HttpError(400, `Priložiť môžete najviac ${MAX_FILES_PER_MESSAGE} súborov.`);
    return ids.map((id) => {
      const file = q('SELECT * FROM filing_files WHERE id = ? AND uploaded_by = ? AND filing_id IS NULL').get(id, u.id);
      if (!file) throw new HttpError(400, 'Príloha sa nenašla. Nahrajte ju znova.');
      return file;
    });
  }
  const attachFiles = (files, filingId, eventId) => {
    const set = q('UPDATE filing_files SET filing_id = ?, event_id = ? WHERE id = ?');
    for (const file of files) set.run(filingId, eventId, file.id);
  };
  const filesOfEvent = (eventId) => q('SELECT id, filename, size FROM filing_files WHERE event_id = ? ORDER BY created_at, filename').all(eventId);
  const contentHash = (f, files) => sec.sha256([f.code, f.created_at, f.citizen_name, f.citizen_email, f.subject, f.body, ...files.map((x) => `${x.filename}:${x.sha256}`)].join('\n'));
  const removePendingOlderThan = (hours) => {
    const old = q(`SELECT id, stored_name FROM filing_files WHERE filing_id IS NULL AND created_at < datetime('now', ?)`).all(`-${hours} hours`);
    for (const file of old) { q('DELETE FROM filing_files WHERE id = ?').run(file.id); fs.rmSync(filePath(file.stored_name), { force: true }); }
    return old.length;
  };
  removePendingOlderThan(PENDING_FILE_HOURS);
  setInterval(() => { removePendingOlderThan(PENDING_FILE_HOURS); runDeadlineCheck(); }, 3600e3).unref();
  const touch = (id, sets, args) => q(`UPDATE filings SET ${sets}, updated_at = datetime('now') WHERE id = ?`).run(...args, id);
  const inTransaction = (fn) => {
    db.exec('BEGIN');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };

  // Who is notified about a submission in a department: its employees; leadership also the mayor and the deputy mayor.
  // Pool, or a department without any staff account: all employees, the mayor and the deputy mayor.
  const leaderIds = () => q("SELECT id FROM users WHERE active = 1 AND pass_hash <> '!' AND (role = 'mayor' OR (role = 'deputy' AND deputy_mayor = 1))").all().map((r) => r.id);
  function recipientsFor(departmentId) {
    const leads = leaderIds();
    if (departmentId !== null) {
      const members = q(`SELECT u.id FROM user_departments ud JOIN users u ON u.id = ud.user_id
        WHERE ud.department_id = ? AND u.active = 1 AND u.pass_hash <> '!' AND u.role IN ('employee','admin')`).all(departmentId).map((r) => r.id);
      const ids = departmentId === leadershipId() ? [...members, ...leads] : members;
      if (ids.length) return [...new Set(ids)];
    }
    const employees = q("SELECT id FROM users WHERE active = 1 AND pass_hash <> '!' AND role = 'employee'").all().map((r) => r.id);
    return [...new Set([...employees, ...leads])];
  }
  const notifyStaff = (ids, actorId, title, body) => {
    for (const id of ids) if (id !== actorId) notify(id, null, title, body, { url: '/admin#filings', topic: 'filing' }).catch(() => {});
  };
  // Citizen: notification in the account and an e-mail (only while the account exists).
  function notifyCitizen(f, title, body) {
    if (!f.citizen_id) return;
    const user = q('SELECT email, name FROM users WHERE id = ? AND active = 1').get(f.citizen_id);
    if (!user) return;
    notify(f.citizen_id, null, title, body, { url: `/podanie#${f.code}`, topic: 'filing' }).catch(() => {});
    const town = getSettings().municipality;
    mailer.enqueue(user.email, `${title} – ${town}`, [`Dobrý deň, ${user.name},`, '', body, '', `Podanie si pozriete v konte: ${siteOrigin()}/podanie#${f.code}`, '', town].join('\n'));
  }

  // Deadline reminders: once per deadline value (a changed deadline is reminded again). Runs at startup, hourly and
  // after a deadline change. Not while the office waits for the citizen.
  function checkDeadlines(onlyId = null) {
    const today = nowLocal().date; const soon = addDays(today, REMINDER_DAYS);
    const open = q(`SELECT * FROM filings WHERE status NOT IN ('vybavene','odlozene','caka_na_obcana')${onlyId ? ' AND id = ?' : ''}`).all(...(onlyId ? [onlyId] : []));
    for (const f of open) {
      const who = f.assignee_id ? [f.assignee_id] : recipientsFor(f.department_id);
      if (f.due_date < today) {
        if (f.overdue_sent_for === f.due_date) continue;
        q('UPDATE filings SET overdue_sent_for = ? WHERE id = ?').run(f.due_date, f.id);
        notifyStaff([...new Set([...who, ...leaderIds()])], null, `Podanie ${f.code} je po lehote`, `${f.subject} – lehota bola ${skDate(f.due_date)}.`);
      } else if (f.due_date <= soon && f.reminder_sent_for !== f.due_date) {
        q('UPDATE filings SET reminder_sent_for = ? WHERE id = ?').run(f.due_date, f.id);
        notifyStaff(who, null, `Blíži sa lehota podania ${f.code}`, `${f.subject} – lehota ${skDate(f.due_date)}.`);
      }
    }
  }
  const runDeadlineCheck = () => { try { checkDeadlines(); } catch (e) { console.error('Kontrola lehôt podaní zlyhala:', e.message); } };

  const nextCode = () => {
    const year = nowLocal().date.slice(0, 4);
    const last = q("SELECT code FROM filings WHERE code LIKE ? ORDER BY id DESC LIMIT 1").get(`POD-${year}-%`);
    const n = last ? Number(last.code.split('-')[2]) + 1 : 1;
    return `POD-${year}-${String(n).padStart(4, '0')}`;
  };

  const departmentName = (id) => (id === null ? null : q('SELECT name FROM departments WHERE id = ?').get(id)?.name ?? null);
  const userName = (id) => (id ? q('SELECT name FROM users WHERE id = ?').get(id)?.name ?? null : null);
  const summary = (f, labels = STATUS) => ({
    id: f.id, code: f.code, subject: f.subject, status: f.status, status_label: labels[f.status],
    department_id: f.department_id, department: departmentName(f.department_id) || 'Spoločný zoznam (pridelí úrad)',
    assignee_id: f.assignee_id, assignee: userName(f.assignee_id), due_date: f.due_date, created_at: f.created_at, updated_at: f.updated_at,
  });
  const events = (id, citizenView) => q(`SELECT id, actor_name, kind, text, detail, visible_to_citizen, created_at FROM filing_events
    WHERE filing_id = ?${citizenView ? ' AND visible_to_citizen = 1' : ''} ORDER BY id`).all(id).map((ev) => ({ ...ev, files: filesOfEvent(ev.id) }));

  // ------------------------------------------------------------------ citizen
  route('GET', '/api/filings/form', (ctx) => {
    need(ctx);
    const departments = q('SELECT id, name FROM departments WHERE visible = 1 ORDER BY sort, name').all();
    json(ctx.res, 200, { departments, dueDays: DUE_DAYS });
  });

  route('POST', '/api/filings', async (ctx) => {
    const u = need(ctx);
    const verified = q('SELECT email_verified_at FROM users WHERE id = ?').get(u.id)?.email_verified_at;
    if (!verified) throw new HttpError(403, 'Podanie môže poslať iba konto s overeným e-mailom.');
    const b = await readJson(ctx.req);
    const subject = sec.cleanText(b.subject, 150); const body = sec.cleanText(b.body, 10000);
    if (!subject) throw new HttpError(400, 'Zadajte predmet podania.');
    if (body.length < 10) throw new HttpError(400, 'Popíšte, o čo žiadate (aspoň 10 znakov).');
    let departmentId = null;
    if (b.department_id !== null && b.department_id !== undefined && b.department_id !== '') {
      const d = visibleDepartment(b.department_id);
      if (!d) throw new HttpError(400, 'Neplatné oddelenie.');
      departmentId = d.id;
    }
    const files = pendingFiles(u, b.file_ids);
    if (!createLimiter.hit(`u${u.id}`).allowed) throw new HttpError(429, 'Za hodinu môžete poslať najviac 10 podaní. Skúste to neskôr.');
    const now = nowLocal();
    const f = inTransaction(() => {
      const code = nextCode();
      const id = Number(q(`INSERT INTO filings (code, citizen_id, citizen_name, citizen_email, department_id, subject, body, due_date)
        VALUES (?,?,?,?,?,?,?,?)`).run(code, u.id, u.name, u.email, departmentId, subject, body, addDays(now.date, DUE_DAYS)).lastInsertRowid);
      const eventId = addEvent(id, u, 'created', { text: departmentName(departmentId) ? `Podané na oddelenie ${departmentName(departmentId)}.` : 'Podané bez výberu oddelenia – pridelí úrad.', toCitizen: true });
      attachFiles(files, id, eventId);
      q('UPDATE filings SET content_sha256 = ? WHERE id = ?').run(contentHash(getFiling(id), files), id);
      return getFiling(id);
    });
    audit(u.id, 'filing.create', `${f.code}${departmentId ? ` → ${departmentName(departmentId)}` : ' (spoločný zoznam)'}`);
    notifyCitizen(f, `Potvrdenie o prijatí podania ${f.code}`,
      `obecný úrad prijal vaše podanie ${f.code} „${f.subject}“ dňa ${now.date.split('-').reverse().map(Number).join('. ')} o ${hhmm(now.min)}${files.length ? ` s ${files.length} prílohou/prílohami` : ''}. Potvrdenie o prijatí si môžete vytlačiť alebo uložiť ako PDF v časti Moje podania. O ďalšom postupe vás budeme informovať.`);
    notifyStaff(recipientsFor(departmentId), u.id, `Nové podanie ${f.code}`, `${f.subject} – ${departmentName(departmentId) || 'spoločný zoznam'}`);
    json(ctx.res, 201, { filing: summary(f) });
  });

  route('GET', '/api/filings/mine', (ctx) => {
    const u = need(ctx);
    json(ctx.res, 200, { filings: q('SELECT * FROM filings WHERE citizen_id = ? ORDER BY id DESC').all(u.id).map((f) => summary(f)) });
  });

  const ownFiling = (u, code) => {
    const f = q('SELECT * FROM filings WHERE code = ? AND citizen_id = ?').get(String(code), u.id);
    if (!f) throw new HttpError(404, 'Podanie neexistuje.');
    return f;
  };

  route('GET', '/api/filings/mine/:code', (ctx) => {
    const f = ownFiling(need(ctx), ctx.params.code);
    json(ctx.res, 200, { filing: { ...summary(f), body: f.body }, events: events(f.id, true) });
  });

  // Citizen adds information (e.g. after the office asked for it); a waiting submission goes back to the office.
  route('POST', '/api/filings/mine/:code/reply', async (ctx) => {
    const u = need(ctx);
    const f = ownFiling(u, ctx.params.code);
    if (CLOSED.includes(f.status)) throw new HttpError(400, 'Podanie je uzavreté. Ak potrebujete niečo ďalšie, pošlite nové podanie.');
    const b = await readJson(ctx.req);
    const text = sec.cleanText(b.text, 5000); const files = pendingFiles(u, b.file_ids);
    if (!text && !files.length) throw new HttpError(400, 'Napíšte text doplnenia alebo priložte súbor.');
    inTransaction(() => {
      attachFiles(files, f.id, addEvent(f.id, u, 'citizen_reply', { text: text || 'Doplnené prílohy.', toCitizen: true }));
      touch(f.id, 'status = ?', [f.status === 'caka_na_obcana' ? 'vybavuje_sa' : f.status]);
    });
    audit(u.id, 'filing.citizen_reply', f.code);
    notifyStaff(f.assignee_id ? [f.assignee_id] : recipientsFor(f.department_id), u.id, `Doplnenie podania ${f.code}`, f.subject);
    json(ctx.res, 200, { ok: true });
  });

  // ------------------------------------------------------------------ staff
  route('GET', '/api/staff/filings/meta', (ctx) => {
    staffUser(ctx);
    const departments = q('SELECT id, name FROM departments WHERE visible = 1 ORDER BY sort, name').all();
    const staff = q(`SELECT u.id, u.name, u.role, u.deputy_mayor, (SELECT GROUP_CONCAT(department_id) FROM user_departments WHERE user_id = u.id) deps
      FROM users u WHERE u.active = 1 AND u.pass_hash <> '!' AND (u.role IN ('employee','mayor') OR (u.role = 'deputy' AND u.deputy_mayor = 1)) ORDER BY u.name`).all()
      .map((s) => ({ id: s.id, name: s.name, departments: [...(s.deps ? s.deps.split(',').map(Number) : []), ...(s.role !== 'employee' ? [leadershipId()] : [])] }));
    json(ctx.res, 200, { departments, staff, statuses: STAFF_STATUS, closed: CLOSED, reasonRequired: REASON_REQUIRED });
  });

  route('GET', '/api/staff/filings', (ctx) => {
    const u = staffUser(ctx);
    const box = ctx.url.searchParams.get('box') || 'all';
    const closed = ctx.url.searchParams.get('closed') === '1';
    const rows = q(`SELECT * FROM filings WHERE status ${closed ? 'IN' : 'NOT IN'} ('vybavene','odlozene') ORDER BY id DESC LIMIT 500`).all()
      .filter((f) => canSee(u, f))
      .filter((f) => box === 'all' || (box === 'pool' && f.department_id === null && !f.assignee_id) || (box === 'mine' && f.assignee_id === u.id)
        || (box === 'departments' && f.department_id !== null && myDepartments(u).includes(f.department_id)));
    const today = nowLocal().date;
    json(ctx.res, 200, { filings: rows.map((f) => ({ ...summary(f, STAFF_STATUS), citizen_name: f.citizen_name, overdue: !CLOSED.includes(f.status) && f.due_date < today,
      due_soon: !CLOSED.includes(f.status) && f.due_date >= today && f.due_date <= addDays(today, REMINDER_DAYS), can_handle: canHandle(u, f) })) });
  });

  // Overview for the leadership and the admin: per department, workload per person, overdue list.
  route('GET', '/api/staff/filings/overview', (ctx) => {
    const u = staffUser(ctx);
    if (u.role !== 'admin' && !isLead(u)) throw new HttpError(403, 'Prehľad podateľne vidí starosta, zástupca starostu a administrátor.');
    const today = nowLocal().date; const soon = addDays(today, REMINDER_DAYS); const since = addDays(today, -30);
    const OPEN = "status NOT IN ('vybavene','odlozene')";
    const departments = q(`SELECT department_id, SUM(${OPEN}) open, SUM(status = 'prijate') unassigned,
        SUM(${OPEN} AND due_date < ?) overdue, SUM(${OPEN} AND due_date >= ? AND due_date <= ?) due_soon,
        SUM(status = 'caka_na_obcana') waiting, SUM(closed_at >= ?) closed_30,
        ROUND(AVG(CASE WHEN closed_at >= ? THEN julianday(closed_at) - julianday(created_at) END), 1) avg_days
      FROM filings GROUP BY department_id`).all(today, today, soon, since, since)
      .map((r) => ({ ...r, department: departmentName(r.department_id) || 'Spoločný zoznam (pridelí úrad)' }))
      .sort((a, b) => b.open - a.open || a.department.localeCompare(b.department, 'sk'));
    const total = ['open', 'unassigned', 'overdue', 'due_soon', 'waiting', 'closed_30'].reduce((t, k) => ({ ...t, [k]: departments.reduce((n, r) => n + (r[k] || 0), 0) }), {});
    const people = q(`SELECT assignee_id, COUNT(*) open, SUM(due_date < ?) overdue FROM filings WHERE ${OPEN} AND assignee_id IS NOT NULL GROUP BY assignee_id`).all(today)
      .map((r) => ({ ...r, name: userName(r.assignee_id) || '—' })).sort((a, b) => b.open - a.open);
    const overdue = q(`SELECT * FROM filings WHERE ${OPEN} AND due_date < ? ORDER BY due_date, id LIMIT 100`).all(today)
      .map((f) => ({ ...summary(f, STAFF_STATUS), citizen_name: f.citizen_name }));
    json(ctx.res, 200, { today, reminderDays: REMINDER_DAYS, total, departments, people, overdue });
  });

  // Register export (CSV for Excel: UTF-8 with BOM, semicolons) of submissions received in a date range that the user can see.
  const localStamp = (utc) => fmtLocal.format(new Date(String(utc).replace(' ', 'T') + 'Z')); // 'YYYY-MM-DD HH:MM'
  const csvCell = (v) => {
    let t = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; // Excel would treat it as a formula
    return /[;"\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  route('GET', '/api/staff/filings/export', (ctx) => {
    const u = staffUser(ctx);
    const today = nowLocal().date; const sp = ctx.url.searchParams;
    const from = sp.get('from') || `${today.slice(0, 4)}-01-01`; const to = sp.get('to') || today;
    if (!validDate(from) || !validDate(to)) throw new HttpError(400, 'Zadajte platné dátumy od – do.');
    if (from > to) throw new HttpError(400, 'Dátum „od“ musí byť pred dátumom „do“.');
    const rows = q('SELECT * FROM filings WHERE created_at >= ? AND created_at < ? ORDER BY id').all(addDays(from, -1), addDays(to, 2))
      .map((f) => ({ f, received: localStamp(f.created_at) }))
      .filter(({ f, received }) => received.slice(0, 10) >= from && received.slice(0, 10) <= to && canSee(u, f));
    const fileCount = q('SELECT COUNT(*) n FROM filing_files WHERE filing_id = ?');
    const header = ['Číslo podania', 'Prijaté', 'Podávateľ', 'E-mail', 'Oddelenie', 'Predmet', 'Stav', 'Vybavuje', 'Lehota', 'Uzavreté', 'Počet príloh', 'Odtlačok obsahu (SHA-256)'];
    const lines = rows.map(({ f, received }) => [f.code, received, f.citizen_name, f.citizen_email, departmentName(f.department_id) || 'Spoločný zoznam',
      f.subject, STAFF_STATUS[f.status], userName(f.assignee_id) || '', f.due_date, f.closed_at ? localStamp(f.closed_at) : '', fileCount.get(f.id).n, f.content_sha256 || '']);
    const csv = '\ufeff' + [header, ...lines].map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
    audit(u.id, 'filing.export', `${from} – ${to}: ${rows.length}`);
    const name = `podatelna-${from}-${to}.csv`;
    ctx.res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'private, no-store', 'Content-Disposition': `attachment; filename="${name}"` });
    ctx.res.end(csv);
  });

  const staffFiling = (u, id) => {
    const f = getFiling(id);
    if (!canSee(u, f)) throw new HttpError(404, 'Podanie neexistuje.'); // podania iných oddelení zamestnanec nevidí
    return f;
  };

  route('GET', '/api/staff/filings/:id', (ctx) => {
    const u = staffUser(ctx);
    const f = staffFiling(u, ctx.params.id);
    json(ctx.res, 200, {
      filing: { ...summary(f, STAFF_STATUS), body: f.body, citizen_name: f.citizen_name, citizen_email: f.citizen_email },
      events: events(f.id, false), can_handle: canHandle(u, f), can_assign: canAssign(u, f),
    });
  });

  route('POST', '/api/staff/filings/:id/take', (ctx) => {
    const u = staffUser(ctx);
    const f = staffFiling(u, ctx.params.id);
    if (!canHandle(u, f)) throw new HttpError(403, 'Toto podanie vybavuje oddelenie, ktorému patrí. Vidíte ho len na čítanie.');
    if (f.assignee_id === u.id) throw new HttpError(400, 'Podanie už máte prevzaté.');
    inTransaction(() => {
      touch(f.id, 'assignee_id = ?, status = ?', [u.id, f.status === 'prijate' ? 'pridelene' : f.status]);
      addEvent(f.id, u, 'taken', { text: `Podanie prevzal(a) ${u.name}.`, toCitizen: f.status === 'prijate' });
    });
    audit(u.id, 'filing.take', f.code);
    json(ctx.res, 200, { ok: true });
  });

  // Assign to a colleague and/or move to another department (a move needs a reason).
  route('POST', '/api/staff/filings/:id/assign', async (ctx) => {
    const u = staffUser(ctx);
    const f = staffFiling(u, ctx.params.id);
    if (!canAssign(u, f)) throw new HttpError(403, 'Toto podanie nemôžete prideliť.');
    const b = await readJson(ctx.req);
    const reason = sec.cleanText(b.reason, 1000);
    const moving = b.department_id !== undefined && Number(b.department_id || 0) !== (f.department_id ?? 0);
    let departmentId = f.department_id;
    if (moving) {
      if (!b.department_id) throw new HttpError(400, 'Vyberte oddelenie.');
      const d = visibleDepartment(b.department_id);
      if (!d) throw new HttpError(400, 'Neplatné oddelenie.');
      if (!reason) throw new HttpError(400, 'Pri posunutí na iné oddelenie uveďte dôvod.');
      departmentId = d.id;
    }
    let assigneeId = moving ? null : f.assignee_id;
    if (b.assignee_id) {
      const a = q(`SELECT u.id, u.name, u.role, u.deputy_mayor FROM users u WHERE u.id = ? AND u.active = 1 AND u.pass_hash <> '!'
        AND (u.role = 'employee' OR u.role = 'mayor' OR (u.role = 'deputy' AND u.deputy_mayor = 1))`).get(Number(b.assignee_id));
      if (!a) throw new HttpError(400, 'Vybraný človek nemôže vybavovať podania.');
      if (a.role !== 'employee' && departmentId !== leadershipId()) throw new HttpError(400, 'Starostovi a zástupcovi starostu sa dá prideliť iba podanie oddelenia Vedenie obce. Najprv ho posuňte na Vedenie obce.');
      const aDepts = q('SELECT department_id FROM user_departments WHERE user_id = ?').all(a.id).map((r) => r.department_id);
      if (a.role !== 'employee') aDepts.push(leadershipId());
      if (departmentId !== null && !aDepts.includes(departmentId)) throw new HttpError(400, `${a.name} nepracuje na oddelení ${departmentName(departmentId)}.`);
      assigneeId = a.id;
    }
    if (!moving && assigneeId === f.assignee_id) throw new HttpError(400, 'Nič sa nezmenilo.');
    const status = CLOSED.includes(f.status) ? f.status : assigneeId ? (f.status === 'prijate' ? 'pridelene' : f.status) : 'prijate';
    inTransaction(() => {
      touch(f.id, 'department_id = ?, assignee_id = ?, status = ?', [departmentId, assigneeId, status]);
      if (moving) addEvent(f.id, u, 'moved', { text: `Posunuté na oddelenie ${departmentName(departmentId)}.`, detail: reason, toCitizen: true });
      if (assigneeId && assigneeId !== f.assignee_id) addEvent(f.id, u, 'assigned', { text: `Pridelené: ${userName(assigneeId)}.`, detail: moving ? '' : reason });
    });
    audit(u.id, 'filing.assign', `${f.code}${moving ? ` → ${departmentName(departmentId)}` : ''}${assigneeId ? ` → ${userName(assigneeId)}` : ''}`);
    if (assigneeId && assigneeId !== f.assignee_id) notifyStaff([assigneeId], u.id, `Pridelené podanie ${f.code}`, f.subject);
    else if (moving) notifyStaff(recipientsFor(departmentId), u.id, `Posunuté podanie ${f.code}`, `${f.subject} – ${departmentName(departmentId)}`);
    json(ctx.res, 200, { ok: true });
  });

  route('POST', '/api/staff/filings/:id/status', async (ctx) => {
    const u = staffUser(ctx);
    const f = staffFiling(u, ctx.params.id);
    if (!canHandle(u, f)) throw new HttpError(403, 'Stav tohto podania mení zodpovedné oddelenie.');
    const b = await readJson(ctx.req);
    const status = String(b.status || ''); const reason = sec.cleanText(b.reason, 5000);
    if (!STATUS[status] || status === 'prijate') throw new HttpError(400, 'Neplatný stav.');
    if (status === f.status) throw new HttpError(400, 'Podanie už má tento stav.');
    if (REASON_REQUIRED.includes(status) && !reason) throw new HttpError(400, status === 'caka_na_obcana' ? 'Napíšte, čo má občan doplniť.' : 'Uveďte odôvodnenie – občan ho uvidí.');
    inTransaction(() => {
      touch(f.id, "status = ?, closed_at = CASE WHEN ? THEN datetime('now') ELSE NULL END", [status, CLOSED.includes(status) ? 1 : 0]);
      addEvent(f.id, u, 'status', { text: `Stav: ${STATUS[status]}.`, detail: reason, toCitizen: true });
    });
    audit(u.id, 'filing.status', `${f.code} → ${status}`);
    if (!CLOSED.includes(status)) checkDeadlines(f.id);
    notifyCitizen(f, `Podanie ${f.code}: ${STATUS[status]}`, `stav vášho podania „${f.subject}“ sa zmenil na: ${STATUS[status]}.${reason ? `\n\n${reason}` : ''}`);
    json(ctx.res, 200, { ok: true });
  });

  // Change of the deadline by whoever handles the submission; the reason goes to the internal history.
  route('POST', '/api/staff/filings/:id/deadline', async (ctx) => {
    const u = staffUser(ctx);
    const f = staffFiling(u, ctx.params.id);
    if (!canHandle(u, f)) throw new HttpError(403, 'Lehotu mení zodpovedné oddelenie.');
    if (CLOSED.includes(f.status)) throw new HttpError(400, 'Podanie je uzavreté.');
    const b = await readJson(ctx.req);
    const due = String(b.due_date || ''); const reason = sec.cleanText(b.reason, 1000);
    const today = nowLocal().date;
    if (!validDate(due)) throw new HttpError(400, 'Zadajte platný dátum lehoty.');
    if (due < today) throw new HttpError(400, 'Lehota nemôže byť v minulosti.');
    if (due > addDays(today, MAX_DEADLINE_DAYS)) throw new HttpError(400, 'Lehota môže byť najviac rok dopredu.');
    if (due === f.due_date) throw new HttpError(400, 'Lehota sa nezmenila.');
    if (!reason) throw new HttpError(400, 'Uveďte dôvod zmeny lehoty.');
    inTransaction(() => {
      touch(f.id, 'due_date = ?', [due]);
      addEvent(f.id, u, 'note', { text: `Lehota zmenená z ${skDate(f.due_date)} na ${skDate(due)}.`, detail: reason });
    });
    audit(u.id, 'filing.deadline', `${f.code}: ${f.due_date} → ${due}`);
    checkDeadlines(f.id);
    json(ctx.res, 200, { ok: true });
  });

  route('POST', '/api/staff/filings/:id/reply', async (ctx) => {
    const u = staffUser(ctx);
    const f = staffFiling(u, ctx.params.id);
    if (!canHandle(u, f)) throw new HttpError(403, 'Občanovi odpovedá zodpovedné oddelenie.');
    const b = await readJson(ctx.req);
    const text = sec.cleanText(b.text, 10000); const files = pendingFiles(u, b.file_ids);
    if (!text) throw new HttpError(400, 'Napíšte text odpovede.');
    inTransaction(() => {
      attachFiles(files, f.id, addEvent(f.id, u, 'reply', { text, toCitizen: true }));
      touch(f.id, 'status = ?', [f.status === 'prijate' || f.status === 'pridelene' ? 'vybavuje_sa' : f.status]);
    });
    audit(u.id, 'filing.reply', f.code);
    notifyCitizen(f, `Odpoveď na podanie ${f.code}`, `obecný úrad odpovedal na vaše podanie „${f.subject}“:\n\n${text}${files.length ? `\n\nPrílohy (${files.length}) nájdete pri podaní v konte.` : ''}`);
    json(ctx.res, 200, { ok: true });
  });

  route('POST', '/api/staff/filings/:id/note', async (ctx) => {
    const u = staffUser(ctx);
    const f = staffFiling(u, ctx.params.id);
    const text = sec.cleanText((await readJson(ctx.req)).text, 5000);
    if (!text) throw new HttpError(400, 'Napíšte text poznámky.');
    addEvent(f.id, u, 'note', { text });
    touch(f.id, 'status = status', []);
    audit(u.id, 'filing.note', f.code);
    json(ctx.res, 200, { ok: true });
  });
  // ------------------------------------------------------------------ attachments and receipt
  // Raw file body; ?filename= gives the name and type. Returns an id that is sent with the message.
  route('POST', '/api/filings/files', { longUpload: true }, async (ctx) => {
    const u = need(ctx);
    if (!uploadLimiter.hit(`u${u.id}`).allowed) throw new HttpError(429, 'Za hodinu môžete nahrať najviac 30 súborov.');
    if (q('SELECT COUNT(*) c FROM filing_files WHERE uploaded_by = ? AND filing_id IS NULL').get(u.id).c >= MAX_PENDING_FILES) {
      throw new HttpError(400, 'Máte priveľa neodoslaných príloh. Odošlite podanie alebo ich odoberte.');
    }
    const filename = sec.cleanText(ctx.url.searchParams.get('filename'), 150).replace(/[/\\]/g, '_');
    if (!filename) throw new HttpError(400, 'Chýba názov súboru.');
    const raw = await readBody(ctx.req, FILE_MAX_BYTES);
    const { ext, mime } = checkUpload(filename, raw);
    const buf = imgclean.clean(raw, ext); // GPS poloha a údaje o telefóne z fotiek preč
    const id = crypto.randomUUID(); const stored = `${id}.${ext === 'jpeg' ? 'jpg' : ext}`;
    fs.writeFileSync(filePath(stored), buf, { mode: 0o640, flag: 'wx' });
    q('INSERT INTO filing_files (id, filename, stored_name, mime, size, sha256, uploaded_by) VALUES (?,?,?,?,?,?,?)').run(id, filename, stored, mime, buf.length, sec.sha256(buf), u.id);
    json(ctx.res, 201, { file: { id, filename, size: buf.length } });
  });

  route('DELETE', '/api/filings/files/:id', (ctx) => {
    const u = need(ctx);
    const file = q('SELECT * FROM filing_files WHERE id = ? AND uploaded_by = ? AND filing_id IS NULL').get(String(ctx.params.id), u.id);
    if (!file) throw new HttpError(404, 'Príloha sa nenašla alebo už je odoslaná.');
    q('DELETE FROM filing_files WHERE id = ?').run(file.id);
    fs.rmSync(filePath(file.stored_name), { force: true });
    json(ctx.res, 200, { ok: true });
  });

  // Download: the filer, staff who can see the submission, or the uploader of an unsent file. Always as a download.
  route('GET', '/api/filings/files/:id', (ctx) => {
    const u = need(ctx);
    const file = q('SELECT * FROM filing_files WHERE id = ?').get(String(ctx.params.id));
    const f = file?.filing_id ? getFiling(file.filing_id) : null;
    const allowed = file && (f ? f.citizen_id === u.id || (isStaff(u) && canSee(u, f)) : file.uploaded_by === u.id);
    if (!allowed) throw new HttpError(404, 'Príloha neexistuje.');
    const buf = fs.readFileSync(filePath(file.stored_name));
    if (sec.sha256(buf) !== file.sha256) {
      audit(null, 'integrity.violation', `filing file ${file.id}`);
      throw new HttpError(500, 'Kontrola integrity prílohy zlyhala. Obnovte ju zo zálohy.');
    }
    ctx.res.writeHead(200, {
      'Content-Type': file.mime, 'Content-Length': buf.length, 'Cache-Control': 'private, no-store',
      'Content-Disposition': `attachment; filename="${file.filename.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    });
    ctx.res.end(buf);
  });

  // Receipt data (printable page in the browser → "Save as PDF"): what was received, when, from whom, with which attachments.
  const receipt = (f) => {
    const created = q("SELECT id, text FROM filing_events WHERE filing_id = ? AND kind = 'created'").get(f.id);
    const s = getSettings();
    return {
      municipality: s.municipality, address: s.address, code: f.code, created_at: f.created_at, citizen_name: f.citizen_name, citizen_email: f.citizen_email,
      routed: created?.text || '', subject: f.subject, content_sha256: f.content_sha256,
      files: created ? q('SELECT filename, size, sha256 FROM filing_files WHERE event_id = ? ORDER BY created_at, filename').all(created.id) : [],
    };
  };
  route('GET', '/api/filings/mine/:code/receipt', (ctx) => json(ctx.res, 200, { receipt: receipt(ownFiling(need(ctx), ctx.params.code)) }));
  route('GET', '/api/staff/filings/:id/receipt', (ctx) => json(ctx.res, 200, { receipt: receipt(staffFiling(staffUser(ctx), ctx.params.id)) }));

  runDeadlineCheck();
};

module.exports.STATUS = STATUS;
