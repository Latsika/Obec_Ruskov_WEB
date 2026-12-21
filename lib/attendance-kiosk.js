'use strict';
/**
 * Employee attendance, stage B: the kiosk at the office (an Android tablet with Chrome).
 * - The admin registers a kiosk: a one-time pairing code (15 minutes) is entered on /kiosk, the tablet gets its own
 *   secret key; the server keeps only its SHA-256 fingerprint. A blocked kiosk is refused. Presence is accepted only
 *   from a registered kiosk.
 * - The employee sets a PIN (4–6 digits, scrypt, 5 wrong tries → locked for 15 minutes) and shows "Môj kód na kiosk"
 *   in the portal on the phone: a QR code that changes every 30 seconds (HMAC of a per-employee key) and can be used
 *   once. A printed card with a fixed code is an exception the admin issues. The kiosk takes no photos.
 * - Events: arrival, departure, business trip out and back. The lunch is not punched; it is deducted from the
 *   scheduled lunch window. A business trip counts as working time.
 * - Punches cannot be changed (database trigger). A missing punch is a correction with a reason: entered by the mayor
 *   or the deputy mayor it is approved at once; entered by a person delegated for approvals it waits for the mayor or
 *   the deputy mayor. An employee can ask for one. Every decision goes to the attendance ledger and the employee is notified.
 * - Retention: punches and corrections are kept for att_retention_years (5–10, from the end of the calendar year);
 *   the database refuses to delete anything younger than 5 years.
 * - Working without network (stage B2) is not part of this stage.
 */
const crypto = require('node:crypto');
const { nowLocal, addDays, hhmm, toMin } = require('./time');
const qr = require('./qr');

const KINDS = { in: 'Príchod', out: 'Odchod', trip_out: 'Služobný odchod', trip_in: 'Návrat zo služobného odchodu' };
const NEXT = { outside: ['in'], present: ['out', 'trip_out'], trip: ['trip_in', 'out'] };
const AFTER = { in: 'present', out: 'outside', trip_out: 'trip', trip_in: 'present' };
const STATES = { outside: 'mimo úradu', present: 'v práci', trip: 'na služobnom odchode' };
const QR_STEP_SEC = 30;
const PIN_MAX_FAILS = 5;
const PIN_LOCK_MIN = 15;
const PAIR_MIN = 15;
const TICKET_MS = 2 * 60 * 1000;
const CORRECTION_DAYS = 31;
const RETENTION = { min: 5, max: 10 };
const PAIR_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const qrStep = (t = Date.now()) => Math.floor(t / 1000 / QR_STEP_SEC);
const qrMac = (secret, userId, step) => crypto.createHmac('sha256', Buffer.from(secret, 'hex')).update(`${userId}.${step}`).digest('base64url').slice(0, 16);
const sameText = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const pairCode = () => Array.from(crypto.randomBytes(8), (b) => PAIR_ALPHABET[b % PAIR_ALPHABET.length]).join('');
const isDate = (s) => DATE_RE.test(String(s)) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;
const dateSk = (d) => `${Number(d.slice(8, 10))}. ${Number(d.slice(5, 7))}. ${d.slice(0, 4)}`;

/** Replays one day's events in time order; returns the final state or the first event that does not fit. */
function replayDay(events) {
  let state = 'outside';
  for (const e of events) {
    if (!NEXT[state].includes(e.kind)) return { ok: false, state, at: e };
    state = AFTER[e.kind];
  }
  return { ok: true, state };
}

/** Worked minutes: arrival to departure (a business trip counts as work) minus the overlap with the scheduled lunch. */
function workedMinutes(events, plan, nowMin = null) {
  const spans = []; let since = null;
  for (const e of events) {
    if (e.kind === 'in' && since == null) since = e.minute;
    if (e.kind === 'out' && since != null) { spans.push([since, e.minute]); since = null; }
  }
  if (since != null && nowMin != null) spans.push([since, Math.max(since, nowMin)]);
  let total = 0;
  for (const [a, b] of spans) {
    total += b - a;
    if (plan && plan.lunch_start != null) total -= Math.max(0, Math.min(b, plan.lunch_end) - Math.max(a, plan.lunch_start));
  }
  return Math.max(0, total);
}

/** "37" → too easy; refuses one repeated digit and straight sequences. */
function weakPin(pin) {
  if (/^(\d)\1+$/.test(pin)) return true;
  const up = '0123456789'; const down = '9876543210';
  return up.includes(pin) || down.includes(pin);
}

