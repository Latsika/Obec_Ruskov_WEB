'use strict';
/**
 * Employee attendance, stage C: the absence plan and its approval (PO decisions of 2026-12-21).
 * - A kind of time carries a rule: approve = the employee asks and the mayor, the deputy mayor or a person delegated
 *   for approvals decides (vacation, time off in lieu, unpaid leave, business trip, work from home); report = the
 *   employee only reports it and adds a document (doctor, accompanying to a doctor, obstacle at work); payroll = the
 *   person delegated for payroll records it (sick leave PN) with the ePN number or a scan. OČR (care for a family
 *   member) is not PN (PO decision of 2026-12-31): the employee reports it in days or hours without an ePN number and
 *   the doctor's confirmation is uploaded by the employee or payroll; payroll may also record it for the employee.
 * - Stage B2: a personal departure on the kiosk (lib/attendance-departures.js) becomes an entry in hours from the
 *   departure to the end of the scheduled day; a return the same day shortens it. A business departure does the same as
 *   a reported business trip, so a day without a return closes itself (PO decision of 2027-01-02). "Other" waits as "Osobný odchod (určiť druh)"
 *   until the employee picks time off in lieu, unpaid leave or an obstacle at work.
 * - Units: vacation in days or half-days, doctor-like kinds in hours from–to within one day, the rest in whole days.
 *   One entry never crosses a calendar year, so the yearly vacation balance stays simple.
 * - The mayor and the deputy mayor have no attendance. The mayor's own entries are informative only; colleagues see them.
 * - An entry blocks the employee's appointment slots already when it is filed (lib/booking.js freeSlots) and frees
 *   them when it is rejected, withdrawn or cancelled. Citizens already booked in that time are listed for reassignment.
 * - Withdrawal: a request that is not decided yet at any time; an approved one before its start only with the
 *   approver's consent (cancel_requested); after the start only an approver corrects it, with a reason.
 * - Vacation: the payroll person enters the yearly entitlement and the days carried over; the portal shows the
 *   balance and warns when a request goes over it. The entitlement itself is not computed here.
 * - Documents (doctor's confirmation, PN scan) are stored encrypted (AES-256-GCM) in uploads/att-docs; the database
 *   keeps only the SHA-256 of the content. Only the employee, the mayor and the payroll person can open them; every
 *   opening is audited. They are deleted 5 years after the end of the year of the absence (the final period is to be
 *   confirmed by the municipality or its data protection officer).
 * - Colleagues see who is away and when, never the kind. Every change goes to the attendance ledger; the ledger
 *   summary never names the kind (it is in the data hash).
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { nowLocal, addDays, hhmm, toMin } = require('./time');
const imgclean = require('./imgclean');

const STATUS = {
  requested: 'čaká na schválenie', approved: 'schválené', rejected: 'zamietnuté', withdrawn: 'stiahnuté',
  cancel_requested: 'žiada o zrušenie', cancelled: 'zrušené', reported: 'oznámené', informative: 'informatívne',
};
const ACTIVE = ['requested', 'approved', 'cancel_requested', 'reported', 'informative'];
const ACTIVE_SQL = `(${ACTIVE.map((s) => `'${s}'`).join(',')})`;
const PARTS = { day: 'celý deň', am: 'dopoludnia', pm: 'popoludní', hours: 'hodiny' };
const NOON = 720;
const OWN_BACK_DAYS = 31; // own requests and reports may be filed afterwards this many days
const STAFF_BACK_DAYS = 366; // payroll records and approver corrections
const AHEAD_DAYS = 400;
const OWN_MAX_SPAN = 60;
const STAFF_MAX_SPAN = 366;
const DOC_TYPES = ['pdf', 'jpg', 'jpeg', 'png'];
const DOC_MAX_BYTES = 10 * 1024 * 1024;
const DOC_MAX_PER_ABSENCE = 5;
const DOC_RETENTION_YEARS = 5;
const RETENTION = { min: 5, max: 10 };
const CIPHER_MAGIC = 'RKF1';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const isDate = (s) => DATE_RE.test(String(s)) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;
const dateSk = (d) => `${Number(d.slice(8, 10))}. ${Number(d.slice(5, 7))}. ${d.slice(0, 4)}`;
const spanDays = (from, to) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000) + 1;
/** Minutes of the day an entry covers: [start, end). */
const spanOf = (a) => (a.part === 'am' ? [0, NOON] : a.part === 'pm' ? [NOON, 1440] : a.part === 'hours' ? [a.start_min, a.end_min] : [0, 1440]);
const overlaps = (a, b) => { const [s1, e1] = spanOf(a); const [s2, e2] = spanOf(b); return s1 < e2 && s2 < e1; };
/** "3. 1. 2027 – 5. 1. 2027", "3. 1. 2027 dopoludnia", "3. 1. 2027 9:00 – 11:30". */
function rangeText(a) {
  const base = a.date_from === a.date_to ? dateSk(a.date_from) : `${dateSk(a.date_from)} – ${dateSk(a.date_to)}`;
  if (a.part === 'hours') return `${base} ${hhmm(a.start_min)} – ${hhmm(a.end_min)}`;
  if (a.part === 'am' || a.part === 'pm') return `${base} ${PARTS[a.part]}`;
  return base;
}

function encrypt(buf, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([Buffer.from(CIPHER_MAGIC), iv, c.getAuthTag(), enc]);
}
function decrypt(buf, key) {
  if (buf.subarray(0, 4).toString() !== CIPHER_MAGIC) throw new Error('Neznámy formát zašifrovaného súboru');
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(4, 16));
  d.setAuthTag(buf.subarray(16, 32));
  return Buffer.concat([d.update(buf.subarray(32)), d.final()]);
}

