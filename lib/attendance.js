'use strict';
/**
 * Employee attendance (dochádzka), stage A: working calendars and settings.
 * - Attendance applies only to accounts with the role "employee"; the mayor and the deputy mayor have none (PO decision).
 * - Default calendar (att_schedules with user_id NULL) and an employee's own schedule are versioned by valid_from;
 *   the version in force on a date is the latest one with valid_from <= date. An employee's own schedule overrides
 *   the default one. A one-off exception (another time or a day off) overrides the schedule for one day.
 * - Weekly working time and the meal choice (tickets or allowance) are entered per employee, also versioned.
 * - Holidays (dni pracovného pokoja), kinds of time and meal rates are lists the admin keeps.
 * - A change cannot start before the first day of the current month (past months stay as they were);
 *   only versions that have not started yet can be removed.
 * - Who can do what: the admin edits all settings; the employee reads his own data; the mayor and the delegated
 *   persons read everything; only the mayor grants or revokes delegations ("Schvaľovanie", "Dochádzka – mzdy"),
 *   chosen as a department and then a person from it. Delegations are written to the attendance ledger.
 */
const { nowLocal, hhmm, toMin } = require('./time');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SCOPES = { approve: 'Schvaľovanie', payroll: 'Dochádzka – mzdy' };
const MEALS = { listky: 'stravné lístky', prispevok: 'finančný príspevok' };

const isDate = (s) => DATE_RE.test(String(s)) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;
const monthStart = (date) => `${date.slice(0, 7)}-01`;

/** Minutes worked in one day of a schedule (lunch is not counted). */
const dayMinutes = (d) => (d ? d.end - d.start - (d.lunch_start == null ? 0 : d.lunch_end - d.lunch_start) : 0);
const weekMinutes = (days) => Object.values(days).reduce((s, d) => s + dayMinutes(d), 0);

/** Validates one day {start, end, lunch_start?, lunch_end?} given as "HH:MM"; returns minutes or throws a Slovak message. */
function readDay(raw, label) {
  const start = toMin(raw?.start); const end = toMin(raw?.end);
  if (start == null || end == null) throw new Error(`${label}: zadajte začiatok a koniec v tvare HH:MM.`);
  if (end <= start) throw new Error(`${label}: koniec musí byť po začiatku.`);
  const hasLunch = raw.lunch_start || raw.lunch_end;
  if (!hasLunch) return { start, end, lunch_start: null, lunch_end: null };
  const ls = toMin(raw.lunch_start); const le = toMin(raw.lunch_end);
  if (ls == null || le == null) throw new Error(`${label}: zadajte začiatok aj koniec obeda v tvare HH:MM, alebo nechajte obed prázdny.`);
  if (le <= ls) throw new Error(`${label}: koniec obeda musí byť po jeho začiatku.`);
  if (ls < start || le > end) throw new Error(`${label}: obed musí byť v pracovnom čase.`);
  return { start, end, lunch_start: ls, lunch_end: le };
}

const DAY_NAMES = ['', 'Pondelok', 'Utorok', 'Streda', 'Štvrtok', 'Piatok', 'Sobota', 'Nedeľa'];
/** Validates a week {1..7: day | null}; at least one working day. */
function readWeek(raw) {
  const days = {};
  for (let w = 1; w <= 7; w++) {
    const d = raw?.[w] ?? raw?.[String(w)];
    if (d && (d.start || d.end)) days[w] = readDay(d, DAY_NAMES[w]);
  }
  if (!Object.keys(days).length) throw new Error('Rozvrh musí mať aspoň jeden pracovný deň.');
  return days;
}

const dayView = (d) => (d ? { start: hhmm(d.start), end: hhmm(d.end), lunch_start: d.lunch_start == null ? '' : hhmm(d.lunch_start), lunch_end: d.lunch_end == null ? '' : hhmm(d.lunch_end), minutes: dayMinutes(d) } : null);
const weekView = (days) => Object.fromEntries(Object.entries(days).map(([w, d]) => [w, dayView(d)]));