module.exports = function register({ route, need, json, HttpError, readJson, db, audit, sec, ledger, notify, attendance, clientIp, getSettings }) {
  const q = (sql) => db.prepare(sql);
  const today = () => nowLocal().date;
  const bad = (msg) => new HttpError(400, msg);
  const inTransaction = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

  const isLeader = (u) => u.role === 'mayor' || (u.role === 'deputy' && u.deputyMayor);
  const approvesAsDelegate = (u) => u.role === 'employee' && !!q("SELECT 1 FROM att_delegates WHERE user_id = ? AND scope = 'approve'").get(u.id);
  const canCorrect = (u) => isLeader(u) || approvesAsDelegate(u);
  const canSeeAll = (u) => isLeader(u) || attendance.canReadAll(u);
  const staff = (ctx) => {
    const u = need(ctx, 'admin', 'mayor', 'deputy', 'employee');
    if (u.role === 'deputy' && !u.deputyMayor) throw new HttpError(403, 'Na túto akciu nemáte oprávnenie.');
    return u;
  };
  const reader = (ctx) => { const u = staff(ctx); if (!canSeeAll(u)) throw new HttpError(403, 'Dochádzku všetkých vidí starosta, zástupca starostu, poverená osoba a administrátor.'); return u; };

  const getEmployee = (id) => {
    const e = q("SELECT id, name, active FROM users WHERE id = ? AND role = 'employee' AND pass_hash <> '!'").get(Number(id));
    if (!e) throw new HttpError(404, 'Zamestnanec neexistuje.');
    return e;
  };
  const userName = (id) => q('SELECT name FROM users WHERE id = ?').get(id)?.name || '—';
  const keysOf = (userId) => {
    q('INSERT OR IGNORE INTO att_keys (user_id, qr_secret) VALUES (?,?)').run(userId, crypto.randomBytes(32).toString('hex'));
    return q('SELECT * FROM att_keys WHERE user_id = ?').get(userId);
  };
  const leaderIds = () => q("SELECT id FROM users WHERE active = 1 AND pass_hash <> '!' AND (role = 'mayor' OR (role = 'deputy' AND deputy_mayor = 1))").all().map((r) => r.id);
  const approverIds = () => [...new Set([...leaderIds(), ...q("SELECT d.user_id id FROM att_delegates d JOIN users u ON u.id = d.user_id WHERE d.scope = 'approve' AND u.active = 1").all().map((r) => r.id)])];
  const tell = (ids, title, body) => { for (const id of ids) notify(id, null, title, body, { url: '/admin#attendance' }).catch(() => {}); };

  // ---- days and months
  const eventsOf = (userId, date) => q('SELECT id, kind, minute, source, kiosk_id, correction_id FROM att_punches WHERE user_id = ? AND date = ? ORDER BY minute, id').all(userId, date);
  function dayView(userId, date) {
    const now = nowLocal();
    const events = eventsOf(userId, date);
    const r = replayDay(events);
    const plan = attendance.dayPlan(userId, date);
    return {
      date, state: r.ok ? r.state : null, state_label: r.ok ? STATES[r.state] : 'záznamy nesedia, treba opraviť',
      worked: workedMinutes(events, plan, date === now.date ? now.min : null),
      events: events.map((e) => ({ kind: e.kind, label: KINDS[e.kind], time: hhmm(e.minute), source: e.source })),
    };
  }
  function monthView(userId, month) {
    if (!/^\d{4}-\d{2}$/.test(month)) throw bad('Neplatný mesiac.');
    const dates = q("SELECT DISTINCT date FROM att_punches WHERE user_id = ? AND date LIKE ? ORDER BY date").all(userId, `${month}-%`).map((r) => r.date);
    const days = dates.map((d) => dayView(userId, d));
    return { month, days, worked: days.reduce((s, d) => s + d.worked, 0) };
  }
  const correctionView = (c) => ({
    id: c.id, user_id: c.user_id, name: userName(c.user_id), kind: c.kind, label: KINDS[c.kind], date: c.date, time: hhmm(c.minute),
    reason: c.reason, status: c.status, requested_by: c.requested_by ? userName(c.requested_by) : null,
    entered_by: c.entered_by ? userName(c.entered_by) : null, decided_by: c.decided_by ? userName(c.decided_by) : null,
    decided_at: c.decided_at, decision_note: c.decision_note, created_at: c.created_at,
  });

  // ---- kiosk authentication
  const kioskLimiter = sec.createLimiter({ windowMs: 60_000, max: 60 });
  const pairLimiter = sec.createLimiter({ windowMs: 15 * 60_000, max: 10 });
  const tickets = new Map(); // short-lived: QR scanned → PIN and event on the same kiosk
  setInterval(() => { const now = Date.now(); for (const [t, v] of tickets) if (v.exp < now) tickets.delete(t); }, 60_000).unref();

  function kioskOf(ctx) {
    const token = String(ctx.req.headers['x-kiosk-token'] || '');
    const k = token.length >= 32 ? q('SELECT * FROM att_kiosks WHERE token_hash = ?').get(sha(token)) : null;
    if (!k || k.blocked_at) throw new HttpError(401, 'Kiosk nie je registrovaný alebo je zablokovaný. Požiadajte administrátora o nový kód.');
    if (!kioskLimiter.hit(`k${k.id}`).allowed) throw new HttpError(429, 'Príliš veľa pokusov. Počkajte chvíľu.');
    q("UPDATE att_kiosks SET last_seen_at = datetime('now') WHERE id = ?").run(k.id);
    return k;
  }

  route('POST', '/api/kiosk/pair', { csrf: false }, async (ctx) => {
    if (!pairLimiter.hit(clientIp(ctx.req)).allowed) throw new HttpError(429, 'Príliš veľa pokusov. Skúste to o 15 minút.');
    const code = String((await readJson(ctx.req)).code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const k = code.length === 8 ? q("SELECT * FROM att_kiosks WHERE pair_hash = ? AND pair_expires_at > datetime('now') AND blocked_at IS NULL").get(sha(code)) : null;
    if (!k) throw bad('Kód nie je platný alebo už vypršal. Požiadajte administrátora o nový.');
    const token = crypto.randomBytes(32).toString('base64url');
    q("UPDATE att_kiosks SET token_hash = ?, pair_hash = NULL, pair_expires_at = NULL, paired_at = datetime('now'), last_seen_at = datetime('now') WHERE id = ?").run(sha(token), k.id);
    ledger.append({ action: 'kiosk.pair', entity: 'kiosk', entityId: k.id, summary: `Kiosk ${k.name} bol zaregistrovaný na zariadení` });
    audit(null, 'attendance.kiosk_pair', `${k.id} ${k.name}`, sec.anonymizeIp(clientIp(ctx.req)));
    json(ctx.res, 200, { token, name: k.name });
  });

  route('GET', '/api/kiosk/status', (ctx) => {
    const k = kioskOf(ctx);
    const now = nowLocal();
    json(ctx.res, 200, { name: k.name, date: now.date, time: hhmm(now.min) });
  });

  /** Reads a scanned code: a rotating QR (RA1.user.step.mac) or a printed card (RC1.user.token). */
  function readCode(raw) {
    const s = String(raw || '').trim();
    let m = /^RA1\.(\d{1,9})\.(\d{1,12})\.([A-Za-z0-9_-]{16})$/.exec(s);
    if (m) {
      const userId = Number(m[1]); const step = Number(m[2]);
      if (Math.abs(step - qrStep()) > 1) throw bad('Kód už neplatí. Ukážte nový kód z mobilu.');
      const e = q("SELECT id, name FROM users WHERE id = ? AND role = 'employee' AND active = 1").get(userId);
      const keys = e && q('SELECT * FROM att_keys WHERE user_id = ?').get(userId);
      if (!keys || !sameText(qrMac(keys.qr_secret, userId, step), m[3])) throw bad('Neplatný kód.');
      if (q('INSERT OR IGNORE INTO att_qr_used (user_id, step) VALUES (?,?)').run(userId, step).changes === 0) throw bad('Tento kód už bol použitý. Počkajte na nový kód v mobile.');
      return { user: e, keys, method: 'qr' };
    }
    m = /^RC1\.(\d{1,9})\.([A-Za-z0-9_-]{32,64})$/.exec(s);
    if (m) {
      const userId = Number(m[1]);
      const e = q("SELECT id, name FROM users WHERE id = ? AND role = 'employee' AND active = 1").get(userId);
      const keys = e && q('SELECT * FROM att_keys WHERE user_id = ?').get(userId);
      if (!keys?.card_hash || !sameText(keys.card_hash, sha(m[2]))) throw bad('Karta nie je platná.');
      return { user: e, keys, method: 'card' };
    }
    throw bad('Neplatný kód.');
  }
  const lockedUntil = (keys) => (keys.pin_locked_until && keys.pin_locked_until > new Date().toISOString() ? keys.pin_locked_until : null);

  route('POST', '/api/kiosk/identify', { csrf: false }, async (ctx) => {
    const k = kioskOf(ctx);
    const { user, keys, method } = readCode((await readJson(ctx.req)).code);
    if (!keys.pin_hash) throw bad(`${user.name}: najprv si nastavte PIN v portáli (Administrácia → Dochádzka).`);
    if (lockedUntil(keys)) throw bad('PIN je dočasne zablokovaný pre opakované chybné zadanie. Skúste to neskôr.');
    const day = dayView(user.id, today());
    if (!day.state) throw bad('Dnešné záznamy nesedia. Obráťte sa na starostu alebo poverenú osobu.');
    const ticket = crypto.randomBytes(24).toString('base64url');
    tickets.set(ticket, { userId: user.id, kioskId: k.id, method, exp: Date.now() + TICKET_MS });
    json(ctx.res, 200, { ticket, name: user.name, state: day.state_label, worked: day.worked, actions: NEXT[day.state].map((kind) => ({ kind, label: KINDS[kind] })) });
  });

  route('POST', '/api/kiosk/punch', { csrf: false }, async (ctx) => {
    const k = kioskOf(ctx);
    const b = await readJson(ctx.req);
    const t = tickets.get(String(b.ticket || ''));
    if (!t || t.kioskId !== k.id || t.exp < Date.now()) throw bad('Čas na zadanie PIN vypršal. Ukážte kód znova.');
    const keys = q('SELECT * FROM att_keys WHERE user_id = ?').get(t.userId);
    if (lockedUntil(keys)) { tickets.delete(String(b.ticket)); throw bad('PIN je dočasne zablokovaný. Skúste to neskôr.'); }
    const pin = String(b.pin || '');
    if (!/^\d{4,6}$/.test(pin) || !(await sec.verifyPassword(pin, keys.pin_hash))) {
      const failed = keys.pin_failed + 1;
      if (failed >= PIN_MAX_FAILS) {
        q('UPDATE att_keys SET pin_failed = 0, pin_locked_until = ? WHERE user_id = ?').run(new Date(Date.now() + PIN_LOCK_MIN * 60_000).toISOString(), t.userId);
        tickets.delete(String(b.ticket));
        audit(t.userId, 'attendance.pin_locked', `kiosk ${k.name}`);
        tell([t.userId], 'PIN na kiosku je zablokovaný', `Na kiosku ${k.name} bol ${PIN_MAX_FAILS}-krát zadaný nesprávny PIN. Zadávanie je zablokované na ${PIN_LOCK_MIN} minút. Ak ste to neboli vy, oznámte to administrátorovi.`);
        throw bad(`Nesprávny PIN. PIN je zablokovaný na ${PIN_LOCK_MIN} minút.`);
      }
      q('UPDATE att_keys SET pin_failed = ? WHERE user_id = ?').run(failed, t.userId);
      throw bad(`Nesprávny PIN. Zostáva pokusov: ${PIN_MAX_FAILS - failed}.`);
    }
    q('UPDATE att_keys SET pin_failed = 0, pin_locked_until = NULL WHERE user_id = ?').run(t.userId);
    const now = nowLocal();
    const day = dayView(t.userId, now.date);
    if (!day.state || !NEXT[day.state].includes(b.kind)) throw bad('Túto udalosť teraz nemožno zaznamenať.');
    tickets.delete(String(b.ticket));
    q("INSERT INTO att_punches (user_id, kind, date, minute, source, method, kiosk_id) VALUES (?,?,?,?, 'kiosk', ?, ?)").run(t.userId, b.kind, now.date, now.min, t.method, k.id);
    audit(t.userId, 'attendance.punch', `${KINDS[b.kind]} ${hhmm(now.min)} · kiosk ${k.name}${t.method === 'card' ? ' · karta' : ''}`);
    const after = dayView(t.userId, now.date);
    json(ctx.res, 201, { name: userName(t.userId), label: KINDS[b.kind], time: hhmm(now.min), worked: after.worked, state: after.state_label });
  });

  // ---- employee: PIN, rotating code, own records, request for a missing record
  route('PUT', '/api/attendance/pin', async (ctx) => {
    const u = need(ctx, 'employee');
    const b = await readJson(ctx.req);
    const pin = String(b.pin || '');
    if (!/^\d{4,6}$/.test(pin)) throw bad('PIN musí mať 4 až 6 číslic.');
    if (pin !== String(b.pin2 || '')) throw bad('PIN a jeho zopakovanie sa nezhodujú.');
    if (weakPin(pin)) throw bad('PIN je príliš jednoduchý (rovnaké číslice alebo postupnosť). Zvoľte iný.');
    const row = q('SELECT pass_hash FROM users WHERE id = ?').get(u.id);
    if (!(await sec.verifyPassword(String(b.password || ''), row.pass_hash))) throw bad('Heslo nie je správne.');
    keysOf(u.id);
    q("UPDATE att_keys SET pin_hash = ?, pin_failed = 0, pin_locked_until = NULL, updated_at = datetime('now') WHERE user_id = ?").run(await sec.hashPassword(pin), u.id);
    audit(u.id, 'attendance.pin_set');
    json(ctx.res, 200, { ok: true });
  });

  route('GET', '/api/attendance/my-code', (ctx) => {
    const u = need(ctx, 'employee');
    const keys = keysOf(u.id);
    if (!keys.pin_hash) throw bad('Najprv si nastavte PIN.');
    const step = qrStep();
    const payload = `RA1.${u.id}.${step}.${qrMac(keys.qr_secret, u.id, step)}`;
    ctx.res.setHeader('Cache-Control', 'no-store');
    json(ctx.res, 200, { svg: qr.toSvg(payload, { scale: 8 }), payload, expires_in: QR_STEP_SEC - Math.floor(Date.now() / 1000) % QR_STEP_SEC });
  });

  route('GET', '/api/attendance/my-records', (ctx) => {
    const u = need(ctx, 'employee');
    const keys = keysOf(u.id);
    const month = ctx.url.searchParams.get('month') || today().slice(0, 7);
    json(ctx.res, 200, {
      ...monthView(u.id, month), today: dayView(u.id, today()), kinds: KINDS,
      pin_set: !!keys.pin_hash, pin_locked: !!lockedUntil(keys), card: !!keys.card_hash,
      requests: q('SELECT * FROM att_corrections WHERE user_id = ? ORDER BY created_at DESC LIMIT 30').all(u.id).map(correctionView),
    });
  });

  /** Validates a correction's date, time and kind; returns {date, minute, kind}. */
  function readWhen(b) {
    const date = String(b.date || ''); const minute = toMin(b.time); const now = nowLocal();
    if (!isDate(date)) throw bad('Zadajte dátum.');
    if (date > now.date || (date === now.date && minute != null && minute > now.min)) throw bad('Záznam nemôže byť v budúcnosti.');
    if (date < addDays(now.date, -CORRECTION_DAYS)) throw bad(`Doplniť sa dá záznam najviac ${CORRECTION_DAYS} dní dozadu.`);
    if (minute == null) throw bad('Zadajte čas v tvare HH:MM.');
    if (!KINDS[b.kind]) throw bad('Vyberte druh záznamu.');
    return { date, minute, kind: b.kind };
  }

  route('POST', '/api/attendance/requests', async (ctx) => {
    const u = need(ctx, 'employee');
    const b = await readJson(ctx.req);
    const w = readWhen(b);
    attendance.assertOpen(u.id, w.date);
    const reason = sec.cleanText(b.reason, 300);
    if (reason.length < 3) throw bad('Napíšte, prečo záznam chýba.');
    if (q("SELECT COUNT(*) c FROM att_corrections WHERE user_id = ? AND status = 'requested'").get(u.id).c >= 10) throw bad('Máte veľa nevybavených žiadostí. Počkajte na ich vybavenie.');
    const id = Number(q("INSERT INTO att_corrections (user_id, kind, date, minute, reason, status, requested_by) VALUES (?,?,?,?,?, 'requested', ?)").run(u.id, w.kind, w.date, w.minute, reason, u.id).lastInsertRowid);
    audit(u.id, 'attendance.request', `#${id} ${KINDS[w.kind]} ${w.date} ${hhmm(w.minute)}`);
    tell(approverIds().filter((x) => x !== u.id), 'Žiadosť o doplnenie dochádzky', `${u.name}: ${KINDS[w.kind]} ${dateSk(w.date)} ${hhmm(w.minute)}`);
    json(ctx.res, 201, { request: correctionView(q('SELECT * FROM att_corrections WHERE id = ?').get(id)) });
  });

  // ---- leadership, delegated persons and the admin: who is in, records, corrections
  route('GET', '/api/attendance/presence', (ctx) => {
    const u = reader(ctx);
    const date = today();
    const people = q("SELECT id, name FROM users WHERE role = 'employee' AND active = 1 AND pass_hash <> '!' ORDER BY name").all().map((e) => {
      const d = dayView(e.id, date);
      return { id: e.id, name: e.name, state: d.state, state_label: d.state_label, since: d.events.at(-1)?.time || null, worked: d.worked };
    });
    json(ctx.res, 200, { date, people, can_correct: canCorrect(u), can_approve: isLeader(u), kinds: KINDS });
  });

  route('GET', '/api/attendance/records/:userId', (ctx) => {
    reader(ctx);
    const e = getEmployee(ctx.params.userId);
    const month = ctx.url.searchParams.get('month') || today().slice(0, 7);
    json(ctx.res, 200, { employee: e, ...monthView(e.id, month) });
  });

  route('GET', '/api/attendance/corrections', (ctx) => {
    const u = reader(ctx);
    const open = q("SELECT * FROM att_corrections WHERE status IN ('requested','pending') ORDER BY created_at").all();
    const done = q("SELECT * FROM att_corrections WHERE status IN ('approved','rejected') AND decided_at >= datetime('now', '-30 days') ORDER BY decided_at DESC").all();
    json(ctx.res, 200, { open: open.map(correctionView), done: done.map(correctionView), can_correct: canCorrect(u), can_approve: isLeader(u) });
  });

  /** Writes the punch of an approved correction; refuses it when the day's records would no longer fit together. */
  function applyCorrection(c, approver) {
    attendance.assertOpen(c.user_id, c.date);
    q("INSERT INTO att_punches (user_id, kind, date, minute, source, correction_id) VALUES (?,?,?,?, 'correction', ?)").run(c.user_id, c.kind, c.date, c.minute, c.id);
    const r = replayDay(eventsOf(c.user_id, c.date));
    if (!r.ok) throw bad(`Záznam nesedí s ostatnými záznamami dňa ${dateSk(c.date)}: po stave „${STATES[r.state]}“ nemôže nasledovať ${KINDS[r.at.kind].toLowerCase()} o ${hhmm(r.at.minute)}.`);
    q("UPDATE att_corrections SET status = 'approved', decided_by = ?, decided_at = datetime('now') WHERE id = ?").run(approver.id, c.id);
    ledger.append({
      actor: approver, action: 'correction.approve', entity: 'correction', entityId: c.id, dataHash: sha(c.reason),
      summary: `Doplnený záznam: ${KINDS[c.kind]} ${dateSk(c.date)} ${hhmm(c.minute)} – ${userName(c.user_id)} (zapísal(a) ${userName(c.entered_by)}, schválil(a) ${approver.name})`,
    });
  }

  route('POST', '/api/attendance/corrections', async (ctx) => {
    const u = staff(ctx);
    if (!canCorrect(u)) throw new HttpError(403, 'Záznamy dopĺňa starosta, zástupca starostu alebo poverená osoba so schvaľovaním.');
    const b = await readJson(ctx.req);
    const w = readWhen(b);
    // One transaction: a correction the leadership enters that does not fit the day leaves nothing behind.
    const c = inTransaction(() => {
      let id;
      if (b.request_id) {
        const r = q("SELECT * FROM att_corrections WHERE id = ? AND status = 'requested'").get(Number(b.request_id));
        if (!r) throw new HttpError(404, 'Žiadosť neexistuje alebo už bola vybavená.');
        if (r.user_id === u.id) throw bad('Vlastnú žiadosť vybavuje iná osoba.');
        const reason = sec.cleanText(b.reason, 300) || r.reason;
        q("UPDATE att_corrections SET kind = ?, date = ?, minute = ?, reason = ?, entered_by = ?, entered_at = datetime('now'), status = 'pending' WHERE id = ?").run(w.kind, w.date, w.minute, reason, u.id, r.id);
        id = r.id;
      } else {
        const e = getEmployee(b.user_id);
        if (e.id === u.id) throw bad('Vlastný záznam si doplniť nemôžete. Pošlite žiadosť.');
        const reason = sec.cleanText(b.reason, 300);
        if (reason.length < 3) throw bad('Uveďte dôvod, prečo záznam zapisuje iná osoba.');
        id = Number(q("INSERT INTO att_corrections (user_id, kind, date, minute, reason, status, entered_by, entered_at) VALUES (?,?,?,?,?, 'pending', ?, datetime('now'))").run(e.id, w.kind, w.date, w.minute, reason, u.id).lastInsertRowid);
      }
      const row = q('SELECT * FROM att_corrections WHERE id = ?').get(id);
      if (isLeader(u)) applyCorrection(row, u);
      else ledger.append({ actor: u, action: 'correction.enter', entity: 'correction', entityId: row.id, dataHash: sha(row.reason), summary: `Zapísaný záznam na schválenie: ${KINDS[row.kind]} ${dateSk(row.date)} ${hhmm(row.minute)} – ${userName(row.user_id)}` });
      return row;
    });
    if (isLeader(u)) tell([c.user_id], 'Doplnený záznam dochádzky', `${KINDS[c.kind]} ${dateSk(c.date)} ${hhmm(c.minute)} – zapísal(a) ${u.name}.`);
    else tell(leaderIds(), 'Záznam dochádzky na schválenie', `${userName(c.user_id)}: ${KINDS[c.kind]} ${dateSk(c.date)} ${hhmm(c.minute)} (zapísal(a) ${u.name})`);
    audit(u.id, 'attendance.correction', `#${c.id} ${userName(c.user_id)} ${KINDS[c.kind]} ${c.date} ${hhmm(c.minute)}${isLeader(u) ? ' schválené' : ' na schválenie'}`);
    json(ctx.res, 201, { correction: correctionView(q('SELECT * FROM att_corrections WHERE id = ?').get(c.id)) });
  });

  route('POST', '/api/attendance/corrections/:id/decide', async (ctx) => {
    const u = staff(ctx);
    const b = await readJson(ctx.req);
    const c = q('SELECT * FROM att_corrections WHERE id = ?').get(Number(ctx.params.id));
    if (!c || !['requested', 'pending'].includes(c.status)) throw new HttpError(404, 'Záznam neexistuje alebo už bol vybavený.');
    if (c.status === 'pending' && !isLeader(u)) throw new HttpError(403, 'Zapísaný záznam schvaľuje starosta alebo zástupca starostu.');
    if (c.status === 'requested' && !canCorrect(u)) throw new HttpError(403, 'Na túto akciu nemáte oprávnenie.');
    if (c.user_id === u.id) throw new HttpError(403, 'Vlastný záznam vybavuje iná osoba.');
    if (b.approve) {
      if (c.status !== 'pending') throw bad('Žiadosť najprv zapíšte (môžete upraviť čas), potom sa schvaľuje.');
      inTransaction(() => applyCorrection(c, u));
      tell([c.user_id], 'Doplnený záznam dochádzky', `${KINDS[c.kind]} ${dateSk(c.date)} ${hhmm(c.minute)} – schválil(a) ${u.name}.`);
    } else {
      const note = sec.cleanText(b.note, 300);
      if (note.length < 3) throw bad('Uveďte dôvod zamietnutia.');
      inTransaction(() => {
        q("UPDATE att_corrections SET status = 'rejected', decided_by = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ?").run(u.id, note, c.id);
        ledger.append({ actor: u, action: 'correction.reject', entity: 'correction', entityId: c.id, dataHash: sha(note), summary: `Zamietnutý záznam: ${KINDS[c.kind]} ${dateSk(c.date)} ${hhmm(c.minute)} – ${userName(c.user_id)}` });
      });
      tell([c.user_id], 'Záznam dochádzky bol zamietnutý', `${KINDS[c.kind]} ${dateSk(c.date)} ${hhmm(c.minute)}: ${note}`);
    }
    audit(u.id, 'attendance.correction_decide', `#${c.id} ${b.approve ? 'schválené' : 'zamietnuté'}`);
    json(ctx.res, 200, { correction: correctionView(q('SELECT * FROM att_corrections WHERE id = ?').get(c.id)) });
  });

  // ---- admin: kiosks, PIN reset, printed cards, retention
  const kioskView = (k) => ({ id: k.id, name: k.name, paired: !!k.token_hash, waiting_for_code: !!k.pair_hash && !k.token_hash, last_seen_at: k.last_seen_at, created_at: k.created_at, blocked: !!k.blocked_at });
  const retentionYears = () => Math.min(Math.max(Number(getSettings().att_retention_years) || RETENTION.min, RETENTION.min), RETENTION.max);
  const issuePairCode = (kioskId) => {
    const code = pairCode();
    q(`UPDATE att_kiosks SET pair_hash = ?, pair_expires_at = datetime('now', '+${PAIR_MIN} minutes'), token_hash = NULL, blocked_at = NULL WHERE id = ?`).run(sha(code), kioskId);
    return `${code.slice(0, 4)}-${code.slice(4)}`;
  };

  route('GET', '/api/attendance/kiosks', (ctx) => {
    need(ctx, 'admin');
    const people = q(`SELECT u.id, u.name, k.pin_hash IS NOT NULL pin_set, k.card_hash IS NOT NULL card, k.pin_locked_until FROM users u LEFT JOIN att_keys k ON k.user_id = u.id
      WHERE u.role = 'employee' AND u.active = 1 AND u.pass_hash <> '!' ORDER BY u.name`).all().map((p) => ({ ...p, pin_set: !!p.pin_set, card: !!p.card, pin_locked: !!(p.pin_locked_until && p.pin_locked_until > new Date().toISOString()) }));
    json(ctx.res, 200, { kiosks: q('SELECT * FROM att_kiosks ORDER BY id').all().map(kioskView), people, retention_years: retentionYears(), retention: RETENTION });
  });

  route('POST', '/api/attendance/kiosks', async (ctx) => {
    const u = need(ctx, 'admin');
    const name = sec.cleanText((await readJson(ctx.req)).name, 60);
    if (!name) throw bad('Zadajte názov kiosku (napr. Vstup na úrad).');
    const id = Number(q('INSERT INTO att_kiosks (name, created_by) VALUES (?,?)').run(name, u.id).lastInsertRowid);
    const code = issuePairCode(id);
    ledger.append({ actor: u, action: 'kiosk.create', entity: 'kiosk', entityId: id, summary: `Nový kiosk: ${name}` });
    audit(u.id, 'attendance.kiosk_create', `${id} ${name}`);
    json(ctx.res, 201, { code, valid_minutes: PAIR_MIN });
  });

  route('POST', '/api/attendance/kiosks/:id/code', (ctx) => {
    const u = need(ctx, 'admin');
    const k = q('SELECT * FROM att_kiosks WHERE id = ?').get(Number(ctx.params.id));
    if (!k) throw new HttpError(404, 'Kiosk neexistuje.');
    const code = issuePairCode(k.id);
    ledger.append({ actor: u, action: 'kiosk.code', entity: 'kiosk', entityId: k.id, summary: `Nový registračný kód pre kiosk ${k.name} (staré zariadenie prestalo platiť)` });
    audit(u.id, 'attendance.kiosk_code', `${k.id} ${k.name}`);
    json(ctx.res, 200, { code, valid_minutes: PAIR_MIN });
  });

  route('POST', '/api/attendance/kiosks/:id/block', (ctx) => {
    const u = need(ctx, 'admin');
    const k = q('SELECT * FROM att_kiosks WHERE id = ?').get(Number(ctx.params.id));
    if (!k) throw new HttpError(404, 'Kiosk neexistuje.');
    q("UPDATE att_kiosks SET blocked_at = datetime('now'), token_hash = NULL, pair_hash = NULL, pair_expires_at = NULL WHERE id = ?").run(k.id);
    ledger.append({ actor: u, action: 'kiosk.block', entity: 'kiosk', entityId: k.id, summary: `Zablokovaný kiosk ${k.name}` });
    audit(u.id, 'attendance.kiosk_block', `${k.id} ${k.name}`);
    json(ctx.res, 200, { ok: true });
  });

  route('DELETE', '/api/attendance/pin/:userId', (ctx) => {
    const u = need(ctx, 'admin');
    const e = getEmployee(ctx.params.userId);
    keysOf(e.id);
    q("UPDATE att_keys SET pin_hash = NULL, pin_failed = 0, pin_locked_until = NULL, updated_at = datetime('now') WHERE user_id = ?").run(e.id);
    audit(u.id, 'attendance.pin_reset', e.name);
    tell([e.id], 'PIN na kiosk bol zrušený', 'Administrátor zrušil váš PIN na kiosk. Nastavte si nový v časti Dochádzka.');
    json(ctx.res, 200, { ok: true });
  });

  route('POST', '/api/attendance/cards/:userId', (ctx) => {
    const u = need(ctx, 'admin');
    const e = getEmployee(ctx.params.userId);
    keysOf(e.id);
    const token = crypto.randomBytes(24).toString('base64url');
    q("UPDATE att_keys SET card_hash = ?, card_issued_at = datetime('now') WHERE user_id = ?").run(sha(token), e.id);
    ledger.append({ actor: u, action: 'card.issue', entity: 'card', entityId: e.id, summary: `Vytlačená karta na kiosk (výnimka): ${e.name}` });
    audit(u.id, 'attendance.card_issue', e.name);
    const payload = `RC1.${e.id}.${token}`;
    json(ctx.res, 201, { name: e.name, payload, svg: qr.toSvg(payload, { scale: 8 }) });
  });

  route('DELETE', '/api/attendance/cards/:userId', (ctx) => {
    const u = need(ctx, 'admin');
    const e = getEmployee(ctx.params.userId);
    q('UPDATE att_keys SET card_hash = NULL, card_issued_at = NULL WHERE user_id = ?').run(e.id);
    ledger.append({ actor: u, action: 'card.revoke', entity: 'card', entityId: e.id, summary: `Zrušená karta na kiosk: ${e.name}` });
    audit(u.id, 'attendance.card_revoke', e.name);
    json(ctx.res, 200, { ok: true });
  });

  /** Removes records older than the retention period (whole calendar years) and used QR steps older than a day. */
  function cleanup() {
    const lastYear = Number(today().slice(0, 4)) - retentionYears() - 1;
    const last = `${lastYear}-12-31`;
    const removed = inTransaction(() => {
      const p = q('DELETE FROM att_punches WHERE date <= ?').run(last).changes;
      const c = q('DELETE FROM att_corrections WHERE date <= ? AND id NOT IN (SELECT correction_id FROM att_punches WHERE correction_id IS NOT NULL)').run(last).changes;
      return p + c;
    });
    q('DELETE FROM att_qr_used WHERE step < ?').run(qrStep() - 2880);
    if (removed) audit(null, 'attendance.retention', `zmazané záznamy do ${last}: ${removed}`);
    return removed;
  }
  cleanup();
  setInterval(cleanup, 6 * 60 * 60 * 1000).unref();

  route('PUT', '/api/attendance/retention', async (ctx) => {
    const u = need(ctx, 'admin');
    const years = Number((await readJson(ctx.req)).years);
    if (!Number.isInteger(years) || years < RETENTION.min || years > RETENTION.max) throw bad(`Doba uchovávania musí byť ${RETENTION.min} až ${RETENTION.max} rokov.`);
    q("INSERT INTO settings (key, value) VALUES ('att_retention_years', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(years));
    audit(u.id, 'attendance.retention_set', `${years} rokov`);
    json(ctx.res, 200, { retention_years: years, removed: cleanup() });
  });

  return {
    kioskOf, // the office tablet (/tablet) books appointments with the same kiosk key
    /** Data of one employee for the GDPR export (art. 15). */
    exportFor: (userId) => ({
      punches: q('SELECT kind, date, minute, source, created_at FROM att_punches WHERE user_id = ? ORDER BY date, minute').all(userId).map((p) => ({ ...p, time: hhmm(p.minute) })),
      corrections: q('SELECT kind, date, minute, reason, status, decision_note, created_at FROM att_corrections WHERE user_id = ? ORDER BY created_at').all(userId),
    }),
  };
};

module.exports.helpers = { replayDay, workedMinutes, weakPin, qrMac, qrStep };
