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
 * - Stage B2 (PO decisions of 2026-12-31):
 *   - Personal departures (the admin's list, lib/attendance-departures.js). Each is a departure with a reason; the absence plan gets an entry
 *     from the departure to the end of the scheduled day, a return the same day shortens it. When the employee does
 *     not come back and worked less than 4 hours before leaving, no lunch is deducted and the day has no meal.
 *   - A business departure without a return also closes the day (PO decision of 2027-01-02): the kiosk time ends at
 *     the departure and the rest of the scheduled day is a business trip in the absence plan.
 *   - Without network the tablet keeps the record with its time and sends it later (POST /api/kiosk/offline). The PIN
 *     is encrypted on the tablet with the server's public key (RSA-OAEP, the private key is in data/secrets and not in
 *     backups), the rotating QR code is checked against the time of the record, a record older than 72 hours is
 *     refused, every item is answered once (att_kiosk_offline). A refused record is announced to the employee, who
 *     asks for a correction.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { TZ, nowLocal, addDays, hhmm, toMin } = require('./time');
const qr = require('./qr');

const KINDS = { in: 'Príchod', out: 'Odchod', trip_out: 'Služobný odchod', trip_in: 'Návrat zo služobného odchodu' };
const BACK_LABEL = 'Návrat z osobného odchodu';
const NEXT = { outside: ['in'], present: ['out', 'trip_out'], trip: ['trip_in', 'out'], away: ['in'] };
const AFTER = { in: 'present', out: 'outside', trip_out: 'trip', trip_in: 'present' };
const STATES = { outside: 'mimo úradu', present: 'v práci', trip: 'na služobnom odchode', away: 'na osobnom odchode' };
const SHORT_DAY_MIN = 240; // less than 4 hours before a personal departure without return: no lunch, no meal
const OFFLINE_MAX_AGE_MS = 72 * 60 * 60 * 1000;
const OFFLINE_MAX_AHEAD_MS = 5 * 60 * 1000;
const OFFLINE_BATCH = 50;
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
const localFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
/** Local date and minute of a moment (epoch ms), as nowLocal() gives them for now. */
function localAt(ms) { const [d, t] = localFmt.format(new Date(ms)).split(' '); const [h, m] = t.split(':').map(Number); return { date: d, min: (h % 24) * 60 + m }; }

/** Replays one day's events in time order; returns the final state or the first event that does not fit. */
function replayDay(events) {
  let state = 'outside';
  for (const e of events) {
    if (!NEXT[state].includes(e.kind)) return { ok: false, state, at: e };
    state = e.kind === 'out' && e.reason ? 'away' : AFTER[e.kind];
  }
  return { ok: true, state };
}

function spansOf(events, nowMin) {
  const spans = []; let since = null;
  for (const e of events) {
    if (e.kind === 'in' && since == null) since = e.minute;
    if (e.kind === 'out' && since != null) { spans.push([since, e.minute]); since = null; }
  }
  if (since != null && nowMin != null) spans.push([since, Math.max(since, nowMin)]);
  // a business departure without a return ends the kiosk time of a finished day
  else if (since != null && events.at(-1).kind === 'trip_out') spans.push([since, events.at(-1).minute]);
  return spans;
}
/**
 * The day ends with a personal departure without return and less than 4 hours were worked before it: no lunch is
 * deducted and no meal is due (PO decision of 2026-12-31). After a return the usual rules apply (the total decides).
 */
function shortPersonalDay(events) {
  const last = events.at(-1);
  if (!last || last.kind !== 'out' || !last.reason) return false;
  return spansOf(events, null).reduce((s, [a, b]) => s + b - a, 0) < SHORT_DAY_MIN;
}

/** Worked minutes: arrival to departure (a business trip counts as work) minus the overlap with the scheduled lunch. */
function workedMinutes(events, plan, nowMin = null) {
  const noLunch = shortPersonalDay(events);
  let total = 0;
  for (const [a, b] of spansOf(events, nowMin)) {
    total += b - a;
    if (!noLunch && plan && plan.lunch_start != null) total -= Math.max(0, Math.min(b, plan.lunch_end) - Math.max(a, plan.lunch_start));
  }
  return Math.max(0, total);
}

