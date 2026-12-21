'use strict';
/*
 * Objednávací systém obecného úradu (v štýle Reservio).
 * - Zamestnanec si na svojom oddelení vytvára služby (úkony) s dĺžkou vybavenia a prestávkou po nich.
 * - Každý zamestnanec má týždenný pracovný čas pre stránky a neprítomnosti; obec má zatvorené dni.
 * - Občan sa objedná podľa služby, podľa času alebo ku konkrétnemu človeku.
 * Všetky časy sú lokálne (Europe/Bratislava): dátum 'YYYY-MM-DD' + minúty od polnoci.
 */
const crypto = require('node:crypto');
const { nowLocal, addDays, weekday, hhmm, toMin } = require('./time');

const STEP = 15;              // mriežka začiatkov termínov (min)
const LEAD_MIN = 60;          // najskôr o hodinu od teraz
const HORIZON_DAYS = 60;      // najďalej 60 dní dopredu
const MAX_ACTIVE = 3;         // max. aktívnych budúcich rezervácií na občana
const CANCEL_UNTIL_MIN = 120; // občan môže zrušiť najneskôr 2 h pred termínom
const TABLET_MAX_ACTIVE = 2;  // tablet na úrade: najviac 2 aktívne termíny na jedno telefónne číslo


const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

