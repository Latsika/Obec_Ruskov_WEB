'use strict';
/**
 * Employee attendance, stage D: the monthly report, overtime and the month closing (PO decisions of 2026-12-21).
 * - Fund of working time = the minutes of the employee's schedule on the working days of the month, holidays excluded.
 *   When the scheduled week differs from the weekly working time entered for the employee, the report says so.
 * - A day: worked time from the kiosk (lunch deducted by the schedule) plus absences that count as work (business trip,
 *   work from home). Other absences (vacation, doctor, PN…) lower what the day expects. Worked time over the expected
 *   time by 15 minutes or more, rounded down to 15 minutes, and all work on a day without a schedule, is a candidate
 *   for overtime. Overtime exists only once the mayor, the deputy mayor or a delegated person approves it (all, part
 *   or none, with a reason); the decision is bound to the time computed that day, a later change asks for a new one.
 * - Missing time (less than expected without a recorded absence) is only shown; the month cannot be closed until an
 *   approver explains every such day (adds an absence or a record, or confirms it with a note). Nothing is deducted
 *   or carried over automatically.
 * - Meal: one ticket or allowance (by the employee's choice) for a day with more than 4 hours worked; a whole-day
 *   business trip from the absence plan gives none (travel allowances apply instead), nor does a day that ends with a
 *   personal departure from the kiosk after less than 4 hours of work (stage B2, PO decision of 2026-12-31).
 * - Overtime balance by months: time off in lieu and payouts use the oldest overtime first; payroll is warned about
 *   overtime older than 4 months that is still not compensated (§ 121 of the Labour Code). Nothing is paid out by itself.
 * - Closing: the employee confirms the month from the first day of the next month, the mayor or the deputy mayor
 *   approves it (the report is frozen and its hash goes to the attendance ledger) or returns it. A closed month is
 *   locked (lib/attendance.js assertOpen); only the mayor or the deputy mayor reopens it, with a reason.
 *   Reminders: to employees on the 2nd working day, to the leadership on the 4th working day.
 *   An employee who cannot confirm (absent today, or the 4th working day of the next month has passed) is confirmed for by
 *   the mayor, the deputy mayor or the payroll person, with a reason; that month is then approved by someone else from the
 *   leadership, except the mayor, who may approve a month he confirmed (PO decision of 2026-12-21).
 * - Output: the report on screen and for printing (Save as PDF in the browser), CSV (UTF-8, semicolon) with the
 *   kinds of time as words; codes for DINES follow in stage E.
 */
const crypto = require('node:crypto');
const { nowLocal, addDays, hhmm } = require('./time');
const { replayDay, workedMinutes, shortPersonalDay } = require('./attendance-kiosk').helpers;

const STEP = 15; // overtime and missing time are counted in quarter hours
const MEAL_MIN = 240; // more than 4 hours
const NV_WARN_MONTHS = 4;
const RETENTION = { min: 5, max: 10 };
const STATUS = { open: 'otvorený', confirmed: 'potvrdený zamestnancom', approved: 'schválený' };
const COUNTED = "('approved','reported','cancel_requested','informative')";
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); };
const addMonths = (m, n) => { const [y, mo] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mo - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const monthSk = (m) => `${Number(m.slice(5))}/${m.slice(0, 4)}`;
const dateSk = (d) => `${Number(d.slice(8, 10))}. ${Number(d.slice(5, 7))}.`;
const dayMinutes = (p) => (p ? p.end - p.start - (p.lunch_start == null ? 0 : p.lunch_end - p.lunch_start) : 0);
const overlap = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c));
/** Hours as text with a decimal comma: 450 → "7,5". */
const hours = (min) => String(Math.round((min / 60) * 100) / 100).replace('.', ',');
const csvCell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(,\d+)?$/.test(s)) s = "'" + s; // Excel must not run a formula
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