module.exports = function register({ route, need, json, HttpError, readJson, readBody, db, audit, sec, cfg, ledger, notify, attendance, checkUpload, getSettings }) {
  const q = (sql) => db.prepare(sql);
  const today = () => nowLocal().date;
  const bad = (msg) => new HttpError(400, msg);
  const inTransaction = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

  // ---- who may do what
  const isLeader = (u) => u.role === 'mayor' || (u.role === 'deputy' && u.deputyMayor);
  const hasScope = (u, scope) => u.role === 'employee' && !!q('SELECT 1 FROM att_delegates WHERE user_id = ? AND scope = ?').get(u.id, scope);
  const canApprove = (u) => isLeader(u) || hasScope(u, 'approve');
  const isPayroll = (u) => u.role === 'mayor' || hasScope(u, 'payroll');
  const canSeeDocs = (u, a) => a.user_id === u.id || isPayroll(u);
  const staff = (ctx) => {
    const u = need(ctx, 'admin', 'mayor', 'deputy', 'employee');
    if (u.role === 'deputy' && !u.deputyMayor) throw new HttpError(403, 'Na túto akciu nemáte oprávnenie.');
    return u;
  };
  const approver = (ctx) => { const u = staff(ctx); if (!canApprove(u)) throw new HttpError(403, 'Neprítomnosti schvaľuje starosta, zástupca starostu alebo poverená osoba.'); return u; };
  const payroll = (ctx) => { const u = staff(ctx); if (!isPayroll(u)) throw new HttpError(403, 'Toto zapisuje starosta alebo osoba poverená mzdovou agendou.'); return u; };

  const userName = (id) => (id ? q('SELECT name FROM users WHERE id = ?').get(id)?.name || '—' : null);
  const getEmployee = (id) => {
    const e = q("SELECT id, name FROM users WHERE id = ? AND role = 'employee' AND active = 1 AND pass_hash <> '!'").get(Number(id));
    if (!e) throw new HttpError(404, 'Zamestnanec neexistuje.');
    return e;
  };
  const leaderIds = () => q("SELECT id FROM users WHERE active = 1 AND pass_hash <> '!' AND (role = 'mayor' OR (role = 'deputy' AND deputy_mayor = 1))").all().map((r) => r.id);
  const approverIds = () => [...new Set([...leaderIds(), ...q("SELECT d.user_id id FROM att_delegates d JOIN users u ON u.id = d.user_id WHERE d.scope = 'approve' AND u.active = 1").all().map((r) => r.id)])];
  const tell = (ids, title, body) => { for (const id of ids) notify(id, null, title, body, { url: '/admin#attendance' }).catch(() => {}); };

  // ---- kinds, entries
  const kindOf = (id) => q('SELECT * FROM att_time_kinds WHERE id = ?').get(Number(id));
  const kindView = (k) => ({ id: k.id, name: k.name, code: k.code, rule: k.rule, unit: k.unit, hours_ok: !!k.hours_ok, needs_doc: !!k.needs_doc, vacation: !!k.vacation });
  const kindByCode = (code) => q('SELECT * FROM att_time_kinds WHERE code = ?').get(code);
  /** OČR: reported by the employee or recorded by payroll, never with an ePN number. */
  const isOcr = (k) => k.code === 'ocr';
  /** What an employee may turn a personal departure from the kiosk into. */
  const PERSONAL_CHOICES = ['nv', 'unpaid', 'obstacle'];
  const personalChoices = () => PERSONAL_CHOICES.map(kindByCode).filter((k) => k && k.active);
  const getAbsence = (id) => {
    const a = q('SELECT * FROM att_absences WHERE id = ?').get(Number(id));
    if (!a) throw new HttpError(404, 'Záznam neexistuje.');
    return a;
  };
  const docsOf = (absenceId) => q('SELECT id, filename, size, created_at, uploaded_by FROM att_absence_docs WHERE absence_id = ? ORDER BY created_at').all(absenceId);
  /** One entry for the screen; ePN number and documents only for those who may see them. */
  function view(a, u) {
    const k = kindOf(a.kind_id);
    const full = canSeeDocs(u, a);
    return {
      id: a.id, user_id: a.user_id, name: userName(a.user_id), kind_id: k.id, kind: k.name, code: k.code, rule: k.rule, needs_doc: !!k.needs_doc, vacation: !!k.vacation,
      date_from: a.date_from, date_to: a.date_to, part: a.part, part_label: PARTS[a.part],
      start: a.start_min == null ? null : hhmm(a.start_min), end: a.end_min == null ? null : hhmm(a.end_min), range: rangeText(a),
      days: a.days, note: a.note, status: a.status, status_label: STATUS[a.status], started: a.date_from <= today(),
      created_by: userName(a.created_by), created_at: a.created_at, decided_by: userName(a.decided_by), decided_at: a.decided_at, decision_note: a.decision_note,
      doc_count: q('SELECT COUNT(*) c FROM att_absence_docs WHERE absence_id = ?').get(a.id).c,
      ...(full ? { epn: a.epn, docs: docsOf(a.id).map((d) => ({ id: d.id, filename: d.filename, size: d.size, created_at: d.created_at, mine: d.uploaded_by === u.id })) } : {}),
    };
  }
  /** What the ledger keeps: dates and names only; the kind, note and ePN number are in the hash. */
  const ledgerHash = (a, extra = '') => sha(JSON.stringify({ kind: a.kind_id, note: a.note, epn: a.epn, extra }));
  const log = (actor, action, a, summary, extra) => ledger.append({ actor, action, entity: 'absence', entityId: a.id, summary: `${summary} ${rangeText(a)} – ${userName(a.user_id)}`, dataHash: ledgerHash(a, extra) });

  // ---- days, overlaps, collisions with booked citizens
  const isWorkDay = (userId, date) => !q('SELECT 1 FROM att_holidays WHERE date = ?').get(date) && !!attendance.dayPlan(userId, date);
  function workDays(userId, p) {
    if (p.part === 'hours') return 0;
    let n = 0;
    for (let d = p.date_from; d <= p.date_to; d = addDays(d, 1)) if (isWorkDay(userId, d)) n++;
    return p.part === 'am' || p.part === 'pm' ? n / 2 : n;
  }
  /** Validates the period of an entry for a kind; returns {date_from, date_to, part, start_min, end_min}. */
  function readPeriod(b, kind, { backDays, maxSpan }) {
    const from = String(b.date_from || ''); const to = String(b.date_to || b.date_from || '');
    if (!isDate(from) || !isDate(to)) throw bad('Zadajte dátum od – do.');
    if (to < from) throw bad('Dátum „do“ nesmie byť pred dátumom „od“.');
    if (from.slice(0, 4) !== to.slice(0, 4)) throw bad('Neprítomnosť cez prelom roka zadajte ako dve časti: do 31. 12. a od 1. 1.');
    if (from < addDays(today(), -backDays)) throw bad(`Zadať sa dá najviac ${backDays} dní dozadu.`);
    if (to > addDays(today(), AHEAD_DAYS)) throw bad('Zadať sa dá najviac rok dopredu.');
    if (spanDays(from, to) > maxSpan) throw bad(`Jeden záznam môže mať najviac ${maxSpan} dní.`);
    if (kind.unit === 'hours' || (kind.hours_ok && b.part === 'hours')) {
      if (from !== to) throw bad('Hodiny sa zadávajú v rámci jedného dňa.');
      const start = toMin(b.start); const end = toMin(b.end);
      if (start == null || end == null) throw bad('Zadajte čas od – do v tvare HH:MM.');
      if (end <= start) throw bad('Koniec musí byť po začiatku.');
      return { date_from: from, date_to: to, part: 'hours', start_min: start, end_min: end };
    }
    if (kind.unit === 'half' && (b.part === 'am' || b.part === 'pm')) {
      if (from !== to) throw bad('Poldeň sa zadáva pre jeden deň.');
      return { date_from: from, date_to: to, part: b.part, start_min: null, end_min: null };
    }
    return { date_from: from, date_to: to, part: 'day', start_min: null, end_min: null };
  }
  function checkFree(userId, p, exceptId = 0) {
    const clash = q(`SELECT * FROM att_absences WHERE user_id = ? AND id <> ? AND status IN ${ACTIVE_SQL} AND date_from <= ? AND date_to >= ?`)
      .all(userId, exceptId, p.date_to, p.date_from).find((a) => overlaps(a, p));
    if (clash) throw bad(`V tomto čase už je zapísaná neprítomnosť: ${rangeText(clash)} (${STATUS[clash.status]}).`);
  }
  /** Citizens booked with the employee in the period: they need another colleague or another time. */
  const collisions = (userId, p) => q(`SELECT b.id, b.code, b.date, b.start_min, b.busy_until, s.name service FROM bookings b JOIN services s ON s.id = b.service_id
      WHERE b.employee_id = ? AND b.status = 'booked' AND b.date BETWEEN ? AND ? ORDER BY b.date, b.start_min`).all(userId, p.date_from, p.date_to)
    .filter((b) => { const [s, e] = spanOf(p); return b.start_min < e && b.busy_until > s; })
    .map((b) => ({ id: b.id, code: b.code, date: b.date, time: hhmm(b.start_min), service: b.service }));
  /** Days and the check that the period has working time at all (payroll records may lie on days off). */
  function daysFor(userId, p, { allowNone = false } = {}) {
    if (p.part === 'hours' && !isWorkDay(userId, p.date_from)) throw bad('V tento deň nemáte pracovný čas.');
    const days = workDays(userId, p);
    if (!days && p.part !== 'hours' && !allowNone) throw bad('V zvolenom období nemáte žiadny pracovný deň.');
    return days;
  }

  // ---- vacation balance
  function balance(userId, year) {
    const v = q('SELECT entitled_days, carried_days FROM att_vacation WHERE user_id = ? AND year = ?').get(userId, year);
    const sum = (statuses) => q(`SELECT COALESCE(SUM(a.days), 0) s FROM att_absences a JOIN att_time_kinds k ON k.id = a.kind_id
      WHERE a.user_id = ? AND k.vacation = 1 AND substr(a.date_from, 1, 4) = ? AND a.status IN (${statuses})`).get(userId, String(year)).s;
    const used = sum("'approved','cancel_requested','informative'");
    const pending = sum("'requested'");
    return { year, set: !!v, entitled: v ? v.entitled_days : null, carried: v ? v.carried_days : 0, used, pending, left: v ? v.entitled_days + v.carried_days - used - pending : null };
  }
  function vacationWarning(userId, kind, p, days) {
    if (!kind.vacation) return null;
    const b = balance(userId, Number(p.date_from.slice(0, 4)));
    if (!b.set) return `Nárok na dovolenku na rok ${b.year} ešte nie je zapísaný. Doplní ho osoba poverená mzdovou agendou.`;
    if (b.left < 0) return `Pozor: dovolenka prekračuje nárok na rok ${b.year} o ${-b.left} d. (nárok ${b.entitled + b.carried} d., s týmto záznamom ${b.used + b.pending} d.).`;
    return days && b.left < 1 ? `Na rok ${b.year} vám zostáva ${b.left} d. dovolenky.` : null;
  }
  const missingDocs = (where, ...args) => q(`SELECT a.* FROM att_absences a JOIN att_time_kinds k ON k.id = a.kind_id
      WHERE k.needs_doc = 1 AND a.status IN ('reported','approved','informative') AND a.date_to < ? AND a.date_to >= ?
      AND NOT EXISTS (SELECT 1 FROM att_absence_docs d WHERE d.absence_id = a.id) ${where} ORDER BY a.date_from`).all(today(), addDays(today(), -180), ...args);

  // ---- employee (and the mayor): own entries
  const ownKinds = () => q("SELECT * FROM att_time_kinds WHERE active = 1 AND rule IN ('approve','report') AND COALESCE(code, '') <> 'personal' ORDER BY sort, name").all();

  route('GET', '/api/absences/mine', (ctx) => {
    const u = need(ctx, 'employee', 'mayor');
    const year = Number(ctx.url.searchParams.get('year')) || Number(today().slice(0, 4));
    const list = q('SELECT * FROM att_absences WHERE user_id = ? AND (date_to >= ? OR status IN (\'requested\',\'cancel_requested\')) ORDER BY date_from DESC LIMIT 200').all(u.id, `${year}-01-01`);
    json(ctx.res, 200, {
      year, informative: u.role === 'mayor', kinds: ownKinds().map(kindView), absences: list.map((a) => view(a, u)),
      // this year and, once it has an entitlement or requests (typically in December), the next one too
      balances: u.role === 'employee' ? [balance(u.id, year), balance(u.id, year + 1)].filter((x, i) => i === 0 || x.set || x.used || x.pending) : [],
      missing_docs: missingDocs('AND a.user_id = ?', u.id).map((a) => view(a, u)),
      personal_choices: personalChoices().map(kindView),
      can_approve: canApprove(u), is_payroll: isPayroll(u),
    });
  });

  route('POST', '/api/absences', async (ctx) => {
    const u = need(ctx, 'employee', 'mayor');
    const b = await readJson(ctx.req);
    const kind = kindOf(b.kind_id);
    if (!kind || !kind.active || !['approve', 'report'].includes(kind.rule)) throw bad('Vyberte druh neprítomnosti. PN zapisuje osoba poverená mzdovou agendou.');
    const p = readPeriod(b, kind, { backDays: OWN_BACK_DAYS, maxSpan: OWN_MAX_SPAN });
    const note = sec.cleanText(b.note, 300);
    const status = u.role === 'mayor' ? 'informative' : kind.rule === 'report' ? 'reported' : 'requested';
    const a = inTransaction(() => {
      attendance.assertOpen(u.id, p.date_from, p.date_to);
      checkFree(u.id, p);
      const days = daysFor(u.id, p);
      const id = Number(q(`INSERT INTO att_absences (user_id, kind_id, date_from, date_to, part, start_min, end_min, days, note, status, created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(u.id, kind.id, p.date_from, p.date_to, p.part, p.start_min, p.end_min, days, note, status, u.id).lastInsertRowid);
      const row = getAbsence(id);
      log(u, `absence.${status === 'requested' ? 'request' : status === 'reported' ? 'report' : 'inform'}`, row,
        status === 'requested' ? 'Žiadosť o neprítomnosť' : status === 'reported' ? 'Oznámená neprítomnosť' : 'Informatívny záznam neprítomnosti');
      return row;
    });
    const clash = collisions(u.id, p);
    const others = approverIds().filter((x) => x !== u.id);
    const booked = clash.length ? ` · objednaní občania: ${clash.length}` : '';
    if (status === 'requested') tell(others, 'Žiadosť o neprítomnosť', `${u.name}: ${kind.name} ${rangeText(a)}${booked}`);
    if (status === 'reported') tell(others, 'Oznámená neprítomnosť', `${u.name}: ${rangeText(a)}${booked}`);
    audit(u.id, 'attendance.absence_create', `#${a.id} ${status}`);
    json(ctx.res, 201, { absence: view(a, u), collisions: clash, warning: vacationWarning(u.id, kind, p, a.days) });
  });

  route('POST', '/api/absences/:id/withdraw', async (ctx) => {
    const u = need(ctx, 'employee', 'mayor');
    const a = getAbsence(ctx.params.id);
    if (a.user_id !== u.id || kindOf(a.kind_id).rule === 'payroll') throw new HttpError(404, 'Záznam neexistuje.');
    const note = sec.cleanText((await readJson(ctx.req)).note, 300);
    const started = a.date_from <= today();
    let next;
    if (a.status === 'requested') next = 'withdrawn';
    else if (['reported', 'informative', 'approved'].includes(a.status)) {
      if (started) throw bad('Neprítomnosť už začala. Opraviť ju môže starosta, zástupca starostu alebo poverená osoba.');
      next = a.status === 'approved' ? 'cancel_requested' : 'withdrawn';
    } else throw bad('Tento záznam už nemožno stiahnuť.');
    inTransaction(() => {
      q('UPDATE att_absences SET status = ? WHERE id = ?').run(next, a.id);
      log(u, next === 'withdrawn' ? 'absence.withdraw' : 'absence.cancel_request', a, next === 'withdrawn' ? 'Stiahnutá neprítomnosť' : 'Žiadosť o zrušenie schválenej neprítomnosti', note);
    });
    if (next === 'cancel_requested') tell(approverIds().filter((x) => x !== u.id), 'Žiadosť o zrušenie neprítomnosti', `${u.name}: ${rangeText(a)}${note ? ` – ${note}` : ''}`);
    audit(u.id, 'attendance.absence_withdraw', `#${a.id} ${next}`);
    json(ctx.res, 200, { absence: view(getAbsence(a.id), u) });
  });

  /** A personal departure from the kiosk: the employee says what it was (time off in lieu, unpaid leave, obstacle). */
  route('POST', '/api/absences/:id/kind', async (ctx) => {
    const u = need(ctx, 'employee');
    const a = getAbsence(ctx.params.id);
    if (a.user_id !== u.id || kindOf(a.kind_id).code !== 'personal') throw new HttpError(404, 'Záznam neexistuje.');
    if (a.status !== 'requested') throw bad('Tento záznam už nemožno zmeniť.');
    const kindId = Number((await readJson(ctx.req)).kind_id);
    const kind = personalChoices().find((k) => k.id === kindId);
    if (!kind) throw bad('Vyberte náhradné voľno, neplatené voľno alebo prekážku v práci.');
    const status = kind.rule === 'report' ? 'reported' : 'requested';
    attendance.assertOpen(a.user_id, a.date_from);
    inTransaction(() => {
      q('UPDATE att_absences SET kind_id = ?, status = ? WHERE id = ?').run(kind.id, status, a.id);
      log(u, 'absence.kind', getAbsence(a.id), status === 'reported' ? 'Osobný odchod – oznámená neprítomnosť' : 'Osobný odchod – žiadosť o neprítomnosť');
    });
    tell(approverIds().filter((x) => x !== u.id), status === 'reported' ? 'Oznámená neprítomnosť' : 'Žiadosť o neprítomnosť', `${u.name}: ${status === 'requested' ? `${kind.name} ` : ''}${rangeText(a)}`);
    audit(u.id, 'attendance.absence_kind', `#${a.id} ${status}`);
    json(ctx.res, 200, { absence: view(getAbsence(a.id), u) });
  });

  // ---- approvers: requests, cancellations, corrections
  route('GET', '/api/absences/review', (ctx) => {
    const u = approver(ctx);
    const withClash = (a) => ({ ...view(a, u), can_decide: a.user_id !== u.id, collisions: ACTIVE.includes(a.status) ? collisions(a.user_id, a) : [] });
    json(ctx.res, 200, {
      open: q("SELECT * FROM att_absences WHERE status IN ('requested','cancel_requested') ORDER BY date_from").all().map(withClash),
      planned: q(`SELECT * FROM att_absences WHERE status IN ('approved','reported','informative') AND date_to >= ? ORDER BY date_from LIMIT 200`).all(addDays(today(), -14)).map(withClash),
      done: q("SELECT * FROM att_absences WHERE status IN ('rejected','cancelled','withdrawn') AND COALESCE(decided_at, created_at) >= datetime('now', '-30 days') ORDER BY COALESCE(decided_at, created_at) DESC").all().map((a) => view(a, u)),
    });
  });

  route('POST', '/api/absences/:id/decide', async (ctx) => {
    const u = approver(ctx);
    const b = await readJson(ctx.req);
    const a = getAbsence(ctx.params.id);
    if (!['requested', 'cancel_requested'].includes(a.status)) throw bad('Záznam už bol vybavený.');
    if (a.user_id === u.id) throw new HttpError(403, 'Vlastnú žiadosť vybavuje iná osoba.');
    if (b.approve && kindOf(a.kind_id).code === 'personal') throw bad('Zamestnanec ešte neurčil druh osobného odchodu (náhradné voľno, neplatené voľno alebo prekážka v práci).');
    const note = sec.cleanText(b.note, 300);
    if (!b.approve && note.length < 3) throw bad('Uveďte dôvod zamietnutia.');
    const cancelling = a.status === 'cancel_requested';
    attendance.assertOpen(a.user_id, a.date_from, a.date_to);
    const next = cancelling ? (b.approve ? 'cancelled' : 'approved') : (b.approve ? 'approved' : 'rejected');
    inTransaction(() => {
      q("UPDATE att_absences SET status = ?, decided_by = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ?").run(next, u.id, note, a.id);
      const what = cancelling ? (b.approve ? 'Zrušená neprítomnosť (so súhlasom)' : 'Zamietnuté zrušenie neprítomnosti') : (b.approve ? 'Schválená neprítomnosť' : 'Zamietnutá neprítomnosť');
      log(u, `absence.${next === 'approved' && cancelling ? 'cancel_reject' : next}`, a, what, note);
    });
    const kind = kindOf(a.kind_id);
    const title = cancelling ? (b.approve ? 'Neprítomnosť je zrušená' : 'Zrušenie neprítomnosti nebolo schválené') : (b.approve ? 'Neprítomnosť je schválená' : 'Neprítomnosť bola zamietnutá');
    tell([a.user_id], title, `${kind.name} ${rangeText(a)} – ${u.name}${note ? `: ${note}` : ''}`);
    audit(u.id, 'attendance.absence_decide', `#${a.id} ${next}`);
    json(ctx.res, 200, { absence: view(getAbsence(a.id), u), collisions: ACTIVE.includes(next) ? collisions(a.user_id, a) : [] });
  });

  route('POST', '/api/absences/:id/correct', async (ctx) => {
    const u = staff(ctx);
    const b = await readJson(ctx.req);
    const a = getAbsence(ctx.params.id);
    const kind = kindOf(a.kind_id);
    const ownInformative = a.user_id === u.id && a.status === 'informative';
    const allowed = (canApprove(u) && (a.user_id !== u.id || ownInformative)) || ((kind.rule === 'payroll' || isOcr(kind)) && isPayroll(u) && a.user_id !== u.id);
    if (!allowed) throw new HttpError(403, 'Opraviť záznam môže starosta, zástupca starostu alebo poverená osoba (nie vlastný).');
    if (!ACTIVE.includes(a.status)) throw bad('Tento záznam už neplatí.');
    const note = sec.cleanText(b.note, 300);
    if (note.length < 3) throw bad('Uveďte dôvod opravy.');
    attendance.assertOpen(a.user_id, a.date_from, a.date_to);
    let after;
    if (b.cancel) {
      inTransaction(() => {
        q("UPDATE att_absences SET status = 'cancelled', decided_by = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ?").run(u.id, note, a.id);
        log(u, 'absence.cancel', a, 'Zrušená neprítomnosť (oprava)', note);
      });
      after = getAbsence(a.id);
    } else {
      const p = readPeriod(b, kind, { backDays: STAFF_BACK_DAYS, maxSpan: STAFF_MAX_SPAN });
      after = inTransaction(() => {
        attendance.assertOpen(a.user_id, p.date_from, p.date_to);
        checkFree(a.user_id, p, a.id);
        const days = daysFor(a.user_id, p, { allowNone: kind.rule === 'payroll' || isOcr(kind) });
        q("UPDATE att_absences SET date_from = ?, date_to = ?, part = ?, start_min = ?, end_min = ?, days = ?, decided_by = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ?")
          .run(p.date_from, p.date_to, p.part, p.start_min, p.end_min, days, u.id, note, a.id);
        const row = getAbsence(a.id);
        log(u, 'absence.correct', row, `Opravená neprítomnosť (pôvodne ${rangeText(a)}) na`, note);
        return row;
      });
    }
    if (a.user_id !== u.id) tell([a.user_id], 'Upravená neprítomnosť', `${kind.name} ${rangeText(after)}${b.cancel ? ' – zrušené' : ''} – ${u.name}: ${note}`);
    audit(u.id, 'attendance.absence_correct', `#${a.id}${b.cancel ? ' zrušené' : ''}`);
    json(ctx.res, 200, { absence: view(after, u), collisions: ACTIVE.includes(after.status) ? collisions(after.user_id, after) : [] });
  });

  // ---- payroll: PN, OČR for the employee, vacation entitlement, missing documents
  const payrollKinds = () => q("SELECT * FROM att_time_kinds WHERE active = 1 AND (rule = 'payroll' OR code = 'ocr') ORDER BY sort, name").all();
  const employeesList = () => q("SELECT id, name FROM users WHERE role = 'employee' AND active = 1 AND pass_hash <> '!' ORDER BY name").all();

  route('GET', '/api/absences/payroll', (ctx) => {
    const u = payroll(ctx);
    const year = Number(ctx.url.searchParams.get('year')) || Number(today().slice(0, 4));
    json(ctx.res, 200, {
      year, kinds: payrollKinds().map(kindView), employees: employeesList(),
      vacation: employeesList().map((e) => ({ user_id: e.id, name: e.name, ...balance(e.id, year) })),
      records: q(`SELECT a.* FROM att_absences a JOIN att_time_kinds k ON k.id = a.kind_id WHERE (k.rule = 'payroll' OR k.code = 'ocr') AND a.status IN ${ACTIVE_SQL} AND a.date_to >= ? ORDER BY a.date_from DESC LIMIT 200`).all(`${year}-01-01`).map((a) => view(a, u)),
      missing_docs: missingDocs('').map((a) => view(a, u)),
    });
  });

  route('POST', '/api/absences/record', async (ctx) => {
    const u = payroll(ctx);
    const b = await readJson(ctx.req);
    const e = getEmployee(b.user_id);
    if (e.id === u.id) throw bad('Vlastnú PN alebo OČR zapisuje iná oprávnená osoba (starosta alebo iná poverená osoba).');
    const kind = kindOf(b.kind_id);
    if (!kind || !kind.active || !(kind.rule === 'payroll' || isOcr(kind))) throw bad('Vyberte PN alebo OČR.');
    const p = readPeriod(b, kind, { backDays: STAFF_BACK_DAYS, maxSpan: STAFF_MAX_SPAN });
    const epn = isOcr(kind) ? '' : String(b.epn || '').trim().toUpperCase(); // OČR has no ePN number (PO decision of 2026-12-31)
    if (epn && !/^[A-Z0-9/-]{4,30}$/.test(epn)) throw bad('Číslo ePN má 4 až 30 znakov (písmená, číslice, lomka, pomlčka).');
    const status = isOcr(kind) ? 'reported' : 'approved';
    const note = sec.cleanText(b.note, 300);
    const a = inTransaction(() => {
      attendance.assertOpen(e.id, p.date_from, p.date_to);
      checkFree(e.id, p);
      const days = daysFor(e.id, p, { allowNone: true });
      const id = Number(q(`INSERT INTO att_absences (user_id, kind_id, date_from, date_to, part, start_min, end_min, days, note, epn, status, created_by, decided_by, decided_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, datetime('now'))`).run(e.id, kind.id, p.date_from, p.date_to, p.part, p.start_min, p.end_min, days, note, epn, status, u.id, u.id).lastInsertRowid);
      const row = getAbsence(id);
      log(u, 'absence.record', row, 'Zapísaná neprítomnosť (mzdová agenda)');
      return row;
    });
    tell([e.id], 'Zapísaná neprítomnosť', `${kind.name} ${rangeText(a)} – zapísal(a) ${u.name}.`);
    audit(u.id, 'attendance.absence_record', `#${a.id} ${e.name}`);
    json(ctx.res, 201, { absence: view(a, u), collisions: collisions(e.id, p) });
  });

  route('PUT', '/api/absences/vacation', async (ctx) => {
    const u = payroll(ctx);
    const b = await readJson(ctx.req);
    const e = getEmployee(b.user_id);
    const year = Number(b.year);
    if (!Number.isInteger(year) || year < 2020 || year > Number(today().slice(0, 4)) + 1) throw bad('Neplatný rok.');
    const num = (v) => Number(String(v ?? '').replace(',', '.'));
    const entitled = num(b.entitled_days); const carried = b.carried_days === '' || b.carried_days == null ? 0 : num(b.carried_days);
    const valid = (n) => Number.isFinite(n) && n >= 0 && n <= 60 && Number.isInteger(n * 2);
    if (!valid(entitled) || !valid(carried)) throw bad('Počet dní musí byť 0 až 60, najviac na poldni (napr. 25 alebo 2,5).');
    inTransaction(() => {
      q(`INSERT INTO att_vacation (user_id, year, entitled_days, carried_days, set_by, set_at) VALUES (?,?,?,?,?, datetime('now'))
        ON CONFLICT (user_id, year) DO UPDATE SET entitled_days = excluded.entitled_days, carried_days = excluded.carried_days, set_by = excluded.set_by, set_at = excluded.set_at`)
        .run(e.id, year, entitled, carried, u.id);
      ledger.append({ actor: u, action: 'vacation.set', entity: 'vacation', entityId: `${e.id}-${year}`, summary: `Nárok na dovolenku ${year}: ${entitled} d. + prenesené ${carried} d. – ${e.name}` });
    });
    audit(u.id, 'attendance.vacation_set', `${e.name} ${year}`);
    json(ctx.res, 200, { balance: balance(e.id, year) });
  });

  // ---- everyone at the office: who is away (never the kind)
  route('GET', '/api/absences/calendar', (ctx) => {
    staff(ctx);
    const from = isDate(ctx.url.searchParams.get('from')) ? ctx.url.searchParams.get('from') : today();
    const days = Math.min(Math.max(Number(ctx.url.searchParams.get('days')) || 31, 1), 62);
    const to = addDays(from, days - 1);
    const rows = q(`SELECT a.user_id, u.name, a.date_from, a.date_to, a.part, a.start_min, a.end_min, a.status FROM att_absences a JOIN users u ON u.id = a.user_id
      WHERE a.status IN ${ACTIVE_SQL} AND a.date_from <= ? AND a.date_to >= ? AND u.active = 1 ORDER BY u.name, a.date_from`).all(to, from);
    json(ctx.res, 200, {
      from, to, holidays: q('SELECT date, name FROM att_holidays WHERE date BETWEEN ? AND ?').all(from, to),
      items: rows.map((r) => ({ user_id: r.user_id, name: r.name, date_from: r.date_from, date_to: r.date_to, part: r.part, part_label: PARTS[r.part],
        start: r.start_min == null ? null : hhmm(r.start_min), end: r.end_min == null ? null : hhmm(r.end_min), range: rangeText(r),
        planned: ['requested', 'cancel_requested'].includes(r.status) })),
    });
  });

  // ---- documents (encrypted at rest)
  const docsDir = path.join(cfg.uploadsDir, 'att-docs');
  let fileKey = null;
  /** The key from FILES_ENCRYPTION_KEY, or a key file created once outside the uploads (and outside the backups). */
  function key() {
    if (fileKey) return fileKey;
    let hex = cfg.filesKeyHex;
    if (!hex) {
      const file = path.join(cfg.secretsDir, 'files.key');
      if (!fs.existsSync(file)) {
        fs.mkdirSync(cfg.secretsDir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
        console.warn(`Kľúč na šifrovanie dokladov bol vytvorený v ${file}. Uložte jeho kópiu mimo servera – bez neho sa doklady zo zálohy neobnovia.`);
      }
      hex = fs.readFileSync(file, 'utf8').trim();
    }
    const k = Buffer.from(hex, 'hex');
    if (k.length !== 32) throw new Error('FILES_ENCRYPTION_KEY (alebo data/secrets/files.key) musí mať 64 hex znakov (32 bajtov)');
    fileKey = k;
    return k;
  }
  const docPath = (stored) => path.join(docsDir, path.basename(stored));
  const uploadLimiter = sec.createLimiter({ windowMs: 60 * 60_000, max: 30 });

  route('POST', '/api/absences/:id/docs', { longUpload: true }, async (ctx) => {
    const u = staff(ctx);
    const a = getAbsence(ctx.params.id);
    const kind = kindOf(a.kind_id);
    if (!(a.user_id === u.id || (isPayroll(u) && a.user_id !== u.id))) throw new HttpError(404, 'Záznam neexistuje.');
    if (!kind.needs_doc && kind.rule !== 'payroll') throw bad('K tomuto druhu neprítomnosti sa doklad neprikladá.');
    if (!ACTIVE.includes(a.status)) throw bad('Záznam už neplatí.');
    if (q('SELECT COUNT(*) c FROM att_absence_docs WHERE absence_id = ?').get(a.id).c >= DOC_MAX_PER_ABSENCE) throw bad(`K jednému záznamu sa dá priložiť najviac ${DOC_MAX_PER_ABSENCE} dokladov.`);
    if (!uploadLimiter.hit(`u${u.id}`).allowed) throw new HttpError(429, 'Za hodinu môžete nahrať najviac 30 súborov.');
    const filename = sec.cleanText(ctx.url.searchParams.get('filename'), 150).replace(/[/\\]/g, '_');
    if (!DOC_TYPES.includes(filename.split('.').pop().toLowerCase())) throw bad('Doklad nahrajte ako PDF, JPG alebo PNG.');
    const raw = await readBody(ctx.req, DOC_MAX_BYTES);
    const { ext, mime } = checkUpload(filename, raw);
    const buf = imgclean.clean(raw, ext); // GPS and device data out of photos
    const id = crypto.randomUUID(); const stored = `${id}.rkf`;
    fs.mkdirSync(docsDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(docPath(stored), encrypt(buf, key()), { mode: 0o600, flag: 'wx' });
    const hash = sec.sha256(buf);
    try {
      inTransaction(() => {
        q('INSERT INTO att_absence_docs (id, absence_id, filename, stored_name, mime, size, sha256, uploaded_by) VALUES (?,?,?,?,?,?,?,?)').run(id, a.id, filename, stored, mime, buf.length, hash, u.id);
        ledger.append({ actor: u, action: 'absence.doc_add', entity: 'absence', entityId: a.id, summary: `Priložený doklad k neprítomnosti ${rangeText(a)} – ${userName(a.user_id)}`, dataHash: hash });
      });
    } catch (e) { fs.rmSync(docPath(stored), { force: true }); throw e; }
    audit(u.id, 'attendance.doc_add', `#${a.id} ${id}`);
    json(ctx.res, 201, { doc: { id, filename, size: buf.length } });
  });

  route('GET', '/api/absences/docs/:id', (ctx) => {
    const u = staff(ctx);
    const d = q('SELECT * FROM att_absence_docs WHERE id = ?').get(String(ctx.params.id));
    const a = d && getAbsence(d.absence_id);
    if (!a || !canSeeDocs(u, a)) throw new HttpError(404, 'Doklad neexistuje.');
    let buf;
    try { buf = decrypt(fs.readFileSync(docPath(d.stored_name)), key()); } catch { buf = null; }
    if (!buf || sec.sha256(buf) !== d.sha256) {
      audit(null, 'integrity.violation', `attendance doc ${d.id}`);
      throw new HttpError(500, 'Doklad sa nepodarilo overiť. Obnovte ho zo zálohy (potrebný je aj kľúč na šifrovanie dokladov).');
    }
    audit(u.id, 'attendance.doc_read', `#${a.id} ${d.id}`);
    ctx.res.writeHead(200, {
      'Content-Type': d.mime, 'Content-Length': buf.length, 'Cache-Control': 'private, no-store',
      'Content-Disposition': `attachment; filename="${d.filename.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(d.filename)}`,
    });
    ctx.res.end(buf);
  });

  route('DELETE', '/api/absences/docs/:id', (ctx) => {
    const u = staff(ctx);
    const d = q('SELECT * FROM att_absence_docs WHERE id = ?').get(String(ctx.params.id));
    const a = d && getAbsence(d.absence_id);
    if (!a || !(d.uploaded_by === u.id || (isPayroll(u) && a.user_id !== u.id))) throw new HttpError(404, 'Doklad neexistuje.');
    inTransaction(() => {
      q('DELETE FROM att_absence_docs WHERE id = ?').run(d.id);
      ledger.append({ actor: u, action: 'absence.doc_remove', entity: 'absence', entityId: a.id, summary: `Odstránený doklad k neprítomnosti ${rangeText(a)} – ${userName(a.user_id)}`, dataHash: d.sha256 });
    });
    fs.rmSync(docPath(d.stored_name), { force: true });
    audit(u.id, 'attendance.doc_remove', `#${a.id} ${d.id}`);
    json(ctx.res, 200, { ok: true });
  });

  // ---- retention: documents 5 years, entries like the other attendance records (att_retention_years)
  const retentionYears = () => Math.min(Math.max(Number(getSettings().att_retention_years) || RETENTION.min, RETENTION.min), RETENTION.max);
  function cleanup() {
    const year = Number(today().slice(0, 4));
    const docsUntil = `${year - DOC_RETENTION_YEARS - 1}-12-31`;
    const rowsUntil = `${year - retentionYears() - 1}-12-31`;
    const old = q('SELECT d.id, d.stored_name FROM att_absence_docs d JOIN att_absences a ON a.id = d.absence_id WHERE a.date_to <= ? OR a.date_to <= ?').all(docsUntil, rowsUntil);
    const removed = inTransaction(() => {
      for (const d of old) q('DELETE FROM att_absence_docs WHERE id = ?').run(d.id);
      const rows = q('DELETE FROM att_absences WHERE date_to <= ?').run(rowsUntil).changes;
      const vac = q('DELETE FROM att_vacation WHERE year <= ?').run(year - retentionYears() - 1).changes;
      return rows + vac;
    });
    for (const d of old) fs.rmSync(docPath(d.stored_name), { force: true });
    if (old.length || removed) audit(null, 'attendance.absence_retention', `doklady: ${old.length}, záznamy: ${removed}`);
  }
  cleanup();
  setInterval(cleanup, 6 * 60 * 60 * 1000).unref();

  // ---- stage B2: personal departures from the kiosk (called inside the kiosk's transaction)
  const kiosk = {
    /**
     * A personal or business departure at `minute`: an entry in hours until the end of the scheduled day. Returns its id, or null
     * when the day has no working time left or another absence already covers that time (PO default of 2026-12-31).
     */
    departure(userId, departure, date, minute) {
      const kind = departure && kindOf(departure.kind_id);
      const trip = departure?.event === 'trip_out';
      const plan = attendance.dayPlan(userId, date);
      if (!kind || !plan || minute >= plan.end || !isWorkDay(userId, date)) return null;
      const p = { date_from: date, date_to: date, part: 'hours', start_min: minute, end_min: plan.end };
      const clash = q(`SELECT * FROM att_absences WHERE user_id = ? AND status IN ${ACTIVE_SQL} AND date_from <= ? AND date_to >= ?`).all(userId, date, date).find((a) => overlaps(a, p));
      if (clash) return null;
      const status = !trip && kind.rule === 'approve' ? 'requested' : 'reported';
      const id = Number(q(`INSERT INTO att_absences (user_id, kind_id, date_from, date_to, part, start_min, end_min, days, note, status, created_by)
        VALUES (?,?,?,?, 'hours', ?,?, 0, 'Z kiosku', ?, ?)`).run(userId, kind.id, date, date, minute, plan.end, status, userId).lastInsertRowid);
      const row = getAbsence(id);
      log({ id: userId, name: userName(userId) }, status === 'reported' ? 'absence.report' : 'absence.request', row, trip ? 'Služobný odchod z kiosku' : 'Osobný odchod z kiosku');
      if (trip) return id; // nothing to decide, so nobody is notified
      const others = approverIds().filter((x) => x !== userId);
      setImmediate(() => tell(others, status === 'reported' ? 'Oznámená neprítomnosť' : 'Osobný odchod z kiosku', `${userName(userId)}: ${rangeText(row)}`));
      return id;
    },
    /** The return the same day: the entry ends at the return (or disappears when nobody was away). */
    back(absenceId, minute) {
      const a = q('SELECT * FROM att_absences WHERE id = ?').get(absenceId);
      if (!a || !ACTIVE.includes(a.status) || a.part !== 'hours' || minute >= a.end_min) return;
      const actor = { id: a.user_id, name: userName(a.user_id) };
      if (minute <= a.start_min) {
        q("UPDATE att_absences SET status = 'withdrawn' WHERE id = ?").run(a.id);
        log(actor, 'absence.withdraw', a, 'Osobný odchod zrušený návratom');
        return;
      }
      q('UPDATE att_absences SET end_min = ? WHERE id = ?').run(minute, a.id);
      log(actor, 'absence.kiosk_back', getAbsence(a.id), 'Návrat z osobného odchodu');
    },
    /** The end of a business departure the same day: the records from the kiosk cover that time, so the entry goes away. */
    tripEnded(absenceId) {
      const a = q('SELECT * FROM att_absences WHERE id = ?').get(absenceId);
      if (!a || !ACTIVE.includes(a.status)) return;
      q("UPDATE att_absences SET status = 'withdrawn' WHERE id = ?").run(a.id);
      log({ id: a.user_id, name: userName(a.user_id) }, 'absence.withdraw', a, 'Služobný odchod ukončený na kiosku');
    },
  };

  return {
    kiosk,
    /** Data of one person for the GDPR export (art. 15): entries, vacation entitlement and document names. */
    exportFor: (userId) => ({
      absences: q(`SELECT a.id, k.name kind, a.date_from, a.date_to, a.part, a.start_min, a.end_min, a.days, a.note, a.epn, a.status, a.decision_note, a.created_at
        FROM att_absences a JOIN att_time_kinds k ON k.id = a.kind_id WHERE a.user_id = ? ORDER BY a.date_from`).all(userId)
        .map(({ start_min: s, end_min: e, ...a }) => ({ ...a, start: s == null ? null : hhmm(s), end: e == null ? null : hhmm(e), status: STATUS[a.status] })),
      vacation: q('SELECT year, entitled_days, carried_days, set_at FROM att_vacation WHERE user_id = ? ORDER BY year').all(userId),
      documents: q('SELECT d.absence_id, d.filename, d.size, d.created_at FROM att_absence_docs d JOIN att_absences a ON a.id = d.absence_id WHERE a.user_id = ? ORDER BY d.created_at').all(userId),
    }),
  };
};

module.exports.helpers = { spanOf, overlaps, rangeText, encrypt, decrypt, ACTIVE };