/** "37" → too easy; refuses one repeated digit and straight sequences. */
function weakPin(pin) {
  if (/^(\d)\1+$/.test(pin)) return true;
  const up = '0123456789'; const down = '9876543210';
  return up.includes(pin) || down.includes(pin);
}

module.exports = function register({ route, need, json, HttpError, readJson, db, audit, sec, cfg, ledger, notify, attendance, departures, clientIp, getSettings }) {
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
  /** The name of an event: departures have the names the admin gave them. */
  const eventName = (kind, reason) => (reason ? departures.nameOf(reason) : kind === 'out' || kind === 'trip_out' ? departures.nameOf(kind) : KINDS[kind]);
  const labelOf = (e, state) => (e.kind === 'in' && state === 'away' ? BACK_LABEL : eventName(e.kind, e.reason));
  const misfit = (date, r) => bad(`Záznam nesedí s ostatnými záznamami dňa ${dateSk(date)}: po stave „${STATES[r.state]}“ nemôže nasledovať ${eventName(r.at.kind, r.at.reason).toLowerCase()} o ${hhmm(r.at.minute)}.`);
  /** The absence plan (stage C) registers its kiosk hooks after this module starts (server.js). */
  let absences = null;

  // ---- days and months
  const eventsOf = (userId, date) => q('SELECT id, kind, reason, minute, source, offline, kiosk_id, correction_id, absence_id FROM att_punches WHERE user_id = ? AND date = ? ORDER BY minute, id').all(userId, date);
  /** Labels in time order: a plain arrival after a personal departure is the return from it. */
  function labelled(events) {
    let state = 'outside';
    return events.map((e) => {
      const label = labelOf(e, state);
      state = e.kind === 'out' && e.reason ? 'away' : (AFTER[e.kind] || state);
      return { kind: e.kind, reason: e.reason || null, label, time: hhmm(e.minute), source: e.source, offline: !!e.offline };
    });
  }
  function dayView(userId, date) {
    const now = nowLocal();
    const events = eventsOf(userId, date);
    const r = replayDay(events);
    const plan = attendance.dayPlan(userId, date);
    return {
      date, state: r.ok ? r.state : null, state_label: r.ok ? STATES[r.state] : 'záznamy nesedia, treba opraviť',
      worked: workedMinutes(events, plan, date === now.date ? now.min : null),
      events: labelled(events),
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

  // ---- the key that encrypts PINs on the tablet while it works without network (private part only on the server)
  let pinKeys = null;
  function pinKey() {
    if (pinKeys) return pinKeys;
    const file = path.join(cfg.secretsDir, 'kiosk-pin.pem');
    if (!fs.existsSync(file)) {
      const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
      fs.mkdirSync(cfg.secretsDir, { recursive: true, mode: 0o700 });
      try { fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    const priv = crypto.createPrivateKey(fs.readFileSync(file, 'utf8'));
    pinKeys = { priv, spki: crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' }).toString('base64') };
    return pinKeys;
  }
  /** The PIN the tablet encrypted for one record: JSON {ref, pin}; bound to the record, so it cannot be moved to another. */
  function openPin(b64, ref) {
    try {
      const plain = crypto.privateDecrypt({ key: pinKey().priv, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(String(b64 || ''), 'base64'));
      const v = JSON.parse(plain.toString('utf8'));
      return v && v.ref === ref ? String(v.pin || '') : '';
    } catch { return ''; }
  }

  route('GET', '/api/kiosk/status', (ctx) => {
    const k = kioskOf(ctx);
    const now = nowLocal();
    ctx.res.setHeader('Cache-Control', 'no-store');
    json(ctx.res, 200, { name: k.name, date: now.date, time: hhmm(now.min), server_time: Date.now(), pin_key: pinKey().spki, offline_hours: OFFLINE_MAX_AGE_MS / 3_600_000, offline_actions: offlineActions() });
  });

  /** Reads a scanned code: a rotating QR (RA1.user.step.mac) or a printed card (RC1.user.token); a QR fits the moment `at`. */
  function readCode(raw, at = Date.now()) {
    const s = String(raw || '').trim();
    let m = /^RA1\.(\d{1,9})\.(\d{1,12})\.([A-Za-z0-9_-]{16})$/.exec(s);
    if (m) {
      const userId = Number(m[1]); const step = Number(m[2]);
      if (Math.abs(step - qrStep(at)) > 1) throw bad('Kód už neplatí. Ukážte nový kód z mobilu.');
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
  const personalActions = () => departures.personal().map((d) => ({ kind: 'out', reason: d.key, label: d.name }));
  /** What the kiosk offers now: everyone at work sees every departure in use, also on a day off (PO decision of 2027-01-02). */
  function actionsFor(state) {
    const list = NEXT[state].map((kind) => ({ kind, reason: null, label: labelOf({ kind }, state) }));
    return state === 'present' ? [...list, ...personalActions()] : list;
  }
  /** Without network the tablet does not know the state, so it offers everything; the server checks the record later. */
  const offlineActions = () => [
    { kind: 'in', reason: null, label: 'Príchod alebo návrat' },
    ...['out', 'trip_out', 'trip_in'].map((kind) => ({ kind, reason: null, label: eventName(kind) })),
    ...personalActions(),
  ];
  const readReason = (kind, reason) => {
    if (reason == null || reason === '') return null;
    if (kind !== 'out' || departures.get(reason)?.event !== 'personal') throw bad('Neplatný druh odchodu.');
    return String(reason);
  };
  /**
   * Keeps the absence plan in step with one event; returns the entry a departure created. `earlier` are the events
   * before it, `isLast` tells that nothing follows that day.
   */
  function linkPlan({ userId, kind, reason, date, minute, earlier, isLast }) {
    if (!absences) return null;
    if (reason) return absences.departure(userId, departures.get(reason), date, minute);
    const before = replayDay(earlier).state;
    if (kind === 'trip_out') return isLast ? absences.departure(userId, departures.get('trip_out'), date, minute) : null;
    if (before === 'away' && kind === 'in') {
      const from = [...earlier].reverse().find((e) => e.kind === 'out' && e.reason);
      if (from?.absence_id) absences.back(from.absence_id, minute);
    } else if (before === 'trip') {
      const from = [...earlier].reverse().find((e) => e.kind === 'trip_out');
      if (from?.absence_id) absences.tripEnded(from.absence_id);
    }
    return null;
  }
  /**
   * Writes one punch and, for a personal departure or the return from it, the entry in the absence plan; inside a
   * transaction, so a punch that does not fit the day leaves nothing behind.
   */
  function writePunch({ userId, kind, reason, date, minute, method, kioskId, offline }) {
    return inTransaction(() => {
      attendance.assertOpen(userId, date);
      const before = eventsOf(userId, date);
      // punches cannot be changed afterwards, so the day is checked with the new one first (it sorts after the same minute)
      const earlier = before.filter((e) => e.minute <= minute);
      const r = replayDay([...earlier, { kind, reason, minute }, ...before.filter((e) => e.minute > minute)]);
      if (!r.ok) throw misfit(date, r);
      const absenceId = linkPlan({ userId, kind, reason, date, minute, earlier, isLast: earlier.length === before.length });
      return Number(q("INSERT INTO att_punches (user_id, kind, reason, date, minute, source, method, kiosk_id, offline, absence_id) VALUES (?,?,?,?,?, 'kiosk', ?, ?, ?, ?)")
        .run(userId, kind, reason, date, minute, method, kioskId, offline ? 1 : 0, absenceId).lastInsertRowid);
    });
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
    json(ctx.res, 200, { ticket, name: user.name, state: day.state_label, worked: day.worked, actions: actionsFor(day.state) });
  });

  route('POST', '/api/kiosk/punch', { csrf: false }, async (ctx) => {
    const k = kioskOf(ctx);
    const b = await readJson(ctx.req);
    const t = tickets.get(String(b.ticket || ''));
    if (!t || t.kioskId !== k.id || t.exp < Date.now()) throw bad('Čas na zadanie PIN vypršal. Ukážte kód znova.');
    const keys = q('SELECT * FROM att_keys WHERE user_id = ?').get(t.userId);
    if (lockedUntil(keys)) { tickets.delete(String(b.ticket)); throw bad('PIN je dočasne zablokovaný. Skúste to neskôr.'); }
    const pinError = await checkPin(keys, String(b.pin || ''), k);
    if (pinError) { if (pinError.locked) tickets.delete(String(b.ticket)); throw bad(pinError.message); }
    const now = nowLocal();
    const day = dayView(t.userId, now.date);
    const reason = readReason(b.kind, b.reason);
    if (!day.state || !actionsFor(day.state).some((a) => a.kind === b.kind && a.reason === reason)) throw bad('Túto udalosť teraz nemožno zaznamenať.');
    tickets.delete(String(b.ticket));
    const label = labelOf({ kind: b.kind, reason }, day.state);
    writePunch({ userId: t.userId, kind: b.kind, reason, date: now.date, minute: now.min, method: t.method, kioskId: k.id, offline: false });
    audit(t.userId, 'attendance.punch', `${label} ${hhmm(now.min)} · kiosk ${k.name}${t.method === 'card' ? ' · karta' : ''}`);
    const after = dayView(t.userId, now.date);
    json(ctx.res, 201, { name: userName(t.userId), label, time: hhmm(now.min), worked: after.worked, state: after.state_label });
  });

  /** Checks a PIN; a wrong one counts towards the lock (5 tries, then 15 minutes). Returns null or {message, locked}. */
  async function checkPin(keys, pin, k) {
    if (/^\d{4,6}$/.test(pin) && await sec.verifyPassword(pin, keys.pin_hash)) {
      q('UPDATE att_keys SET pin_failed = 0, pin_locked_until = NULL WHERE user_id = ?').run(keys.user_id);
      return null;
    }
    const failed = keys.pin_failed + 1;
    if (failed >= PIN_MAX_FAILS) {
      q('UPDATE att_keys SET pin_failed = 0, pin_locked_until = ? WHERE user_id = ?').run(new Date(Date.now() + PIN_LOCK_MIN * 60_000).toISOString(), keys.user_id);
      audit(keys.user_id, 'attendance.pin_locked', `kiosk ${k.name}`);
      tell([keys.user_id], 'PIN na kiosku je zablokovaný', `Na kiosku ${k.name} bol ${PIN_MAX_FAILS}-krát zadaný nesprávny PIN. Zadávanie je zablokované na ${PIN_LOCK_MIN} minút. Ak ste to neboli vy, oznámte to administrátorovi.`);
      return { message: `Nesprávny PIN. PIN je zablokovaný na ${PIN_LOCK_MIN} minút.`, locked: true };
    }
    q('UPDATE att_keys SET pin_failed = ? WHERE user_id = ?').run(failed, keys.user_id);
    return { message: `Nesprávny PIN. Zostáva pokusov: ${PIN_MAX_FAILS - failed}.`, locked: false };
  }

  /**
   * Records the tablet kept while it had no connection. Every item is answered once: accepted, rejected (the employee
   * is told and asks for a correction) or the earlier answer again when the tablet sends it twice.
   */
  route('POST', '/api/kiosk/offline', { csrf: false }, async (ctx) => {
    const k = kioskOf(ctx);
    const items = (await readJson(ctx.req)).items;
    if (!Array.isArray(items) || !items.length || items.length > OFFLINE_BATCH) throw bad(`Pošlite 1 až ${OFFLINE_BATCH} záznamov.`);
    const results = [];
    for (const it of [...items].sort((a, b) => Number(a?.at) - Number(b?.at))) {
      const ref = String(it?.ref || '');
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(ref)) { results.push({ ref, status: 'rejected', message: 'Neplatný záznam.' }); continue; }
      const seen = q('SELECT * FROM att_kiosk_offline WHERE ref = ?').get(ref);
      if (seen) { results.push({ ref, status: seen.status, message: seen.message, again: true }); continue; }
      results.push(await offlineItem(k, ref, it));
    }
    json(ctx.res, 200, { results });
  });

  async function offlineItem(k, ref, it) {
    let userId = null; let when = null;
    const answer = (status, message) => {
      q('INSERT INTO att_kiosk_offline (ref, kiosk_id, user_id, status, message, punched_at) VALUES (?,?,?,?,?,?)').run(ref, k.id, userId, status, message, when);
      return { ref, status, message };
    };
    try {
      const at = Number(it.at);
      const nowMs = Date.now();
      if (!Number.isFinite(at) || at > nowMs + OFFLINE_MAX_AHEAD_MS) throw bad('Čas záznamu je v budúcnosti – skontrolujte hodiny tabletu.');
      const local = localAt(at); when = `${local.date} ${hhmm(local.min)}`;
      if (at < nowMs - OFFLINE_MAX_AGE_MS) throw bad(`Záznam je starší ako ${OFFLINE_MAX_AGE_MS / 3_600_000} hodín.`);
      const { user, keys, method } = readCode(it.code, at);
      userId = user.id;
      if (!keys.pin_hash) throw bad('Zamestnanec nemá nastavený PIN.');
      if (lockedUntil(keys)) throw bad('PIN bol pri spracovaní zablokovaný pre opakované chybné zadanie.');
      const pinError = await checkPin(keys, openPin(it.pin, ref), k);
      if (pinError) throw bad(pinError.message.replace(/\.$/, '') + ' (zadaný bez siete).');
      const kind = String(it.kind || '');
      if (!KINDS[kind]) throw bad('Neplatná udalosť.');
      const reason = readReason(kind, it.reason);
      writePunch({ userId: user.id, kind, reason, date: local.date, minute: local.min, method, kioskId: k.id, offline: true });
      audit(user.id, 'attendance.punch', `${eventName(kind, reason)} ${when} · kiosk ${k.name} · bez siete${method === 'card' ? ' · karta' : ''}`);
      return answer('accepted', '');
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      const res = answer('rejected', e.message);
      audit(userId, 'attendance.offline_rejected', `kiosk ${k.name} · ${when || '?'} · ${e.message}`);
      if (userId) tell([userId], 'Záznam z kiosku nebol prijatý', `Záznam z kiosku ${k.name} zo dňa ${when ? dateSk(when.slice(0, 10)) + when.slice(10) : '?'} (uložený bez siete) nebol prijatý: ${e.message} Požiadajte o doplnenie záznamu v časti Dochádzka.`);
      return res;
    }
  }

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
    const before = eventsOf(c.user_id, c.date);
    const earlier = before.filter((e) => e.minute <= c.minute);
    const r = replayDay([...earlier, { kind: c.kind, reason: null, minute: c.minute }, ...before.filter((e) => e.minute > c.minute)]);
    if (!r.ok) throw misfit(c.date, r);
    // a forgotten return also ends the absence entry (no time counted twice)
    const absenceId = linkPlan({ userId: c.user_id, kind: c.kind, reason: null, date: c.date, minute: c.minute, earlier, isLast: earlier.length === before.length });
    q("INSERT INTO att_punches (user_id, kind, date, minute, source, correction_id, absence_id) VALUES (?,?,?,?, 'correction', ?, ?)").run(c.user_id, c.kind, c.date, c.minute, c.id, absenceId);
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
    q("DELETE FROM att_kiosk_offline WHERE created_at < datetime('now', '-30 days')").run();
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
    /** Stage B2: the absence plan's hooks for personal departures (departure, back). */
    useAbsences(hooks) { absences = hooks; },
    /** Data of one employee for the GDPR export (art. 15). */
    exportFor: (userId) => ({
      punches: q('SELECT kind, reason, date, minute, source, offline, created_at FROM att_punches WHERE user_id = ? ORDER BY date, minute').all(userId).map((p) => ({ ...p, label: eventName(p.kind, p.reason), time: hhmm(p.minute) })),
      corrections: q('SELECT kind, date, minute, reason, status, decision_note, created_at FROM att_corrections WHERE user_id = ? ORDER BY created_at').all(userId),
    }),
  };
};

module.exports.helpers = { replayDay, workedMinutes, shortPersonalDay, weakPin, qrMac, qrStep, localAt };