module.exports = function register({ route, need, json, HttpError, readJson, db, audit, sec, onChange = () => {}, onOfficeCancel = () => {}, tabletAuth = null, filesOf = () => [], notify = async () => {} }) {
  const q = (sql) => db.prepare(sql);
  const isStaff = (u) => u && ['admin', 'employee'].includes(u.role);
  // Oddelenia zamestnanca (môže ich mať viac). Zamestnanec smie pracovať len na svojich oddeleniach; admin všade.
  const myDepts = (u) => q('SELECT department_id FROM user_departments WHERE user_id = ? ORDER BY department_id').all(u.id).map((r) => r.department_id);
  const canManageDept = (u, deptId) => u.role === 'admin' || (u.role === 'employee' && myDepts(u).includes(deptId));
  const inList = (ids) => (ids.length ? ids.map(() => '?').join(',') : 'NULL'); // „IN (NULL)“ = nič

  // ------------------------------------------------------------ dĺžka podľa počtu kusov
  // Pri službách „na kusy“ (napr. overenie strán A4): dĺžka = čas pre 1 ks + čas za každý ďalší ks, zaokrúhlené nahor na 5 min.
  const clampQty = (svc, qty) => (svc.qty_enabled ? Math.min(Math.max(1, parseInt(qty, 10) || 1), svc.max_qty) : 1);
  const durFor = (svc, qty) => (svc.qty_enabled ? Math.min(240, Math.ceil((svc.duration_min + svc.per_unit_min * (clampQty(svc, qty) - 1)) / 5) * 5) : svc.duration_min);

  // ------------------------------------------------------------ výpočet voľných termínov
  function validDate(date) {
    if (!DATE_RE.test(date || '')) return false;
    const today = nowLocal().date;
    return date >= today && date <= addDays(today, HORIZON_DAYS);
  }
  function freeSlots(service, date, employeeId = null, qty = 1) {
    if (!validDate(date) || q('SELECT 1 FROM closures WHERE date = ?').get(date)) return [];
    const dur = durFor(service, qty); const block = dur + service.buffer_min;
    const now = nowLocal();
    const earliest = date === now.date ? now.min + LEAD_MIN : 0;
    let staff = q(`SELECT u.id FROM service_staff ss JOIN users u ON u.id = ss.user_id
      WHERE ss.service_id = ? AND u.active = 1 AND u.role IN ('employee','admin')`).all(service.id).map((r) => r.id);
    if (employeeId) staff = staff.filter((id) => id === employeeId);
    const map = new Map();
    for (const emp of staff) {
      if (q('SELECT 1 FROM time_off WHERE user_id = ? AND date = ?').get(emp, date)) continue;
      const busy = q("SELECT start_min s, busy_until e FROM bookings WHERE employee_id = ? AND date = ? AND status = 'booked'").all(emp, date);
      for (const iv of q('SELECT start_min, end_min FROM work_hours WHERE user_id = ? AND weekday = ?').all(emp, weekday(date))) {
        for (let t = Math.ceil(iv.start_min / STEP) * STEP; t + dur <= iv.end_min; t += STEP) {
          const end = Math.min(t + block, iv.end_min); // prestávka môže presahovať koniec pracovného času
          if (t < earliest || busy.some((b) => t < b.e && end > b.s)) continue;
          if (!map.has(t)) map.set(t, []);
          map.get(t).push(emp);
        }
      }
    }
    return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([t, emps]) => ({ time: hhmm(t), min: t, employees: emps }));
  }
  const getService = (id) => {
    const s = q('SELECT * FROM services WHERE id = ? AND active = 1').get(Number(id));
    if (!s) throw new HttpError(404, 'Služba neexistuje.');
    return s;
  };
  const publicStaff = (deptId) => q(`SELECT u.id, u.name, ud.title, ud.department_id FROM user_departments ud JOIN users u ON u.id = ud.user_id
    WHERE u.role IN ('employee','admin') AND u.active = 1 AND ud.department_id = ? ORDER BY u.name`).all(deptId);

  // ------------------------------------------------------------ verejné
  route('GET', '/api/departments', (ctx) => {
    const deps = q('SELECT id, slug, name, description, agenda, location, phone, email, icon, doc_category FROM departments WHERE visible = 1 AND on_home = 1 ORDER BY sort').all(); // iba oddelenia so záložkou v sekcii Úrad
    for (const d of deps) {
      d.agenda = JSON.parse(d.agenda);
      d.staff = publicStaff(d.id).map((s) => ({ ...s, services: q('SELECT service_id FROM service_staff WHERE user_id = ?').all(s.id).map((r) => r.service_id) }));
      d.services = q(`SELECT id, name, description, requirements, duration_min, price_note, qty_enabled, qty_label, per_unit_min, max_qty FROM services WHERE department_id = ? AND active = 1 ORDER BY name`).all(d.id);
      for (const s of d.services) { s.staff = q('SELECT user_id FROM service_staff WHERE service_id = ?').all(s.id).map((r) => r.user_id); s.files = filesOf(s.id); }
    }
    json(ctx.res, 200, { departments: deps, now: nowLocal(), horizonDays: HORIZON_DAYS });
  });

  // Počet voľných termínov po dňoch – pre pás dátumov
  route('GET', '/api/booking/availability', (ctx) => {
    const p = ctx.url.searchParams; const svc = getService(p.get('service'));
    const emp = p.get('employee') ? Number(p.get('employee')) : null; const qty = clampQty(svc, p.get('qty'));
    const from = DATE_RE.test(p.get('from') || '') ? p.get('from') : nowLocal().date;
    const days = Math.min(Number(p.get('days')) || 14, 31);
    const out = [];
    for (let i = 0; i < days; i++) {
      const d = addDays(from, i);
      const closed = q('SELECT reason FROM closures WHERE date = ?').get(d);
      out.push({ date: d, free: freeSlots(svc, d, emp, qty).length, closed: closed?.reason || null });
    }
    json(ctx.res, 200, { days: out, duration: durFor(svc, qty) });
  });

  route('GET', '/api/booking/slots', (ctx) => {
    const p = ctx.url.searchParams; const svc = getService(p.get('service'));
    const qty = clampQty(svc, p.get('qty'));
    const slots = freeSlots(svc, p.get('date'), p.get('employee') ? Number(p.get('employee')) : null, qty);
    json(ctx.res, 200, { duration: durFor(svc, qty), slots: slots.map(({ time, employees }) => ({ time, employees })) });
  });

  // Režim „podľa času“: všetky služby (oddelenia) a ich voľné časy v daný deň
  route('GET', '/api/booking/day', (ctx) => {
    const p = ctx.url.searchParams; const date = p.get('date');
    if (!validDate(date)) throw new HttpError(400, 'Neplatný dátum.');
    const dept = p.get('department') ? Number(p.get('department')) : null;
    const services = q(`SELECT * FROM services WHERE active = 1 ${dept ? 'AND department_id = ?' : ''} ORDER BY department_id, name`).all(...(dept ? [dept] : []));
    json(ctx.res, 200, { date, services: services.map((s) => ({ id: s.id, department_id: s.department_id, name: s.name, duration_min: s.duration_min, qty_enabled: s.qty_enabled, slots: freeSlots(s, date).map((x) => x.time) })) });
  });

  // ------------------------------------------------------------ rezervácie občana
  function insertBooking({ svc, date, min, employeeId, citizenId, guestName, guestPhone, note, createdBy, qty = 1 }) {
    qty = clampQty(svc, qty); const dur = durFor(svc, qty);
    db.exec('BEGIN IMMEDIATE'); // zamkne zápis → dvaja ľudia nemôžu dostať rovnaký termín
    try {
      const slot = freeSlots(svc, date, employeeId, qty).find((s) => s.min === min);
      if (!slot) throw new HttpError(409, qty > 1 ? `Pre ${qty} ks (${dur} min) tento čas nestačí alebo už nie je voľný. Vyberte si iný.` : 'Tento termín už nie je voľný. Vyberte si, prosím, iný.');
      // „Ktokoľvek“: priradíme zamestnanca s najmenším počtom termínov v ten deň
      const emp = slot.employees.map((id) => ({ id, n: q("SELECT COUNT(*) c FROM bookings WHERE employee_id = ? AND date = ? AND status='booked'").get(id, date).c }))
        .sort((a, b) => a.n - b.n)[0].id;
      const code = 'RK-' + crypto.randomBytes(4).toString('base64url').toUpperCase().replace(/[^A-Z0-9]/g, 'X').slice(0, 6);
      const r = q(`INSERT INTO bookings (code, service_id, employee_id, citizen_id, guest_name, guest_phone, date, start_min, end_min, busy_until, note, created_by, quantity)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(code, svc.id, emp, citizenId, guestName, guestPhone, date, min, min + dur, min + dur + svc.buffer_min, note, createdBy, qty);
      db.exec('COMMIT');
      try { onChange(emp, date); } catch {}
      return { id: Number(r.lastInsertRowid), code, employee_id: emp };
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  const bookingView = `SELECT b.id, b.code, b.citizen_id, b.created_by, b.date, b.start_min, b.end_min, b.status, b.note, b.cancel_reason, b.arrived_min, b.left_min, b.est_start_min, b.notified_delay, b.guest_name, b.guest_phone, b.created_at,
      s.id service_id, s.name service, s.requirements, s.price_note, b.quantity, s.qty_enabled, s.qty_label, d.name department, d.slug department_slug, d.id department_id,
      e.id employee_id, e.name employee, COALESCE(ud.title, e.title) employee_title, c.name citizen, c.email citizen_email
    FROM bookings b JOIN services s ON s.id = b.service_id JOIN departments d ON d.id = s.department_id
    LEFT JOIN users e ON e.id = b.employee_id LEFT JOIN users c ON c.id = b.citizen_id
    LEFT JOIN user_departments ud ON ud.user_id = e.id AND ud.department_id = d.id`;
  const withTimes = (rows) => rows.map((r) => ({ ...r, start: hhmm(r.start_min), end: hhmm(r.end_min),
    delay: r.est_start_min != null && r.status === 'booked' && r.arrived_min == null ? Math.max(0, r.est_start_min - r.start_min) : 0,
    est_start: r.est_start_min != null ? hhmm(r.est_start_min) : null,
    arrived: r.arrived_min != null ? hhmm(r.arrived_min) : null, left: r.left_min != null ? hhmm(r.left_min) : null }));

  route('POST', '/api/bookings', async (ctx) => {
    const user = need(ctx); const b = await readJson(ctx.req);
    const svc = getService(b.service_id); const min = toMin(b.time);
    if (!validDate(b.date) || min === null) throw new HttpError(400, 'Neplatný dátum alebo čas.');
    if (svc.requirements.trim() && b.docs_ack !== true) throw new HttpError(400, 'Potvrďte, že rozumiete, čo si máte k vybaveniu priniesť.');
    const today = nowLocal().date;
    const active = q("SELECT COUNT(*) c FROM bookings WHERE citizen_id = ? AND status = 'booked' AND date >= ?").get(user.id, today).c;
    if (active >= MAX_ACTIVE) throw new HttpError(429, `Môžete mať najviac ${MAX_ACTIVE} aktívne rezervácie. Niektorú zrušte alebo počkajte na jej vybavenie.`);
    if (q("SELECT 1 FROM bookings WHERE citizen_id = ? AND service_id = ? AND date = ? AND status = 'booked'").get(user.id, svc.id, b.date))
      throw new HttpError(409, 'Na túto službu v tento deň už máte rezerváciu.');
    const r = insertBooking({ svc, date: b.date, min, employeeId: b.employee_id ? Number(b.employee_id) : null, citizenId: user.id, guestName: null, guestPhone: null, note: sec.cleanText(b.note, 500), createdBy: user.id, qty: b.quantity });
    audit(user.id, 'booking.create', `${r.code} ${svc.name} ${b.date} ${b.time}${svc.qty_enabled ? ' ×' + clampQty(svc, b.quantity) : ''}`);
    json(ctx.res, 201, withTimes([q(bookingView + ' WHERE b.id = ?').get(r.id)])[0]);
  });

  // ------------------------------------------------------------ tablet na úrade: objednávka bez konta (meno + telefón)
  // Only a registered office tablet (the attendance kiosk key) may book without an account; the public web still needs one.
  // Such bookings have no citizen and no creator (created_by NULL); name and phone are purged with other guest data after 365 days.
  const tabletLimiter = sec.createLimiter({ windowMs: 60 * 60e3, max: 30 });
  const normPhone = (s) => String(s || '').replace(/[\s\-/().]/g, '');
  route('POST', '/api/tablet/bookings', { csrf: false }, async (ctx) => {
    if (!tabletAuth) throw new HttpError(404, 'Neznáma adresa API.');
    const kiosk = tabletAuth(ctx);
    if (!tabletLimiter.hit(`t${kiosk.id}`).allowed) throw new HttpError(429, 'Z tohto tabletu bolo za poslednú hodinu veľa objednávok. Obráťte sa na pracovníka úradu.');
    const b = await readJson(ctx.req);
    const svc = getService(b.service_id); const min = toMin(b.time);
    const today = nowLocal().date;
    if (!validDate(b.date) || min === null) throw new HttpError(400, 'Neplatný dátum alebo čas.'); // rovnaký horizont ako web (HORIZON_DAYS)
    const name = sec.cleanText(b.name, 120);
    if (name.length < 3 || !/\S\s+\S/.test(name)) throw new HttpError(400, 'Zadajte meno a priezvisko.');
    const phone = normPhone(b.phone);
    if (!/^\+?\d{9,15}$/.test(phone)) throw new HttpError(400, 'Zadajte telefónne číslo, napríklad 0901 234 567.');
    if (svc.requirements.trim() && b.docs_ack !== true) throw new HttpError(400, 'Potvrďte, že rozumiete, čo si máte k vybaveniu priniesť.');
    if (b.info_ack !== true) throw new HttpError(400, 'Potvrďte, že ste si prečítali informáciu o spracovaní údajov.');
    const mine = q("SELECT service_id, date FROM bookings WHERE guest_phone = ? AND citizen_id IS NULL AND status = 'booked' AND date >= ?").all(phone, today);
    if (mine.length >= TABLET_MAX_ACTIVE) throw new HttpError(429, `Na toto telefónne číslo sú už objednané ${TABLET_MAX_ACTIVE} termíny. Ak potrebujete ďalší, obráťte sa na pracovníka úradu.`);
    if (mine.some((x) => x.service_id === svc.id && x.date === b.date)) throw new HttpError(409, 'Na túto službu v tento deň už máte termín.');
    const r = insertBooking({ svc, date: b.date, min, employeeId: null, citizenId: null, guestName: name, guestPhone: phone, note: '', createdBy: null, qty: b.quantity });
    audit(null, 'booking.create_tablet', `${r.code} ${svc.name} ${b.date} ${b.time} · tablet ${kiosk.name}`);
    const v = withTimes([q(bookingView + ' WHERE b.id = ?').get(r.id)])[0];
    const dept = q('SELECT location FROM departments WHERE id = ?').get(v.department_id);
    json(ctx.res, 201, { code: v.code, date: v.date, start: v.start, end: v.end, service: v.service, department: v.department, location: dept?.location || '', employee: v.employee, requirements: v.requirements, price_note: v.price_note });
  });

  route('GET', '/api/bookings/mine', (ctx) => {
    const user = need(ctx);
    json(ctx.res, 200, { bookings: withTimes(q(bookingView + ' WHERE b.citizen_id = ? ORDER BY b.date DESC, b.start_min DESC LIMIT 50').all(user.id)), now: nowLocal() });
  });

  route('POST', '/api/bookings/:id/cancel', async (ctx) => {
    const user = need(ctx); const b = await readJson(ctx.req).catch(() => ({}));
    const bk = q(bookingView + ' WHERE b.id = ?').get(Number(ctx.params.id));
    if (!bk) throw new HttpError(404, 'Rezervácia neexistuje.');
    const own = bk.citizen_id === user.id;
    const staff = isStaff(user) && canManageDept(user, bk.department_id);
    if (!own && !staff) throw new HttpError(404, 'Rezervácia neexistuje.');
    if (bk.status !== 'booked') throw new HttpError(400, 'Rezervácia už nie je aktívna.');
    const now = nowLocal();
    if (!staff && (bk.date < now.date || (bk.date === now.date && bk.start_min - now.min < CANCEL_UNTIL_MIN)))
      throw new HttpError(400, 'Rezerváciu je možné zrušiť najneskôr 2 hodiny pred termínom. Zavolajte, prosím, na úrad.');
    const reason = sec.cleanText(b.reason, 200) || (staff && !own ? 'Zrušené úradom' : 'Zrušené občanom');
    q("UPDATE bookings SET status = 'cancelled', cancel_reason = ? WHERE id = ?").run(reason, bk.id);
    if (staff && !own) onOfficeCancel(bk, reason);
    audit(user.id, 'booking.cancel', bk.code);
    onChange(bk.employee_id, bk.date);
    json(ctx.res, 200, { ok: true });
  });

  // ------------------------------------------------------------ zamestnanec: kalendár
  route('GET', '/api/staff/bookings', (ctx) => {
    const user = need(ctx, 'admin', 'employee'); const p = ctx.url.searchParams;
    const from = DATE_RE.test(p.get('from') || '') ? p.get('from') : nowLocal().date;
    const to = DATE_RE.test(p.get('to') || '') ? p.get('to') : addDays(from, 6);
    const where = ['b.date BETWEEN ? AND ?']; const args = [from, to];
    if (user.role === 'employee') { const mine = myDepts(user); where.push(`s.department_id IN (${inList(mine)})`); args.push(...mine); }
    if (p.get('department')) { where.push('s.department_id = ?'); args.push(Number(p.get('department'))); }
    if (p.get('employee')) { where.push('b.employee_id = ?'); args.push(Number(p.get('employee'))); }
    if (p.get('all') !== '1') where.push("b.status <> 'cancelled'");
    json(ctx.res, 200, { from, to, now: nowLocal(), bookings: withTimes(q(bookingView + ` WHERE ${where.join(' AND ')} ORDER BY b.date, b.start_min`).all(...args)) });
  });

  // All departments, their active services and who handles them: any employee may book a citizen who called
  // the wrong number to the right department or colleague (PO decision, 21. 12. 2026). No bookings, only free times.
  route('GET', '/api/staff/booking-directory', (ctx) => {
    need(ctx, 'admin', 'employee');
    const services = q(`SELECT s.id, s.department_id, s.name, s.duration_min, s.requirements, s.qty_enabled, s.qty_label, s.max_qty
      FROM services s JOIN departments d ON d.id = s.department_id WHERE s.active = 1 ORDER BY d.sort, s.name`).all();
    for (const s of services) s.staff = q('SELECT user_id FROM service_staff WHERE service_id = ?').all(s.id).map((r) => r.user_id);
    const departments = q('SELECT id, name FROM departments ORDER BY sort').all()
      .map((d) => ({ ...d, services: services.filter((s) => s.department_id === d.id) })).filter((d) => d.services.length);
    const staffIds = [...new Set(services.flatMap((s) => s.staff))];
    const colleagues = q(`SELECT id, name FROM users WHERE id IN (${inList(staffIds)}) AND role IN ('employee','admin') AND active = 1 ORDER BY name`).all(...staffIds)
      .map((c) => ({ ...c, departments: departments.filter((d) => d.services.some((s) => s.staff.includes(c.id))).map((d) => d.id) }));
    json(ctx.res, 200, { departments, colleagues, now: nowLocal(), horizonDays: HORIZON_DAYS });
  });

  // Telefonická / osobná objednávka zadaná zamestnancom (bez konta občana) – aj pre iné oddelenie alebo kolegu
  route('POST', '/api/staff/bookings', async (ctx) => {
    const user = need(ctx, 'admin', 'employee'); const b = await readJson(ctx.req);
    const svc = getService(b.service_id);
    const min = toMin(b.time); const name = sec.cleanText(b.guest_name, 120);
    if (!validDate(b.date) || min === null) throw new HttpError(400, 'Neplatný dátum alebo čas.');
    if (name.length < 2) throw new HttpError(400, 'Zadajte meno občana.');
    const r = insertBooking({ svc, date: b.date, min, employeeId: b.employee_id ? Number(b.employee_id) : null, citizenId: null, guestName: name,
      guestPhone: sec.cleanText(b.guest_phone, 30) || null, note: sec.cleanText(b.note, 500), createdBy: user.id, qty: b.quantity });
    audit(user.id, 'booking.create_staff', `${r.code} ${svc.name}`);
    // The chosen colleague, or with "anyone" everyone who handles the service, learns who wrote the booking in (not the citizen's details)
    const told = b.employee_id ? [r.employee_id] : q('SELECT user_id FROM service_staff WHERE service_id = ?').all(svc.id).map((x) => x.user_id);
    const when = `${Number(b.date.slice(8))}. ${Number(b.date.slice(5, 7))}. o ${hhmm(min)}`;
    for (const id of told.filter((x) => x !== user.id)) {
      notify(id, null, 'Nová objednávka od kolegu', `${user.name} zapísal(a) občana na ${svc.name}, ${when} (${r.code}).`, { url: '/admin#calendar', topic: 'booking-staff' }).catch(() => {});
    }
    const emp = q('SELECT name FROM users WHERE id = ?').get(r.employee_id);
    json(ctx.res, 201, { ...r, service: svc.name, date: b.date, time: hhmm(min), employee: emp?.name || null, own_department: canManageDept(user, svc.department_id) });
  });

  route('POST', '/api/staff/bookings/:id/status', async (ctx) => {
    const user = need(ctx, 'admin', 'employee'); const b = await readJson(ctx.req);
    const bk = q(bookingView + ' WHERE b.id = ?').get(Number(ctx.params.id));
    if (!bk || !canManageDept(user, bk.department_id)) throw new HttpError(404, 'Rezervácia neexistuje.');
    if (!['done', 'no_show', 'booked'].includes(b.status)) throw new HttpError(400, 'Neplatný stav.');
    q('UPDATE bookings SET status = ? WHERE id = ?').run(b.status, bk.id);
    if (b.status === 'booked') q('UPDATE bookings SET arrived_min = NULL, left_min = NULL WHERE id = ?').run(bk.id);
    audit(user.id, 'booking.status', `${bk.code} → ${b.status}`);
    onChange(bk.employee_id, bk.date);
    json(ctx.res, 200, { ok: true });
  });

  // ------------------------------------------------------------ zamestnanec: služby
  route('GET', '/api/staff/services', (ctx) => {
    const user = need(ctx, 'admin', 'employee');
    const mine = myDepts(user);
    const departments = q('SELECT id, name FROM departments ORDER BY sort').all().filter((d) => user.role === 'admin' || mine.includes(d.id));
    const ids = departments.map((d) => d.id);
    const services = q(`SELECT s.*, d.name department FROM services s JOIN departments d ON d.id = s.department_id
      WHERE s.department_id IN (${inList(ids)}) ORDER BY d.sort, s.active DESC, s.name`).all(...ids);
    for (const s of services) { s.staff = q('SELECT user_id FROM service_staff WHERE service_id = ?').all(s.id).map((r) => r.user_id); s.files = filesOf(s.id); }
    // kolegovia z mojich oddelení; pri každom zoznam jeho oddelení (z tých, ktoré vidím)
    const colleagues = q(`SELECT u.id, u.name, GROUP_CONCAT(ud.department_id) depts FROM users u JOIN user_departments ud ON ud.user_id = u.id
      WHERE u.role IN ('employee','admin') AND u.active = 1 AND ud.department_id IN (${inList(ids)}) GROUP BY u.id ORDER BY u.name`).all(...ids)
      .map(({ depts, ...c }) => ({ ...c, departments: depts.split(',').map(Number) }));
    json(ctx.res, 200, { services, colleagues, departments, myDepartments: mine });
  });

  function readService(user, b) {
    const mine = myDepts(user);
    // zamestnanec s jediným oddelením ho nemusí posielať
    const department_id = Number(b.department_id) || (user.role === 'employee' && mine.length === 1 ? mine[0] : 0);
    if (!department_id || !q('SELECT 1 FROM departments WHERE id = ?').get(department_id)) throw new HttpError(400, user.role === 'employee' && !mine.length ? 'Nie ste priradený k oddeleniu. Požiadajte administrátora.' : 'Vyberte oddelenie.');
    if (!canManageDept(user, department_id)) throw new HttpError(403, 'Na tomto oddelení nepracujete.');
    const name = sec.cleanText(b.name, 120);
    const duration = Number(b.duration_min); const buffer = Number(b.buffer_min) || 0;
    if (name.length < 3) throw new HttpError(400, 'Zadajte názov služby.');
    if (!Number.isInteger(duration) || duration < 5 || duration > 240) throw new HttpError(400, 'Dĺžka vybavenia musí byť 5 – 240 minút.');
    if (!Number.isInteger(buffer) || buffer < 0 || buffer > 60) throw new HttpError(400, 'Prestávka po termíne musí byť 0 – 60 minút.');
    const staff = (Array.isArray(b.staff) ? b.staff : []).map(Number).filter((id) =>
      q(`SELECT 1 FROM users u JOIN user_departments ud ON ud.user_id = u.id
        WHERE u.id = ? AND u.role IN ('employee','admin') AND u.active = 1 AND ud.department_id = ?`).get(id, department_id));
    if (!staff.length) throw new HttpError(400, 'Vyberte aspoň jedného zamestnanca z oddelenia, ktorý službu vybavuje.');
    const qtyOn = !!b.qty_enabled; const perUnit = qtyOn ? Number(b.per_unit_min) || 0 : 0; const maxQty = qtyOn ? Number(b.max_qty) || 1 : 1;
    if (qtyOn) {
      if (!Number.isInteger(perUnit) || perUnit < 1 || perUnit > 120) throw new HttpError(400, 'Čas za každý ďalší kus musí byť 1 – 120 minút.');
      if (!Number.isInteger(maxQty) || maxQty < 2 || maxQty > 100) throw new HttpError(400, 'Maximálny počet kusov musí byť 2 – 100.');
      const longest = duration + perUnit * (maxQty - 1);
      if (longest > 240) throw new HttpError(400, `Pri ${maxQty} ks by vybavenie trvalo ${longest} min, maximum je 240 min. Znížte maximálny počet na ${Math.floor((240 - duration) / perUnit) + 1}.`);
    }
    return { department_id, name, duration, buffer, staff, qtyOn, perUnit, maxQty, qtyLabel: sec.cleanText(b.qty_label, 40) || 'počet kusov', description: sec.cleanText(b.description, 1000), requirements: sec.cleanText(b.requirements, 1000), price_note: sec.cleanText(b.price_note, 200), active: b.active === false ? 0 : 1 };
  }
  const saveStaff = (id, staff) => { q('DELETE FROM service_staff WHERE service_id = ?').run(id); for (const u of staff) q('INSERT INTO service_staff (service_id, user_id) VALUES (?,?)').run(id, u); };

  route('POST', '/api/staff/services', async (ctx) => {
    const user = need(ctx, 'admin', 'employee'); const s = readService(user, await readJson(ctx.req));
    const r = q('INSERT INTO services (department_id, name, description, requirements, duration_min, buffer_min, price_note, active, created_by, qty_enabled, qty_label, per_unit_min, max_qty) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(s.department_id, s.name, s.description, s.requirements, s.duration, s.buffer, s.price_note, s.active, user.id, s.qtyOn ? 1 : 0, s.qtyLabel, s.perUnit, s.maxQty);
    saveStaff(Number(r.lastInsertRowid), s.staff);
    audit(user.id, 'service.create', s.name);
    json(ctx.res, 201, { id: Number(r.lastInsertRowid) });
  });
  route('PUT', '/api/staff/services/:id', async (ctx) => {
    const user = need(ctx, 'admin', 'employee');
    const old = q('SELECT * FROM services WHERE id = ?').get(Number(ctx.params.id));
    if (!old || !canManageDept(user, old.department_id)) throw new HttpError(404, 'Služba neexistuje.');
    const s = readService(user, { department_id: old.department_id, ...(await readJson(ctx.req)) });
    q('UPDATE services SET department_id=?, name=?, description=?, requirements=?, duration_min=?, buffer_min=?, price_note=?, active=?, qty_enabled=?, qty_label=?, per_unit_min=?, max_qty=? WHERE id=?')
      .run(s.department_id, s.name, s.description, s.requirements, s.duration, s.buffer, s.price_note, s.active, s.qtyOn ? 1 : 0, s.qtyLabel, s.perUnit, s.maxQty, old.id);
    saveStaff(old.id, s.staff);
    audit(user.id, 'service.update', `#${old.id} ${s.name}`);
    json(ctx.res, 200, { ok: true });
  });

  // ------------------------------------------------------------ zamestnanec: pracovný čas a neprítomnosť
  const targetUser = (user, id) => {
    const target = id ? Number(id) : user.id;
    if (target !== user.id && user.role !== 'admin') throw new HttpError(403, 'Môžete upravovať iba svoj pracovný čas.');
    if (!q("SELECT 1 FROM users WHERE id = ? AND role IN ('employee','admin')").get(target)) throw new HttpError(404, 'Zamestnanec neexistuje.');
    return target;
  };
  route('GET', '/api/staff/hours', (ctx) => {
    const user = need(ctx, 'admin', 'employee'); const id = targetUser(user, ctx.url.searchParams.get('user'));
    json(ctx.res, 200, {
      user_id: id,
      hours: q('SELECT weekday, start_min, end_min FROM work_hours WHERE user_id = ? ORDER BY weekday, start_min').all(id).map((h) => ({ weekday: h.weekday, start: hhmm(h.start_min), end: hhmm(h.end_min) })),
      timeOff: q('SELECT id, date, reason FROM time_off WHERE user_id = ? AND date >= ? ORDER BY date').all(id, nowLocal().date),
      closures: q('SELECT date, reason FROM closures WHERE date >= ? ORDER BY date').all(nowLocal().date),
      staff: user.role === 'admin' ? q("SELECT id, name FROM users WHERE role IN ('employee','admin') AND active = 1 ORDER BY name").all() : [],
    });
  });
  route('PUT', '/api/staff/hours', async (ctx) => {
    const user = need(ctx, 'admin', 'employee'); const b = await readJson(ctx.req); const id = targetUser(user, b.user_id);
    const rows = (Array.isArray(b.hours) ? b.hours : []).slice(0, 20).map((h) => ({ wd: Number(h.weekday), s: toMin(h.start), e: toMin(h.end) }));
    for (const r of rows) if (!(r.wd >= 1 && r.wd <= 7) || r.s === null || r.e === null || r.e <= r.s) throw new HttpError(400, 'Skontrolujte časy – koniec musí byť po začiatku.');
    db.exec('BEGIN');
    q('DELETE FROM work_hours WHERE user_id = ?').run(id);
    for (const r of rows) q('INSERT INTO work_hours (user_id, weekday, start_min, end_min) VALUES (?,?,?,?)').run(id, r.wd, r.s, r.e);
    db.exec('COMMIT');
    audit(user.id, 'hours.update', `user#${id}`);
    json(ctx.res, 200, { ok: true });
  });
  route('POST', '/api/staff/timeoff', async (ctx) => {
    const user = need(ctx, 'admin', 'employee'); const b = await readJson(ctx.req); const id = targetUser(user, b.user_id);
    if (!DATE_RE.test(b.date || '')) throw new HttpError(400, 'Neplatný dátum.');
    const clash = q("SELECT COUNT(*) c FROM bookings WHERE employee_id = ? AND date = ? AND status = 'booked'").get(id, b.date).c;
    q('INSERT INTO time_off (user_id, date, reason) VALUES (?,?,?)').run(id, b.date, sec.cleanText(b.reason, 100));
    audit(user.id, 'timeoff.create', `user#${id} ${b.date}`);
    json(ctx.res, 201, { ok: true, warning: clash ? `Pozor: v tento deň máte ${clash} objednaných občanov. Termíny presuňte alebo zrušte v kalendári.` : null });
  });
  route('DELETE', '/api/staff/timeoff/:id', (ctx) => {
    const user = need(ctx, 'admin', 'employee');
    const t = q('SELECT * FROM time_off WHERE id = ?').get(Number(ctx.params.id));
    if (!t || (t.user_id !== user.id && user.role !== 'admin')) throw new HttpError(404, 'Záznam neexistuje.');
    q('DELETE FROM time_off WHERE id = ?').run(t.id);
    json(ctx.res, 200, { ok: true });
  });
  route('POST', '/api/admin/closures', async (ctx) => {
    const user = need(ctx, 'admin'); const b = await readJson(ctx.req);
    if (!DATE_RE.test(b.date || '')) throw new HttpError(400, 'Neplatný dátum.');
    q('INSERT OR REPLACE INTO closures (date, reason) VALUES (?,?)').run(b.date, sec.cleanText(b.reason, 100) || 'Úrad zatvorený');
    audit(user.id, 'closure.create', b.date);
    json(ctx.res, 201, { ok: true });
  });
  route('DELETE', '/api/admin/closures/:date', (ctx) => {
    need(ctx, 'admin'); q('DELETE FROM closures WHERE date = ?').run(ctx.params.date); json(ctx.res, 200, { ok: true });
  });

  // GDPR: osobné údaje v starých rezerváciách po 12 mesiacoch anonymizujeme
  const purge = () => q("UPDATE bookings SET guest_name = NULL, guest_phone = NULL, note = '', citizen_id = NULL WHERE date < ? AND (guest_name IS NOT NULL OR citizen_id IS NOT NULL OR note <> '')").run(addDays(nowLocal().date, -365));
  purge(); setInterval(purge, 24 * 3600e3).unref();

  return { bookingView, withTimes, canManageDept, myDepts };
};