/** "37,5" or "37.5" hours → minutes; null when invalid. */
function hoursToMinutes(s) {
  const n = Number(String(s ?? '').trim().replace(',', '.'));
  if (!Number.isFinite(n) || n < 1 || n > 60) return null;
  return Math.round(n * 60);
}
/** "7,35" eur → cents; null when invalid. */
function eurosToCents(s) {
  const t = String(s ?? '').trim().replace(',', '.');
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

module.exports = function register({ route, need, json, HttpError, readJson, db, audit, sec, ledger }) {
  const q = (sql) => db.prepare(sql);
  const today = () => nowLocal().date;
  const bad = (msg) => new HttpError(400, msg);
  const tryRead = (fn) => { try { return fn(); } catch (e) { throw bad(e.message); } };

  const isDelegate = (userId) => !!q('SELECT 1 FROM att_delegates WHERE user_id = ?').get(userId);
  const canReadAll = (u) => u.role === 'admin' || u.role === 'mayor' || (u.role === 'employee' && isDelegate(u.id));

  const employees = () => q(`SELECT u.id, u.name, u.title, u.active,
      (SELECT GROUP_CONCAT(d.name, ', ') FROM user_departments ud JOIN departments d ON d.id = ud.department_id WHERE ud.user_id = u.id) departments
    FROM users u WHERE u.role = 'employee' AND u.pass_hash <> '!' ORDER BY u.active DESC, u.name`).all();
  const getEmployee = (id) => {
    const e = q("SELECT id, name, active FROM users WHERE id = ? AND role = 'employee'").get(Number(id));
    if (!e) throw new HttpError(404, 'Zamestnanec neexistuje.');
    return e;
  };

  // ---- schedules
  const parseSchedule = (r) => ({ id: r.id, user_id: r.user_id, valid_from: r.valid_from, days: JSON.parse(r.days) });
  const scheduleVersions = (userId) => q(`SELECT * FROM att_schedules WHERE ${userId == null ? 'user_id IS NULL' : 'user_id = ?'} ORDER BY valid_from`)
    .all(...(userId == null ? [] : [userId])).map(parseSchedule);
  const inForce = (versions, date) => versions.filter((v) => v.valid_from <= date).at(-1) || null;
  /** The schedule in force for an employee on a date: own version if any is in force, else the default calendar. */
  function scheduleOn(userId, date) {
    const own = inForce(scheduleVersions(userId), date);
    if (own) return { source: 'own', ...own };
    const def = inForce(scheduleVersions(null), date);
    return def ? { source: 'default', ...def } : null;
  }
  const scheduleView = (s) => s && ({ id: s.id, valid_from: s.valid_from, days: weekView(s.days), week_minutes: weekMinutes(s.days), ...(s.source ? { source: s.source } : {}) });

  // ---- terms (weekly working time, meal choice)
  const termsOf = (userId) => q('SELECT valid_from, weekly_minutes, meal FROM att_terms WHERE user_id = ? ORDER BY valid_from').all(userId);
  const exceptionsOf = (userId, from) => q('SELECT * FROM att_day_exceptions WHERE user_id = ? AND date >= ? ORDER BY date').all(userId, from)
    .map((x) => ({ date: x.date, reason: x.reason, off: x.start_min == null, ...(x.start_min == null ? {} : dayView({ start: x.start_min, end: x.end_min, lunch_start: x.lunch_start, lunch_end: x.lunch_end })) }));

  /** Overview of one employee for a date: terms, schedule and whether they match. */
  function employeeSummary(e, date) {
    const terms = inForce(termsOf(e.id), date);
    const s = scheduleOn(e.id, date);
    const week = s ? weekMinutes(s.days) : 0;
    return { ...e, terms, schedule_source: s?.source || null, schedule_week_minutes: week, mismatch: !!terms && !!s && terms.weekly_minutes !== week };
  }

  function employeeDetail(userId) {
    const date = today();
    return {
      terms: termsOf(userId),
      terms_now: inForce(termsOf(userId), date),
      schedule_now: scheduleView(scheduleOn(userId, date)),
      own_schedules: scheduleVersions(userId).map(scheduleView),
      exceptions: exceptionsOf(userId, monthStart(date)),
    };
  }

  const holidays = (from) => q('SELECT date, name FROM att_holidays WHERE date >= ? ORDER BY date').all(from);
  const kinds = () => q('SELECT id, name, sort, active, pay_code FROM att_time_kinds ORDER BY sort, name').all();
  const mealRates = () => q('SELECT valid_from, ticket_cents, allowance_cents FROM att_meal_rates ORDER BY valid_from').all();
  const delegates = () => q(`SELECT a.id, a.user_id, u.name, a.department_id, d.name department, a.scope, a.granted_at, g.name granted_by
    FROM att_delegates a JOIN users u ON u.id = a.user_id JOIN departments d ON d.id = a.department_id LEFT JOIN users g ON g.id = a.granted_by
    ORDER BY a.scope, u.name`).all().map((r) => ({ ...r, scope_label: SCOPES[r.scope] }));

  /** A change may start on the first day of the current month at the earliest. */
  const checkValidFrom = (date) => {
    if (!isDate(date)) throw bad('Zadajte dátum platnosti.');
    if (date < monthStart(today())) throw bad('Zmena nemôže platiť spätne pred začiatkom aktuálneho mesiaca.');
    return date;
  };
  const checkNotStarted = (date) => { if (date <= today()) throw bad('Odstrániť sa dá iba zmena, ktorá ešte nezačala platiť.'); };

  // ---- read
  route('GET', '/api/attendance/me', (ctx) => {
    const u = need(ctx, 'employee');
    const date = today();
    json(ctx.res, 200, {
      ...employeeDetail(u.id), holidays: holidays(`${date.slice(0, 4)}-01-01`), meals: MEALS,
      can_read_all: canReadAll(u), delegations: q('SELECT scope FROM att_delegates WHERE user_id = ?').all(u.id).map((r) => SCOPES[r.scope]),
    });
  });

  route('GET', '/api/attendance/overview', (ctx) => {
    const u = need(ctx, 'admin', 'mayor', 'employee');
    if (!canReadAll(u)) throw new HttpError(403, 'Dochádzku všetkých zamestnancov vidí starosta, poverená osoba a administrátor.');
    const date = today();
    const out = {
      date, can_edit: u.role === 'admin', can_delegate: u.role === 'mayor', meals: MEALS, scopes: SCOPES,
      default_schedules: scheduleVersions(null).map(scheduleView), default_now: scheduleView(inForce(scheduleVersions(null), date)),
      employees: employees().map((e) => employeeSummary(e, date)),
      holidays: holidays(`${date.slice(0, 4)}-01-01`), kinds: kinds(), meal_rates: mealRates(), delegates: delegates(),
    };
    if (u.role === 'mayor' || u.role === 'admin') {
      const chain = ledger.verifyChain();
      out.ledger = { entries: chain.rows.slice(-20).reverse().map(({ seq, ts, actor_name, summary }) => ({ seq, ts, actor_name, summary })), ok: chain.problems.length === 0, problems: chain.problems };
    }
    if (u.role === 'mayor') {
      out.departments = q('SELECT id, name FROM departments ORDER BY sort, name').all().map((d) => ({
        ...d, people: q(`SELECT u.id, u.name FROM user_departments ud JOIN users u ON u.id = ud.user_id
          WHERE ud.department_id = ? AND u.role = 'employee' AND u.active = 1 AND u.pass_hash <> '!' ORDER BY u.name`).all(d.id),
      })).filter((d) => d.people.length);
    }
    json(ctx.res, 200, out);
  });

  route('GET', '/api/attendance/employees/:id', (ctx) => {
    const u = need(ctx, 'admin', 'mayor', 'employee');
    if (!canReadAll(u)) throw new HttpError(403, 'Na túto akciu nemáte oprávnenie.');
    const e = getEmployee(ctx.params.id);
    json(ctx.res, 200, { employee: e, ...employeeDetail(e.id) });
  });

  // ---- admin: schedules
  route('POST', '/api/attendance/schedules', async (ctx) => {
    const u = need(ctx, 'admin');
    const b = await readJson(ctx.req);
    const userId = b.user_id == null || b.user_id === '' ? null : getEmployee(b.user_id).id;
    const validFrom = checkValidFrom(String(b.valid_from || ''));
    const days = tryRead(() => readWeek(b.days));
    if (q(`SELECT 1 FROM att_schedules WHERE ${userId == null ? 'user_id IS NULL' : 'user_id = ?'} AND valid_from = ?`).get(...(userId == null ? [] : [userId]), validFrom)) {
      throw bad('Rozvrh s týmto dátumom platnosti už existuje. Zvoľte iný dátum alebo ho najprv odstráňte.');
    }
    const id = Number(q('INSERT INTO att_schedules (user_id, valid_from, days, created_by) VALUES (?,?,?,?)').run(userId, validFrom, JSON.stringify(days), u.id).lastInsertRowid);
    audit(u.id, 'attendance.schedule', `${userId == null ? 'predvolený kalendár' : `zamestnanec #${userId}`} od ${validFrom}, ${weekMinutes(days) / 60} h týždenne`);
    json(ctx.res, 201, { schedule: scheduleView(parseSchedule(q('SELECT * FROM att_schedules WHERE id = ?').get(id))) });
  });

  route('DELETE', '/api/attendance/schedules/:id', (ctx) => {
    const u = need(ctx, 'admin');
    const s = q('SELECT * FROM att_schedules WHERE id = ?').get(Number(ctx.params.id));
    if (!s) throw new HttpError(404, 'Rozvrh neexistuje.');
    checkNotStarted(s.valid_from);
    q('DELETE FROM att_schedules WHERE id = ?').run(s.id);
    audit(u.id, 'attendance.schedule_delete', `${s.user_id == null ? 'predvolený kalendár' : `zamestnanec #${s.user_id}`} od ${s.valid_from}`);
    json(ctx.res, 200, { ok: true });
  });

  // ---- admin: weekly working time and meal choice
  route('POST', '/api/attendance/terms', async (ctx) => {
    const u = need(ctx, 'admin');
    const b = await readJson(ctx.req);
    const e = getEmployee(b.user_id);
    const validFrom = checkValidFrom(String(b.valid_from || ''));
    const minutes = hoursToMinutes(b.weekly_hours);
    if (minutes == null) throw bad('Zadajte týždenný pracovný čas v hodinách (1 až 60, napr. 37,5).');
    if (!MEALS[b.meal]) throw bad('Vyberte stravné lístky alebo finančný príspevok.');
    q(`INSERT INTO att_terms (user_id, valid_from, weekly_minutes, meal, created_by) VALUES (?,?,?,?,?)
      ON CONFLICT (user_id, valid_from) DO UPDATE SET weekly_minutes = excluded.weekly_minutes, meal = excluded.meal, created_by = excluded.created_by, created_at = datetime('now')`)
      .run(e.id, validFrom, minutes, b.meal, u.id);
    audit(u.id, 'attendance.terms', `${e.name} od ${validFrom}: ${minutes / 60} h týždenne, ${MEALS[b.meal]}`);
    json(ctx.res, 200, employeeDetail(e.id));
  });

  route('DELETE', '/api/attendance/terms/:userId/:validFrom', (ctx) => {
    const u = need(ctx, 'admin');
    const e = getEmployee(ctx.params.userId);
    const t = q('SELECT * FROM att_terms WHERE user_id = ? AND valid_from = ?').get(e.id, ctx.params.validFrom);
    if (!t) throw new HttpError(404, 'Záznam neexistuje.');
    checkNotStarted(t.valid_from);
    q('DELETE FROM att_terms WHERE user_id = ? AND valid_from = ?').run(e.id, t.valid_from);
    audit(u.id, 'attendance.terms_delete', `${e.name} od ${t.valid_from}`);
    json(ctx.res, 200, employeeDetail(e.id));
  });

  // ---- admin: one-off exception for a day (other time or a day off)
  route('PUT', '/api/attendance/exceptions', async (ctx) => {
    const u = need(ctx, 'admin');
    const b = await readJson(ctx.req);
    const e = getEmployee(b.user_id);
    const date = String(b.date || '');
    if (!isDate(date)) throw bad('Zadajte dátum.');
    if (date < monthStart(today())) throw bad('Výnimka nemôže byť pred začiatkom aktuálneho mesiaca.');
    const reason = sec.cleanText(b.reason, 200);
    if (!reason) throw bad('Uveďte dôvod výnimky.');
    const d = b.off ? null : tryRead(() => readDay(b, 'Výnimka'));
    q(`INSERT INTO att_day_exceptions (user_id, date, start_min, end_min, lunch_start, lunch_end, reason, created_by) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT (user_id, date) DO UPDATE SET start_min = excluded.start_min, end_min = excluded.end_min, lunch_start = excluded.lunch_start,
        lunch_end = excluded.lunch_end, reason = excluded.reason, created_by = excluded.created_by, created_at = datetime('now')`)
      .run(e.id, date, d?.start ?? null, d?.end ?? null, d?.lunch_start ?? null, d?.lunch_end ?? null, reason, u.id);
    audit(u.id, 'attendance.exception', `${e.name} ${date}: ${d ? `${hhmm(d.start)}–${hhmm(d.end)}` : 'voľný deň'}`);
    json(ctx.res, 200, employeeDetail(e.id));
  });

  route('DELETE', '/api/attendance/exceptions/:userId/:date', (ctx) => {
    const u = need(ctx, 'admin');
    const e = getEmployee(ctx.params.userId);
    const x = q('SELECT date FROM att_day_exceptions WHERE user_id = ? AND date = ?').get(e.id, ctx.params.date);
    if (!x) throw new HttpError(404, 'Výnimka neexistuje.');
    if (x.date < monthStart(today())) throw bad('Výnimka z uplynulého mesiaca sa nedá odstrániť.');
    q('DELETE FROM att_day_exceptions WHERE user_id = ? AND date = ?').run(e.id, x.date);
    audit(u.id, 'attendance.exception_delete', `${e.name} ${x.date}`);
    json(ctx.res, 200, employeeDetail(e.id));
  });

  // ---- admin: holidays, kinds of time, meal rates
  route('POST', '/api/attendance/holidays', async (ctx) => {
    const u = need(ctx, 'admin');
    const b = await readJson(ctx.req);
    const date = String(b.date || ''); const name = sec.cleanText(b.name, 100);
    if (!isDate(date)) throw bad('Zadajte dátum.');
    if (!name) throw bad('Zadajte názov sviatku.');
    q('INSERT INTO att_holidays (date, name) VALUES (?,?) ON CONFLICT (date) DO UPDATE SET name = excluded.name').run(date, name);
    audit(u.id, 'attendance.holiday', `${date} ${name}`);
    json(ctx.res, 200, { holidays: holidays(`${today().slice(0, 4)}-01-01`) });
  });

  route('DELETE', '/api/attendance/holidays/:date', (ctx) => {
    const u = need(ctx, 'admin');
    const h = q('SELECT * FROM att_holidays WHERE date = ?').get(ctx.params.date);
    if (!h) throw new HttpError(404, 'Sviatok neexistuje.');
    if (h.date < monthStart(today())) throw bad('Sviatok z uplynulého mesiaca sa nedá odstrániť.');
    q('DELETE FROM att_holidays WHERE date = ?').run(h.date);
    audit(u.id, 'attendance.holiday_delete', `${h.date} ${h.name}`);
    json(ctx.res, 200, { holidays: holidays(`${today().slice(0, 4)}-01-01`) });
  });

  const readKind = (b) => {
    const name = sec.cleanText(b.name, 60);
    if (!name) throw bad('Zadajte názov druhu času.');
    const sort = Number.isInteger(Number(b.sort)) ? Math.min(Math.max(Number(b.sort), 0), 999) : 0;
    return { name, sort, active: b.active === false || b.active === 0 ? 0 : 1, pay_code: b.pay_code === undefined ? null : sec.cleanText(b.pay_code, 20) };
  };
  const kindNameTaken = (name, exceptId = 0) => q('SELECT 1 FROM att_time_kinds WHERE name = ? COLLATE NOCASE AND id <> ?').get(name, exceptId);

  route('POST', '/api/attendance/kinds', async (ctx) => {
    const u = need(ctx, 'admin');
    const k = readKind(await readJson(ctx.req));
    if (kindNameTaken(k.name)) throw bad('Druh času s týmto názvom už existuje.');
    q('INSERT INTO att_time_kinds (name, sort, active, pay_code) VALUES (?,?,?,?)').run(k.name, k.sort, k.active, k.pay_code ?? '');
    audit(u.id, 'attendance.kind', `nový: ${k.name}`);
    json(ctx.res, 201, { kinds: kinds() });
  });

  // Kinds are never deleted (later records refer to them); they can be renamed or hidden.
  route('PUT', '/api/attendance/kinds/:id', async (ctx) => {
    const u = need(ctx, 'admin');
    const old = q('SELECT * FROM att_time_kinds WHERE id = ?').get(Number(ctx.params.id));
    if (!old) throw new HttpError(404, 'Druh času neexistuje.');
    const k = readKind(await readJson(ctx.req));
    if (kindNameTaken(k.name, old.id)) throw bad('Druh času s týmto názvom už existuje.');
    const payCode = k.pay_code ?? old.pay_code;
    q('UPDATE att_time_kinds SET name = ?, sort = ?, active = ?, pay_code = ? WHERE id = ?').run(k.name, k.sort, k.active, payCode, old.id);
    audit(u.id, 'attendance.kind', `${old.name}${old.name !== k.name ? ` → ${k.name}` : ''}${old.active !== k.active ? (k.active ? ' (zobrazený)' : ' (skrytý)') : ''}${old.pay_code !== payCode ? `, kód „${old.pay_code}“ → „${payCode}“` : ''}`);
    json(ctx.res, 200, { kinds: kinds() });
  });

  route('POST', '/api/attendance/meal-rates', async (ctx) => {
    const u = need(ctx, 'admin');
    const b = await readJson(ctx.req);
    const validFrom = checkValidFrom(String(b.valid_from || ''));
    const ticket = eurosToCents(b.ticket_eur); const allowance = eurosToCents(b.allowance_eur);
    if (ticket == null || allowance == null) throw bad('Zadajte hodnotu lístka aj príspevku v eurách (napr. 7,35).');
    q(`INSERT INTO att_meal_rates (valid_from, ticket_cents, allowance_cents, created_by) VALUES (?,?,?,?)
      ON CONFLICT (valid_from) DO UPDATE SET ticket_cents = excluded.ticket_cents, allowance_cents = excluded.allowance_cents, created_by = excluded.created_by, created_at = datetime('now')`)
      .run(validFrom, ticket, allowance, u.id);
    audit(u.id, 'attendance.meal_rate', `od ${validFrom}: lístok ${ticket / 100} €, príspevok ${allowance / 100} €`);
    json(ctx.res, 200, { meal_rates: mealRates() });
  });

  route('DELETE', '/api/attendance/meal-rates/:validFrom', (ctx) => {
    const u = need(ctx, 'admin');
    const r = q('SELECT * FROM att_meal_rates WHERE valid_from = ?').get(ctx.params.validFrom);
    if (!r) throw new HttpError(404, 'Sadzba neexistuje.');
    checkNotStarted(r.valid_from);
    q('DELETE FROM att_meal_rates WHERE valid_from = ?').run(r.valid_from);
    audit(u.id, 'attendance.meal_rate_delete', `od ${r.valid_from}`);
    json(ctx.res, 200, { meal_rates: mealRates() });
  });

  // ---- mayor: delegations (department → person from it), written to the attendance ledger
  route('POST', '/api/attendance/delegates', async (ctx) => {
    const u = need(ctx, 'mayor');
    const b = await readJson(ctx.req);
    if (!SCOPES[b.scope]) throw bad('Vyberte druh poverenia.');
    const dept = q('SELECT id, name FROM departments WHERE id = ?').get(Number(b.department_id));
    if (!dept) throw bad('Vyberte oddelenie.');
    const person = q(`SELECT u.id, u.name FROM users u JOIN user_departments ud ON ud.user_id = u.id AND ud.department_id = ?
      WHERE u.id = ? AND u.role = 'employee' AND u.active = 1 AND u.pass_hash <> '!'`).get(dept.id, Number(b.user_id));
    if (!person) throw bad('Vybraný človek nepracuje na tomto oddelení.');
    if (q('SELECT 1 FROM att_delegates WHERE user_id = ? AND scope = ?').get(person.id, b.scope)) throw bad(`${person.name} už má poverenie ${SCOPES[b.scope]}.`);
    const summary = `Poverenie ${SCOPES[b.scope]}: ${person.name} (${dept.name})`;
    db.exec('BEGIN');
    try {
      const id = Number(q('INSERT INTO att_delegates (user_id, department_id, scope, granted_by) VALUES (?,?,?,?)').run(person.id, dept.id, b.scope, u.id).lastInsertRowid);
      ledger.append({ actor: u, action: 'delegate.grant', entity: 'delegate', entityId: id, summary });
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(u.id, 'attendance.delegate', summary);
    json(ctx.res, 201, { delegates: delegates() });
  });

  route('DELETE', '/api/attendance/delegates/:id', (ctx) => {
    const u = need(ctx, 'mayor');
    const d = delegates().find((x) => x.id === Number(ctx.params.id));
    if (!d) throw new HttpError(404, 'Poverenie neexistuje.');
    const summary = `Zrušené poverenie ${d.scope_label}: ${d.name} (${d.department})`;
    db.exec('BEGIN');
    try {
      q('DELETE FROM att_delegates WHERE id = ?').run(d.id);
      ledger.append({ actor: u, action: 'delegate.revoke', entity: 'delegate', entityId: d.id, summary });
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(u.id, 'attendance.delegate_revoke', summary);
    json(ctx.res, 200, { delegates: delegates() });
  });

  /** Working day of an employee on a date in minutes ({start, end, lunch_start, lunch_end}), a day exception first; null = day off. */
  function dayPlan(userId, date) {
    const x = q('SELECT * FROM att_day_exceptions WHERE user_id = ? AND date = ?').get(userId, date);
    if (x) return x.start_min == null ? null : { start: x.start_min, end: x.end_min, lunch_start: x.lunch_start, lunch_end: x.lunch_end };
    const s = scheduleOn(userId, date);
    return s?.days[new Date(`${date}T12:00:00Z`).getUTCDay() || 7] || null;
  }
  /**
   * Stage D: a month the employee confirmed or the mayor approved is locked. Anything that changes its numbers
   * (corrections, absences, overtime decisions) is refused until the mayor reopens it with a reason.
   */
  const monthClosed = (userId, date) => !!q("SELECT 1 FROM att_months WHERE user_id = ? AND month = ? AND status <> 'open'").get(userId, String(date).slice(0, 7));
  function assertOpen(userId, from, to = from) {
    for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = nextMonth(m)) {
      if (monthClosed(userId, `${m}-01`)) throw bad(`Mesiac ${Number(m.slice(5))}/${m.slice(0, 4)} je uzavretý. Zmeniť ho možno až po tom, čo ho starosta znova otvorí.`);
    }
  }
  /** Weekly working time and meal choice in force on a date, and the scheduled week in minutes (for the monthly report). */
  const termsOn = (userId, date) => inForce(termsOf(userId), date);
  const scheduleWeekMinutes = (userId, date) => { const s = scheduleOn(userId, date); return s ? weekMinutes(s.days) : 0; };
  return { dayPlan, canReadAll, isDelegate, monthClosed, assertOpen, termsOn, scheduleWeekMinutes };
};

/** "2026-12" → "2027-01". */
function nextMonth(m) { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; }

module.exports.helpers = { readDay, readWeek, weekMinutes, hoursToMinutes, eurosToCents, isDate };