module.exports = function register({ route, need, json, HttpError, readJson, db, audit, sec, ledger, notify, attendance, getSettings }) {
  const q = (sql) => db.prepare(sql);
  const today = () => nowLocal().date;
  const bad = (msg) => new HttpError(400, msg);
  const inTransaction = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

  // ---- who may do what
  const isLeader = (u) => u.role === 'mayor' || (u.role === 'deputy' && u.deputyMayor);
  const hasScope = (u, scope) => u.role === 'employee' && !!q('SELECT 1 FROM att_delegates WHERE user_id = ? AND scope = ?').get(u.id, scope);
  const canDecideOvertime = (u) => isLeader(u) || hasScope(u, 'approve') || hasScope(u, 'payroll');
  const canExplain = (u) => isLeader(u) || hasScope(u, 'approve');
  const canPayout = (u) => isLeader(u) || hasScope(u, 'payroll');
  const staff = (ctx) => {
    const u = need(ctx, 'admin', 'mayor', 'deputy', 'employee');
    if (u.role === 'deputy' && !u.deputyMayor) throw new HttpError(403, 'Na túto akciu nemáte oprávnenie.');
    return u;
  };
  const reader = (ctx) => {
    const u = staff(ctx);
    if (!isLeader(u) && !attendance.canReadAll(u)) throw new HttpError(403, 'Výkazy všetkých vidí starosta, zástupca starostu, poverená osoba a administrátor.');
    return u;
  };
  const leader = (ctx) => { const u = staff(ctx); if (!isLeader(u)) throw new HttpError(403, 'Mesiac schvaľuje a otvára starosta alebo zástupca starostu.'); return u; };

  const employees = () => q("SELECT id, name FROM users WHERE role = 'employee' AND active = 1 AND pass_hash <> '!' ORDER BY name").all();
  const getEmployee = (id) => {
    const e = q("SELECT id, name FROM users WHERE id = ? AND role = 'employee' AND pass_hash <> '!'").get(Number(id));
    if (!e) throw new HttpError(404, 'Zamestnanec neexistuje.');
    return e;
  };
  const readMonth = (m) => { if (!MONTH_RE.test(String(m || ''))) throw bad('Neplatný mesiac.'); return m; };
  const readDate = (d) => { if (!DATE_RE.test(String(d || ''))) throw bad('Neplatný dátum.'); return d; };
  const leaderIds = () => q("SELECT id FROM users WHERE active = 1 AND pass_hash <> '!' AND (role = 'mayor' OR (role = 'deputy' AND deputy_mayor = 1))").all().map((r) => r.id);
  const tell = (ids, title, body) => { for (const id of ids) notify(id, null, title, body, { url: '/admin#attendance' }).catch(() => {}); };
  /** Days before the start of attendance records are not part of any report (no fund, nothing missing). */
  const startDate = () => (DATE_RE.test(getSettings().att_start_date || '') ? getSettings().att_start_date : '2000-01-01');
  const departureName = (key) => q('SELECT name FROM att_departures WHERE key = ?').get(key)?.name || null;
  const kindName = (code) => q('SELECT name FROM att_time_kinds WHERE code = ?').get(code)?.name || code;
  const monthRow = (userId, month) => q('SELECT * FROM att_months WHERE user_id = ? AND month = ?').get(userId, month) || { user_id: userId, month, status: 'open' };

  // ---- one day and one month
  /** Minutes of the plan an absence covers on a day (half a day = half the plan; hours = overlap with the plan). */
  function creditedMinutes(a, plan) {
    const planMin = dayMinutes(plan);
    if (!planMin) return 0;
    if (a.part === 'day') return planMin;
    if (a.part === 'am' || a.part === 'pm') return Math.round(planMin / 2);
    const lunch = plan.lunch_start == null ? 0 : overlap(a.start_min, a.end_min, plan.lunch_start, plan.lunch_end);
    return Math.max(0, overlap(a.start_min, a.end_min, plan.start, plan.end) - lunch);
  }

  /** The live report of one employee for one month (not the frozen copy of an approved month). */
  function computeMonth(userId, month) {
    const first = `${month}-01` < startDate() ? startDate() : `${month}-01`; const last = monthEnd(month); const now = today();
    const holidays = new Map(q('SELECT date, name FROM att_holidays WHERE date BETWEEN ? AND ?').all(first, last).map((r) => [r.date, r.name]));
    const punches = q('SELECT id, date, kind, reason, minute FROM att_punches WHERE user_id = ? AND date BETWEEN ? AND ? ORDER BY date, minute, id').all(userId, first, last);
    const absences = q(`SELECT a.*, k.name kind, k.work, k.no_meal, k.uses_overtime, k.vacation, k.needs_doc FROM att_absences a JOIN att_time_kinds k ON k.id = a.kind_id
      WHERE a.user_id = ? AND a.status IN ${COUNTED} AND a.date_from <= ? AND a.date_to >= ?`).all(userId, last, first);
    const decisions = new Map(q('SELECT * FROM att_overtime WHERE user_id = ? AND date BETWEEN ? AND ?').all(userId, first, last).map((r) => [r.date, r]));
    const notes = new Map(q('SELECT * FROM att_shortfalls WHERE user_id = ? AND date BETWEEN ? AND ?').all(userId, first, last).map((r) => [r.date, r]));
    const rates = q('SELECT * FROM att_meal_rates WHERE valid_from <= ? ORDER BY valid_from').all(last);
    const labels = { present: kindName('present'), holiday: kindName('holiday'), overtime: kindName('overtime'), paid: kindName('paid_overtime') };

    const days = []; const byKind = new Map();
    const addKind = (name, d, m) => { const k = byKind.get(name) || { kind: name, days: 0, minutes: 0 }; k.days += d; k.minutes += m; byKind.set(name, k); };
    let fund = 0; let worked = 0; let approvedOt = 0; let pendingOt = 0; let nvMin = 0; let vacationDays = 0;
    const meals = { listky: 0, prispevok: 0, cents: 0 };
    const blockers = [];
    for (let date = first; date <= last; date = addDays(date, 1)) {
      const holiday = holidays.get(date) || null;
      const rawPlan = attendance.dayPlan(userId, date);
      const plan = holiday ? null : rawPlan;
      const planMin = dayMinutes(plan);
      fund += planMin;
      const done = date < now;
      const events = punches.filter((p) => p.date === date);
      const replay = replayDay(events);
      const punchMin = replay.ok ? workedMinutes(events, plan || rawPlan, null) : 0;
      const items = []; let workAbs = 0; let excused = 0; let noMeal = replay.ok && shortPersonalDay(events);
      for (const a of absences.filter((x) => x.date_from <= date && x.date_to >= date)) {
        const m = creditedMinutes(a, plan);
        if (a.work) workAbs += m; else excused += m;
        if (a.no_meal && a.part === 'day') noMeal = true;
        if (a.uses_overtime) nvMin += m;
        const dayShare = plan ? (a.part === 'am' || a.part === 'pm' ? 0.5 : a.part === 'hours' ? 0 : 1) : 0;
        if (a.vacation) vacationDays += dayShare;
        if (plan || a.work) { items.push({ label: a.kind, minutes: m }); addKind(a.kind, dayShare, m); }
      }
      if (holiday && rawPlan) { items.push({ label: labels.holiday, minutes: dayMinutes(rawPlan) }); addKind(labels.holiday, 1, dayMinutes(rawPlan)); }
      if (punchMin) { items.unshift({ label: labels.present, minutes: punchMin }); addKind(labels.present, 1, punchMin); }
      const dayWorked = punchMin + workAbs;
      worked += dayWorked;
      const expected = Math.max(0, planMin - excused);
      const diff = dayWorked - expected;
      const day = { date, weekday: new Date(`${date}T12:00:00Z`).getUTCDay() || 7, holiday, plan: planMin, worked: dayWorked, items,
        events: events.map((e) => ({ kind: e.kind, reason: e.reason || null, label: e.reason ? departureName(e.reason) : null, time: hhmm(e.minute) })), invalid: !replay.ok, done };
      if (done && !replay.ok) blockers.push({ type: 'invalid', date, text: `${dateSk(date)}: záznamy z kiosku nesedia – treba ich opraviť.` });
      if (done && replay.ok) {
        const candidate = diff >= STEP ? Math.floor(diff / STEP) * STEP : 0;
        const dec = decisions.get(date);
        if (candidate) {
          day.overtime = { candidate, approved: dec && dec.candidate_min === candidate ? dec.approved_min : null, note: dec?.note || '', stale: !!dec && dec.candidate_min !== candidate };
          if (day.overtime.approved == null) { pendingOt += candidate; blockers.push({ type: 'overtime', date, text: `${dateSk(date)}: nadčas ${hours(candidate)} h čaká na rozhodnutie.` }); }
          else if (day.overtime.approved) { approvedOt += day.overtime.approved; items.push({ label: labels.overtime, minutes: day.overtime.approved }); addKind(labels.overtime, 0, day.overtime.approved); }
        } else if (dec) {
          day.overtime = { candidate: 0, approved: null, note: dec.note, stale: true };
          blockers.push({ type: 'overtime', date, text: `${dateSk(date)}: rozhodnutie o nadčase už nesedí s časom dňa – treba ho zrušiť.` });
        }
        const missing = -diff >= STEP ? -diff : 0;
        if (missing) {
          const n = notes.get(date);
          day.missing = { minutes: missing, note: n?.note || null };
          if (!n) blockers.push({ type: 'missing', date, text: `${dateSk(date)}: chýba ${hours(missing)} h bez zapísanej neprítomnosti – treba vysvetliť.` });
        }
        if (dayWorked > MEAL_MIN && !noMeal) {
          const terms = attendance.termsOn(userId, date);
          const rate = rates.filter((r) => r.valid_from <= date).at(-1);
          const meal = terms?.meal || 'listky';
          meals[meal]++;
          meals.cents += rate ? (meal === 'listky' ? rate.ticket_cents : rate.allowance_cents) : 0;
          day.meal = meal;
        }
      }
      days.push(day);
    }

    if (first > last) blockers.unshift({ type: 'month', text: `Dochádzka sa eviduje od ${dateSk(startDate())}${startDate().slice(0, 4)}; tento mesiac sa neuzatvára.` });
    else if (now <= last) blockers.unshift({ type: 'month', text: 'Mesiac ešte neskončil – potvrdiť sa dá od 1. dňa nasledujúceho mesiaca.' });
    for (const a of q(`SELECT a.date_from, a.date_to, k.name kind FROM att_absences a JOIN att_time_kinds k ON k.id = a.kind_id WHERE a.user_id = ? AND a.status IN ('requested','cancel_requested') AND a.date_from <= ? AND a.date_to >= ?`).all(userId, last, first)) {
      blockers.push({ type: 'request', text: `Nevybavená žiadosť: ${a.kind} ${dateSk(a.date_from)}${a.date_to !== a.date_from ? ` – ${dateSk(a.date_to)}` : ''}` });
    }
    for (const a of absences.filter((x) => x.needs_doc && !q('SELECT 1 FROM att_absence_docs WHERE absence_id = ?').get(x.id))) {
      blockers.push({ type: 'doc', text: `Chýba doklad: ${a.kind} ${dateSk(a.date_from)}` });
    }
    for (const c of q("SELECT date FROM att_corrections WHERE user_id = ? AND status IN ('requested','pending') AND date BETWEEN ? AND ?").all(userId, first, last)) {
      blockers.push({ type: 'correction', date: c.date, text: `${dateSk(c.date)}: doplnený záznam dochádzky čaká na vybavenie.` });
    }

    const payouts = q('SELECT id, minutes, note, created_at, created_by FROM att_overtime_payouts WHERE user_id = ? AND month = ? ORDER BY id').all(userId, month);
    const paid = payouts.reduce((s, p) => s + p.minutes, 0);
    if (paid) addKind(labels.paid, 0, paid);
    const terms = attendance.termsOn(userId, last);
    const weekSchedule = attendance.scheduleWeekMinutes(userId, last);
    const year = month.slice(0, 4);
    const vac = q('SELECT entitled_days, carried_days FROM att_vacation WHERE user_id = ? AND year = ?').get(userId, Number(year));
    const vacUsedYear = q(`SELECT COALESCE(SUM(a.days), 0) s FROM att_absences a JOIN att_time_kinds k ON k.id = a.kind_id
      WHERE a.user_id = ? AND k.vacation = 1 AND a.status IN ('approved','cancel_requested','informative') AND substr(a.date_from, 1, 4) = ?`).get(userId, year).s;
    const bal = overtimeBalance(userId, month);
    return {
      user_id: userId, name: q('SELECT name FROM users WHERE id = ?').get(userId)?.name, month, counted_from: first,
      summary: {
        fund, worked, difference: worked - fund, overtime_approved: approvedOt, overtime_pending: pendingOt, nv_used: nvMin, paid_out: paid,
        overtime_balance: bal.balance, meals, vacation_days: vacationDays,
        vacation_left: vac ? vac.entitled_days + vac.carried_days - vacUsedYear : null,
        weekly_minutes: terms?.weekly_minutes ?? null, schedule_week_minutes: weekSchedule,
        week_mismatch: !!terms && terms.weekly_minutes !== weekSchedule,
      },
      kinds: [...byKind.values()].map((k) => ({ ...k, hours: hours(k.minutes) })),
      days, blockers, payouts: payouts.map((p) => ({ ...p, hours: hours(p.minutes) })), overtime_old: bal.old,
    };
  }

  /**
   * Overtime balance at the end of a month (approved overtime − time off in lieu − payouts) and overtime still not
   * compensated more than 4 months after its month (oldest first). Time off and payouts use the oldest overtime first.
   */
  function overtimeBalance(userId, untilMonth = today().slice(0, 7)) {
    const until = monthEnd(untilMonth);
    const credits = q('SELECT date, approved_min m FROM att_overtime WHERE user_id = ? AND approved_min > 0 AND date <= ? ORDER BY date').all(userId, until)
      .map((r) => ({ month: r.date.slice(0, 7), left: r.m }));
    const debits = [];
    for (const a of q(`SELECT a.* FROM att_absences a JOIN att_time_kinds k ON k.id = a.kind_id WHERE a.user_id = ? AND k.uses_overtime = 1
      AND a.status IN ('approved','cancel_requested') AND a.date_from <= ? ORDER BY a.date_from`).all(userId, until)) {
      for (let d = a.date_from; d <= a.date_to && d <= until; d = addDays(d, 1)) {
        if (q('SELECT 1 FROM att_holidays WHERE date = ?').get(d)) continue;
        const m = creditedMinutes(a, attendance.dayPlan(userId, d)); if (m) debits.push({ date: d, m });
      }
    }
    for (const p of q('SELECT month, minutes m, created_at FROM att_overtime_payouts WHERE user_id = ? AND month <= ?').all(userId, untilMonth)) debits.push({ date: p.created_at.slice(0, 10), m: p.m });
    debits.sort((a, b) => (a.date < b.date ? -1 : 1));
    let owed = 0; // time off taken before there was overtime for it
    for (const d of debits) {
      let m = d.m;
      for (const c of credits) { if (!m) break; const take = Math.min(c.left, m); c.left -= take; m -= take; }
      owed += m;
    }
    const left = credits.reduce((s, c) => s + c.left, 0);
    const warnBefore = addMonths(today().slice(0, 7), -NV_WARN_MONTHS); // overtime of this month or older is over 4 months old
    const old = new Map();
    for (const c of credits) if (c.left && c.month < warnBefore) old.set(c.month, (old.get(c.month) || 0) + c.left);
    return { balance: left - owed, old: [...old.entries()].map(([month, minutes]) => ({ month, minutes, hours: hours(minutes) })) };
  }

  /** The report to show: the frozen copy of an approved month, otherwise computed now. */
  function report(userId, month) {
    const row = monthRow(userId, month);
    const r = row.status === 'approved' && row.snapshot ? { ...JSON.parse(row.snapshot), frozen: true } : computeMonth(userId, month);
    const onBehalf = !!row.confirmed_by && row.confirmed_by !== userId;
    return { ...r, status: row.status, status_label: STATUS[row.status], confirmed_at: row.confirmed_at || null, approved_at: row.approved_at || null,
      confirmed_for: onBehalf ? { by: userName(row.confirmed_by), by_id: row.confirmed_by, note: row.confirm_note } : null,
      approved_by: row.approved_by ? q('SELECT name FROM users WHERE id = ?').get(row.approved_by)?.name : null, note: row.note || '' };
  }
  const blocking = (r) => (r.frozen ? [] : r.blockers);
  const setMonth = (userId, month, fields) => {
    const cols = Object.keys(fields);
    q(`INSERT INTO att_months (user_id, month, ${cols.join(', ')}) VALUES (?, ?, ${cols.map(() => '?').join(', ')})
      ON CONFLICT (user_id, month) DO UPDATE SET ${cols.map((c) => `${c} = excluded.${c}`).join(', ')}`).run(userId, month, ...cols.map((c) => fields[c]));
  };
  const userName = (id) => q('SELECT name FROM users WHERE id = ?').get(id)?.name || '—';

  // ---- the employee's own month
  route('GET', '/api/attendance/months/mine', (ctx) => {
    const u = need(ctx, 'employee');
    const month = ctx.url.searchParams.get('month') || addMonths(today().slice(0, 7), -1);
    json(ctx.res, 200, { report: report(u.id, readMonth(month)) });
  });

  route('POST', '/api/attendance/months/mine/confirm', async (ctx) => {
    const u = need(ctx, 'employee');
    const month = readMonth((await readJson(ctx.req)).month);
    const row = monthRow(u.id, month);
    if (row.status !== 'open') throw bad('Mesiac už je potvrdený.');
    const r = computeMonth(u.id, month);
    const blockers = blocking(r);
    if (blockers.length) throw bad(`Mesiac sa zatiaľ nedá potvrdiť: ${blockers.slice(0, 3).map((b) => b.text).join(' ')}${blockers.length > 3 ? ` (a ďalšie: ${blockers.length - 3})` : ''}`);
    inTransaction(() => {
      setMonth(u.id, month, { status: 'confirmed', confirmed_at: new Date().toISOString(), confirmed_by: u.id, confirm_note: '', note: '' });
      ledger.append({ actor: u, action: 'month.confirm', entity: 'month', entityId: `${u.id}-${month}`, summary: `Potvrdený mesačný výkaz ${monthSk(month)} – ${u.name}`, dataHash: sha(JSON.stringify(r)) });
    });
    tell(leaderIds(), 'Mesačný výkaz na schválenie', `${u.name} potvrdil(a) výkaz za ${monthSk(month)}.`);
    audit(u.id, 'attendance.month_confirm', month);
    json(ctx.res, 200, { report: report(u.id, month) });
  });

  // ---- leadership, delegated persons and the admin
  route('GET', '/api/attendance/months', (ctx) => {
    const u = reader(ctx);
    const month = readMonth(ctx.url.searchParams.get('month') || addMonths(today().slice(0, 7), -1));
    const people = employees().map((e) => {
      const r = report(e.id, month);
      return { user_id: e.id, name: e.name, status: r.status, status_label: r.status_label, summary: r.summary, blockers: blocking(r).length, overtime_old: r.overtime_old };
    });
    json(ctx.res, 200, { month, start_date: startDate(), can_set_start: u.role === 'admin', people, can_approve: isLeader(u), can_decide: canDecideOvertime(u), can_explain: canExplain(u), can_payout: canPayout(u) });
  });

  route('GET', '/api/attendance/months/:userId/:month', (ctx) => {
    const u = staff(ctx);
    const e = getEmployee(ctx.params.userId);
    if (e.id !== u.id && !isLeader(u) && !attendance.canReadAll(u)) throw new HttpError(403, 'Cudzí výkaz nevidíte.');
    json(ctx.res, 200, { report: report(e.id, readMonth(ctx.params.month)), self: e.id === u.id,
      can_approve: isLeader(u), can_confirm_for: canPayout(u) && e.id !== u.id, can_decide: canDecideOvertime(u) && e.id !== u.id, can_explain: canExplain(u) && e.id !== u.id, can_payout: canPayout(u) && e.id !== u.id });
  });

  /** Overtime of one day: approve all (minutes = candidate), part, or none (0). A reason is needed unless all is approved. */
  route('POST', '/api/attendance/overtime/:userId/:date', async (ctx) => {
    const u = staff(ctx);
    if (!canDecideOvertime(u)) throw new HttpError(403, 'O nadčase rozhoduje starosta, zástupca starostu alebo poverená osoba.');
    const e = getEmployee(ctx.params.userId);
    if (e.id === u.id) throw new HttpError(403, 'O vlastnom nadčase rozhoduje iná osoba.');
    const date = readDate(ctx.params.date);
    attendance.assertOpen(e.id, date);
    const b = await readJson(ctx.req);
    const day = computeMonth(e.id, date.slice(0, 7)).days.find((d) => d.date === date);
    const candidate = day?.overtime?.candidate || 0;
    const note = sec.cleanText(b.note, 300);
    if (!candidate) {
      if (!q('SELECT 1 FROM att_overtime WHERE user_id = ? AND date = ?').get(e.id, date)) throw bad('V tento deň nie je čas na schválenie ako nadčas.');
      inTransaction(() => {
        q('DELETE FROM att_overtime WHERE user_id = ? AND date = ?').run(e.id, date);
        ledger.append({ actor: u, action: 'overtime.clear', entity: 'overtime', entityId: `${e.id}-${date}`, summary: `Zrušené rozhodnutie o nadčase ${dateSk(date)}${date.slice(0, 4)} (čas dňa sa zmenil) – ${e.name}` });
      });
      return json(ctx.res, 200, { report: report(e.id, date.slice(0, 7)) });
    }
    const minutes = b.minutes == null ? candidate : Number(b.minutes);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > candidate || minutes % STEP) throw bad(`Schváliť sa dá 0 až ${hours(candidate)} h po štvrťhodinách.`);
    if (minutes < candidate && note.length < 3) throw bad('Pri čiastočnom schválení alebo zamietnutí uveďte dôvod.');
    inTransaction(() => {
      q(`INSERT INTO att_overtime (user_id, date, candidate_min, approved_min, note, decided_by, decided_at) VALUES (?,?,?,?,?,?, datetime('now'))
        ON CONFLICT (user_id, date) DO UPDATE SET candidate_min = excluded.candidate_min, approved_min = excluded.approved_min, note = excluded.note, decided_by = excluded.decided_by, decided_at = excluded.decided_at`)
        .run(e.id, date, candidate, minutes, note, u.id);
      ledger.append({ actor: u, action: 'overtime.decide', entity: 'overtime', entityId: `${e.id}-${date}`, dataHash: sha(note),
        summary: `Nadčas ${dateSk(date)}${date.slice(0, 4)}: schválené ${hours(minutes)} h z ${hours(candidate)} h – ${e.name}` });
    });
    tell([e.id], minutes ? 'Rozhodnutie o nadčase' : 'Nadčas nebol schválený', `${dateSk(date)}${date.slice(0, 4)}: schválené ${hours(minutes)} h z ${hours(candidate)} h – ${u.name}${note ? `: ${note}` : ''}`);
    audit(u.id, 'attendance.overtime', `${e.name} ${date} ${minutes}/${candidate}`);
    json(ctx.res, 200, { report: report(e.id, date.slice(0, 7)) });
  });

  /** Missing time on a day explained by an approver (when no absence or record should be added). */
  route('POST', '/api/attendance/shortfalls/:userId/:date', async (ctx) => {
    const u = staff(ctx);
    if (!canExplain(u)) throw new HttpError(403, 'Chýbajúci čas vysvetľuje starosta, zástupca starostu alebo osoba poverená schvaľovaním.');
    const e = getEmployee(ctx.params.userId);
    if (e.id === u.id) throw new HttpError(403, 'Vlastný chýbajúci čas vysvetľuje iná osoba.');
    const date = readDate(ctx.params.date);
    attendance.assertOpen(e.id, date);
    const note = sec.cleanText((await readJson(ctx.req)).note, 300);
    if (note.length < 3) throw bad('Napíšte, prečo čas chýba (napr. dohodnutý skorší odchod, nahradí sa).');
    if (!computeMonth(e.id, date.slice(0, 7)).days.find((d) => d.date === date)?.missing) throw bad('V tento deň čas nechýba.');
    inTransaction(() => {
      q(`INSERT INTO att_shortfalls (user_id, date, note, created_by) VALUES (?,?,?,?)
        ON CONFLICT (user_id, date) DO UPDATE SET note = excluded.note, created_by = excluded.created_by, created_at = datetime('now')`).run(e.id, date, note, u.id);
      ledger.append({ actor: u, action: 'shortfall.explain', entity: 'shortfall', entityId: `${e.id}-${date}`, dataHash: sha(note), summary: `Vysvetlený chýbajúci čas ${dateSk(date)}${date.slice(0, 4)} – ${e.name}` });
    });
    audit(u.id, 'attendance.shortfall', `${e.name} ${date}`);
    json(ctx.res, 200, { report: report(e.id, date.slice(0, 7)) });
  });

  /** Payout of overtime for payroll: only the leadership or the payroll person, never more than the balance. */
  route('POST', '/api/attendance/payouts', async (ctx) => {
    const u = staff(ctx);
    if (!canPayout(u)) throw new HttpError(403, 'Preplatenie nadčasu zadáva iba starosta, zástupca starostu alebo osoba poverená mzdovou agendou.');
    const b = await readJson(ctx.req);
    const e = getEmployee(b.user_id);
    if (e.id === u.id) throw new HttpError(403, 'Vlastný nadčas preplatí iná osoba.');
    const month = readMonth(b.month);
    if (month > today().slice(0, 7)) throw bad('Preplatiť sa dá v aktuálnom alebo minulom mesiaci.');
    attendance.assertOpen(e.id, `${month}-01`);
    const minutes = Math.round(Number(String(b.hours ?? '').replace(',', '.')) * 60);
    if (!Number.isInteger(minutes) || minutes <= 0 || minutes % STEP) throw bad('Zadajte počet hodín po štvrťhodinách (napr. 4 alebo 2,25).');
    const balance = overtimeBalance(e.id, today().slice(0, 7)).balance;
    if (minutes > balance) throw bad(`Zostatok nadčasov je iba ${hours(Math.max(0, balance))} h.`);
    const note = sec.cleanText(b.note, 300);
    inTransaction(() => {
      const id = Number(q('INSERT INTO att_overtime_payouts (user_id, month, minutes, note, created_by) VALUES (?,?,?,?,?)').run(e.id, month, minutes, note, u.id).lastInsertRowid);
      ledger.append({ actor: u, action: 'overtime.payout', entity: 'payout', entityId: id, dataHash: sha(note), summary: `Preplatený nadčas ${hours(minutes)} h vo výplate za ${monthSk(month)} – ${e.name}` });
    });
    tell([e.id], 'Preplatený nadčas', `${hours(minutes)} h vo výplate za ${monthSk(month)} – zadal(a) ${u.name}.`);
    audit(u.id, 'attendance.payout', `${e.name} ${month} ${minutes}`);
    json(ctx.res, 201, { report: report(e.id, month) });
  });

  /** Is the employee absent today (PN, OČR, vacation…)? Then someone else may confirm the month for them. */
  const absentToday = (userId) => !!q("SELECT 1 FROM att_absences WHERE user_id = ? AND status IN ('approved','reported','cancel_requested') AND date_from <= ? AND date_to >= ?").get(userId, today(), today());
  /** The 4th working day of the month after the given one (the day the leadership is reminded). */
  function fourthWorkingDay(month) {
    let d = `${addMonths(month, 1)}-01`; let n = 0;
    for (;;) { const w = new Date(`${d}T12:00:00Z`).getUTCDay(); if (w !== 0 && w !== 6 && !q('SELECT 1 FROM att_holidays WHERE date = ?').get(d) && ++n === 4) return d; d = addDays(d, 1); }
  }

  route('POST', '/api/attendance/months/:userId/:month/confirm', async (ctx) => {
    const u = staff(ctx);
    if (!canPayout(u)) throw new HttpError(403, 'Za zamestnanca potvrdzuje mesiac iba starosta, zástupca starostu alebo osoba poverená mzdovou agendou.');
    const e = getEmployee(ctx.params.userId); const month = readMonth(ctx.params.month);
    if (e.id === u.id) throw bad('Vlastný mesiac potvrďte v časti Môj mesačný výkaz.');
    if (monthRow(e.id, month).status !== 'open') throw bad('Mesiac už je potvrdený.');
    if (!absentToday(e.id) && today() <= fourthWorkingDay(month)) throw bad(`Za zamestnanca sa dá potvrdiť, ak je neprítomný (PN, OČR, dovolenka…), alebo po ${dateSk(fourthWorkingDay(month))}${fourthWorkingDay(month).slice(0, 4)}, keď výkaz sám nepotvrdil.`);
    const note = sec.cleanText((await readJson(ctx.req)).note, 300);
    if (note.length < 3) throw bad('Uveďte dôvod, prečo mesiac potvrdzujete za zamestnanca (napr. PN od 3. 11.).');
    const r = computeMonth(e.id, month);
    const blockers = blocking(r);
    if (blockers.length) throw bad(`Mesiac sa zatiaľ nedá potvrdiť: ${blockers.slice(0, 3).map((b) => b.text).join(' ')}${blockers.length > 3 ? ` (a ďalšie: ${blockers.length - 3})` : ''}`);
    inTransaction(() => {
      setMonth(e.id, month, { status: 'confirmed', confirmed_at: new Date().toISOString(), confirmed_by: u.id, confirm_note: note, note: '' });
      ledger.append({ actor: u, action: 'month.confirm_for', entity: 'month', entityId: `${e.id}-${month}`, dataHash: sha(note), summary: `Mesačný výkaz ${monthSk(month)} potvrdený za zamestnanca – ${e.name} (potvrdil(a) ${u.name})` });
    });
    tell([e.id], 'Váš mesačný výkaz potvrdil niekto iný', `Výkaz za ${monthSk(month)} potvrdil(a) ${u.name}: ${note}. Ak s ním nesúhlasíte, obráťte sa na starostu.`);
    tell(leaderIds().filter((x) => x !== u.id), 'Mesačný výkaz na schválenie', `Výkaz ${e.name} za ${monthSk(month)} potvrdil(a) za zamestnanca ${u.name}.`);
    audit(u.id, 'attendance.month_confirm_for', `${e.name} ${month}`);
    json(ctx.res, 200, { report: report(e.id, month) });
  });

  route('POST', '/api/attendance/months/:userId/:month/approve', (ctx) => {
    const u = leader(ctx);
    const e = getEmployee(ctx.params.userId); const month = readMonth(ctx.params.month);
    const row = monthRow(e.id, month);
    if (row.status !== 'confirmed') throw bad('Schváliť sa dá iba mesiac, ktorý zamestnanec potvrdil.');
    if (row.confirmed_by === u.id && u.role !== 'mayor') throw new HttpError(403, 'Mesiac, ktorý ste potvrdili za zamestnanca, schváli starosta.');
    const r = computeMonth(e.id, month);
    if (blocking(r).length) throw bad(`Výkaz má nevyriešené body: ${blocking(r)[0].text}`);
    const snapshot = JSON.stringify(r); const hash = sha(snapshot);
    inTransaction(() => {
      setMonth(e.id, month, { status: 'approved', approved_by: u.id, approved_at: new Date().toISOString(), snapshot, snapshot_hash: hash });
      ledger.append({ actor: u, action: 'month.approve', entity: 'month', entityId: `${e.id}-${month}`, dataHash: hash, summary: `Schválený mesačný výkaz ${monthSk(month)} – ${e.name}` });
    });
    tell([e.id], 'Mesačný výkaz je schválený', `Výkaz za ${monthSk(month)} schválil(a) ${u.name}.`);
    audit(u.id, 'attendance.month_approve', `${e.name} ${month}`);
    json(ctx.res, 200, { report: report(e.id, month) });
  });

  /** Back to the employee before approval, or reopening an approved month; always with a reason. */
  for (const [path, from, action, title] of [['return', ['confirmed'], 'month.return', 'Mesačný výkaz bol vrátený'], ['reopen', ['confirmed', 'approved'], 'month.reopen', 'Mesačný výkaz je znova otvorený']]) {
    route('POST', `/api/attendance/months/:userId/:month/${path}`, async (ctx) => {
      const u = leader(ctx);
      const e = getEmployee(ctx.params.userId); const month = readMonth(ctx.params.month);
      const row = monthRow(e.id, month);
      if (!from.includes(row.status)) throw bad(path === 'return' ? 'Vrátiť sa dá iba potvrdený mesiac.' : 'Mesiac je otvorený.');
      const note = sec.cleanText((await readJson(ctx.req)).note, 300);
      if (note.length < 3) throw bad('Uveďte dôvod.');
      inTransaction(() => {
        setMonth(e.id, month, { status: 'open', confirmed_at: null, confirmed_by: null, confirm_note: '', approved_by: null, approved_at: null, snapshot: null, snapshot_hash: null, note });
        ledger.append({ actor: u, action, entity: 'month', entityId: `${e.id}-${month}`, dataHash: sha(note), summary: `${path === 'return' ? 'Vrátený' : 'Znova otvorený'} mesačný výkaz ${monthSk(month)} – ${e.name}` });
      });
      tell([e.id], title, `${monthSk(month)} – ${u.name}: ${note}`);
      audit(u.id, `attendance.month_${path}`, `${e.name} ${month}`);
      json(ctx.res, 200, { report: report(e.id, month) });
    });
  }

  route('PUT', '/api/attendance/start-date', async (ctx) => {
    const u = need(ctx, 'admin');
    const date = readDate((await readJson(ctx.req)).date);
    if (q("SELECT 1 FROM att_months WHERE status <> 'open' AND month || '-01' < ?").get(date)) throw bad('Pred týmto dátumom už sú uzavreté mesiace. Najprv ich treba znova otvoriť.');
    q("INSERT INTO settings (key, value) VALUES ('att_start_date', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(date);
    ledger.append({ actor: u, action: 'settings.start', entity: 'settings', entityId: 'att_start_date', summary: `Dochádzka sa eviduje od ${dateSk(date)}${date.slice(0, 4)}` });
    audit(u.id, 'attendance.start_date', date);
    json(ctx.res, 200, { start_date: date });
  });

  // ---- CSV for payroll: one row per employee (summary) or per employee and day (days)
  route('GET', '/api/attendance/months/export', (ctx) => {
    const u = reader(ctx);
    const month = readMonth(ctx.url.searchParams.get('month'));
    const type = ctx.url.searchParams.get('type') === 'days' ? 'days' : 'summary';
    const reports = employees().map((e) => report(e.id, month));
    let lines;
    if (type === 'summary') {
      lines = [['Zamestnanec', 'Mesiac', 'Stav výkazu', 'Fond (h)', 'Odpracované (h)', 'Rozdiel (h)', 'Nadčas schválený (h)', 'Nadčas čaká (h)', 'Čerpanie NV (h)', 'Preplatený nadčas (h)', 'Zostatok nadčasov (h)', 'Stravné lístky', 'Finančný príspevok (dni)', 'Stravné spolu (€)', 'Dovolenka v mesiaci (d)', 'Zostatok dovolenky (d)', 'Druhy času']];
      for (const r of reports) {
        const s = r.summary;
        lines.push([r.name, monthSk(month), r.status_label, hours(s.fund), hours(s.worked), hours(s.difference), hours(s.overtime_approved), hours(s.overtime_pending), hours(s.nv_used), hours(s.paid_out), hours(s.overtime_balance),
          s.meals.listky, s.meals.prispevok, (s.meals.cents / 100).toFixed(2).replace('.', ','), String(s.vacation_days).replace('.', ','), s.vacation_left == null ? '' : String(s.vacation_left).replace('.', ','),
          r.kinds.map((k) => `${k.kind}: ${k.days ? `${String(k.days).replace('.', ',')} d / ` : ''}${k.hours} h`).join(', ')]);
      }
    } else {
      lines = [['Zamestnanec', 'Dátum', 'Plán (h)', 'Odpracované (h)', 'Druh času', 'Hodiny', 'Príchody a odchody', 'Stravné']];
      for (const r of reports) {
        for (const d of r.days) {
          const ev = d.events.map((x) => `${x.kind}${x.reason ? `:${x.label || x.reason}` : ''} ${x.time}`).join(' ');
          const meal = d.meal === 'listky' ? 'lístok' : d.meal === 'prispevok' ? 'príspevok' : '';
          if (!d.items.length) { if (d.plan || ev) lines.push([r.name, d.date, hours(d.plan), hours(d.worked), '', '', ev, meal]); continue; }
          for (const it of d.items) lines.push([r.name, d.date, hours(d.plan), hours(d.worked), it.label, hours(it.minutes), ev, meal]);
        }
      }
    }
    audit(u.id, 'attendance.month_export', `${month} ${type}`);
    ctx.res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="dochadzka-${month}-${type === 'days' ? 'dni' : 'suhrn'}.csv"`, 'Cache-Control': 'no-store' });
    ctx.res.end('\uFEFF' + lines.map((l) => l.map(csvCell).join(';')).join('\r\n'));
  });

  // ---- reminders: employees on the 2nd working day, the leadership on the 4th
  function workingDayOfMonth(date) {
    let n = 0;
    for (let d = `${date.slice(0, 7)}-01`; d <= date; d = addDays(d, 1)) {
      const w = new Date(`${d}T12:00:00Z`).getUTCDay();
      if (w !== 0 && w !== 6 && !q('SELECT 1 FROM att_holidays WHERE date = ?').get(d)) n++;
    }
    return n;
  }
  function remind() {
    const now = today(); const prev = addMonths(now.slice(0, 7), -1);
    const nth = workingDayOfMonth(now);
    const sent = (() => { try { return JSON.parse(getSettings().att_month_reminders || '{}'); } catch { return {}; } })();
    const save = () => q("INSERT INTO settings (key, value) VALUES ('att_month_reminders', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(JSON.stringify(sent));
    if (monthEnd(prev) < startDate()) return;
    if (nth >= 2 && sent.employees !== prev) {
      const open = employees().filter((e) => monthRow(e.id, prev).status === 'open');
      tell(open.map((e) => e.id), 'Potvrďte mesačný výkaz', `Skontrolujte a potvrďte dochádzku za ${monthSk(prev)} (Dochádzka → Môj mesačný výkaz).`);
      sent.employees = prev; save();
    }
    if (nth >= 4 && sent.leaders !== prev) {
      const waiting = employees().filter((e) => monthRow(e.id, prev).status !== 'approved').length;
      if (waiting) tell(leaderIds(), 'Mesačné výkazy na schválenie', `Za ${monthSk(prev)} nie je schválených ${waiting} výkazov (Dochádzka → Mesačné výkazy).`);
      sent.leaders = prev; save();
    }
  }

  // ---- retention like the other attendance records (att_retention_years, whole calendar years)
  const retentionYears = () => Math.min(Math.max(Number(getSettings().att_retention_years) || RETENTION.min, RETENTION.min), RETENTION.max);
  function cleanup() {
    const lastYear = Number(today().slice(0, 4)) - retentionYears() - 1;
    const removed = inTransaction(() => q('DELETE FROM att_months WHERE month <= ?').run(`${lastYear}-12`).changes
      + q('DELETE FROM att_overtime WHERE date <= ?').run(`${lastYear}-12-31`).changes
      + q('DELETE FROM att_overtime_payouts WHERE month <= ?').run(`${lastYear}-12`).changes
      + q('DELETE FROM att_shortfalls WHERE date <= ?').run(`${lastYear}-12-31`).changes);
    if (removed) audit(null, 'attendance.month_retention', `zmazané záznamy do ${lastYear}: ${removed}`);
  }
  const tick = () => { try { remind(); cleanup(); } catch (e) { console.error('Dochádzka – výkazy:', e.message); } };
  tick();
  setInterval(tick, 60 * 60 * 1000).unref();

  return {
    /** Data of one employee for the GDPR export (art. 15). */
    exportFor: (userId) => ({
      months: q('SELECT month, status, confirmed_at, confirm_note, approved_at, note FROM att_months WHERE user_id = ? ORDER BY month').all(userId),
      overtime: q('SELECT date, candidate_min, approved_min, note, decided_at FROM att_overtime WHERE user_id = ? ORDER BY date').all(userId),
      payouts: q('SELECT month, minutes, note, created_at FROM att_overtime_payouts WHERE user_id = ? ORDER BY id').all(userId),
      missing_time_notes: q('SELECT date, note, created_at FROM att_shortfalls WHERE user_id = ? ORDER BY date').all(userId),
    }),
  };
};

module.exports.helpers = { monthEnd, addMonths, hours, csvCell };
