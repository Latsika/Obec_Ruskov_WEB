'use strict';
/*
 * Reports for the mayor, the deputy mayor and council members (and the admin).
 * - Every report contains only aggregate numbers: no names, e-mails, addresses or texts of citizens (GDPR decision
 *   of the PO, 19. 12. 2026: council members get aggregates only). Detailed lists stay in the staff tools.
 * - One generic shape for every report: { title, from, to, sections: [{ title, kind: 'stats'|'table', ... }] }, so the
 *   web view, printing and the CSV export share one renderer.
 * - The period is given in local dates (Europe/Bratislava). Columns stored in UTC (created_at, traffic hours) are
 *   compared with UTC bounds of the local days.
 */
const { TZ, nowLocal, addDays } = require('./time');
const { WASTE_TYPES } = require('./waste');
const { STATUS: FILING_STATUS } = require('./filings');

const PODNET_STATUS = { prijaty: 'Prijatý', v_rieseni: 'V riešení', na_zastupitelstvo: 'Zaradený na zastupiteľstvo', vybaveny: 'Vybavený', odlozeny: 'Odložený' };
const OWNER_TYPES = { person: 'Občania', business_fo: 'Podnikatelia – FO', business_po: 'Firmy – PO' };
const KINDS = {
  visits: 'Vybavení ľudia na úrade',
  podnety: 'Podnety občanov',
  filings: 'Podateľňa',
  deadlines: 'Lehoty a čas vybavenia',
  waste: 'Odpady a poplatky',
  eservices: 'Využívanie elektronických služieb',
  traffic: 'Doprava na vstupoch do obce',
};
const MAX_DAYS = 731;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (d) => DATE_RE.test(d) && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
const daysBetween = (a, b) => Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 864e5);

// Offset of local time against UTC in minutes for a local date (taken at noon; DST changes happen at night).
function tzOffsetMin(date) {
  const noon = new Date(date + 'T12:00:00Z');
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(noon);
  const [h, m] = local.split(':').map(Number);
  return (h * 60 + m) - 12 * 60;
}
// UTC timestamp 'YYYY-MM-DD HH:MM:SS' of local midnight that starts the given local date
function utcStartOf(date) {
  const t = new Date(date + 'T00:00:00Z').getTime() - tzOffsetMin(date) * 60e3;
  return new Date(t).toISOString().slice(0, 19).replace('T', ' ');
}
const pct = (part, total) => (total ? Math.round((part / total) * 100) : null);
const round1 = (n) => (n === null || n === undefined ? null : Math.round(n * 10) / 10);
const payers = (n) => `${n} ${n === 1 ? 'platiteľ' : n >= 2 && n <= 4 ? 'platitelia' : 'platiteľov'}`;
const eur = (cents) => (cents / 100).toFixed(2).replace('.', ',') + ' €';
const csvCell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // Excel must not run a formula
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

module.exports = function register({ route, need, json, HttpError, db, audit, feeFor }) {
  const q = (sql) => db.prepare(sql);
  const needReader = (ctx) => need(ctx, 'admin', 'mayor', 'deputy');

  function readPeriod(params) {
    const today = nowLocal().date;
    const from = params.get('from') || today.slice(0, 8) + '01';
    const to = params.get('to') || today;
    if (!validDate(from) || !validDate(to)) throw new HttpError(400, 'Neplatný dátum.');
    if (from > to) throw new HttpError(400, 'Dátum „od“ je po dátume „do“.');
    if (daysBetween(from, to) > MAX_DAYS) throw new HttpError(400, 'Obdobie môže mať najviac 2 roky.');
    return { from, to, days: daysBetween(from, to) + 1, utcFrom: utcStartOf(from), utcTo: utcStartOf(addDays(to, 1)) };
  }
  const stats = (title, items, note) => ({ title, kind: 'stats', items, note });
  const table = (title, cols, rows, note) => ({ title, kind: 'table', cols, rows, note });

  // ---------------------------------------------------------------- reports
  const BUILD = {
    visits(p) {
      const where = 'b.date BETWEEN ? AND ?';
      const t = q(`SELECT COUNT(*) total, SUM(status = 'done') done, SUM(status = 'no_show') no_show, SUM(status = 'cancelled') cancelled,
          SUM(status = 'done' AND b.citizen_id IS NOT NULL AND b.created_by = b.citizen_id) online,
          AVG(CASE WHEN status = 'done' AND left_min IS NOT NULL AND arrived_min IS NOT NULL THEN left_min - arrived_min END) visit_min
        FROM bookings b WHERE ${where}`).get(p.from, p.to);
      const daysOpen = q(`SELECT COUNT(DISTINCT date) c FROM bookings b WHERE ${where} AND status = 'done'`).get(p.from, p.to).c;
      const byDay = q(`SELECT date, COUNT(*) c FROM bookings b WHERE ${where} AND status = 'done' GROUP BY date ORDER BY date`).all(p.from, p.to);
      const busiest = byDay.reduce((m, r) => (r.c > (m?.c ?? 0) ? r : m), null);
      const byService = q(`SELECT d.name department, s.name service, SUM(b.status = 'done') done, SUM(b.status = 'no_show') no_show, SUM(b.status = 'cancelled') cancelled
        FROM bookings b JOIN services s ON s.id = b.service_id JOIN departments d ON d.id = s.department_id WHERE ${where}
        GROUP BY s.id ORDER BY d.sort, d.name, s.name`).all(p.from, p.to);
      return [
        stats('Súhrn', [
          ['Vybavení ľudia', t.done ?? 0],
          ['Priemerne za úradný deň', daysOpen ? round1((t.done ?? 0) / daysOpen) : null],
          ['Najviac za deň', busiest ? `${busiest.c} (${busiest.date})` : null],
          ['Objednaní online', t.done ? `${t.online} (${pct(t.online, t.done)} %)` : 0],
          ['Neprišli', t.no_show ?? 0],
          ['Zrušené termíny', t.cancelled ?? 0],
          ['Priemerná dĺžka návštevy (min)', t.visit_min === null ? null : Math.round(t.visit_min)],
        ], 'Vybavený = termín označený ako „vybavené“. Online = termín si občan rezervoval sám na webe; ostatné zapísal úrad (telefón, osobne).'),
        table('Vybavení ľudia po dňoch', ['Deň', 'Vybavení'], byDay.map((r) => [r.date, r.c])),
        table('Podľa oddelenia a služby', ['Oddelenie', 'Služba', 'Vybavení', 'Neprišli', 'Zrušené'], byService.map((r) => [r.department, r.service, r.done, r.no_show, r.cancelled])),
      ];
    },

    podnety(p) {
      const where = 'created_at >= ? AND created_at < ? AND hidden = 0';
      const total = q(`SELECT COUNT(*) c FROM podnety WHERE ${where}`).get(p.utcFrom, p.utcTo).c;
      const byStatus = q(`SELECT status, COUNT(*) c FROM podnety WHERE ${where} GROUP BY status`).all(p.utcFrom, p.utcTo);
      const sMap = Object.fromEntries(byStatus.map((r) => [r.status, r.c]));
      // podnety keep only the time of the last change; for closed ones it is the time they were closed
      const closed = q(`SELECT COUNT(*) c, AVG(julianday(updated_at) - julianday(created_at)) d FROM podnety
        WHERE status IN ('vybaveny','odlozeny') AND updated_at >= ? AND updated_at < ? AND hidden = 0`).get(p.utcFrom, p.utcTo);
      const byCat = q(`SELECT category, COUNT(*) c, SUM(status = 'vybaveny') done, SUM(status IN ('prijaty','v_rieseni','na_zastupitelstvo')) open
        FROM podnety WHERE ${where} GROUP BY category ORDER BY c DESC`).all(p.utcFrom, p.utcTo);
      const open = q("SELECT COUNT(*) c FROM podnety WHERE status IN ('prijaty','v_rieseni','na_zastupitelstvo') AND hidden = 0").get().c;
      return [
        stats('Súhrn', [
          ['Prijaté podnety', total],
          ['Uzavreté v období', closed.c],
          ['Priemerný čas do uzavretia (dni)', round1(closed.d)],
          ['Momentálne otvorené (všetky)', open],
        ], 'Čas do uzavretia sa počíta od prijatia po poslednú zmenu stavu podnetu.'),
        table('Prijaté podľa stavu', ['Stav', 'Počet'], Object.entries(PODNET_STATUS).map(([k, label]) => [label, sMap[k] ?? 0])),
        table('Prijaté podľa kategórie', ['Kategória', 'Spolu', 'Vybavené', 'Otvorené'], byCat.map((r) => [r.category, r.c, r.done, r.open])),
      ];
    },

    filings(p) {
      const recv = 'f.created_at >= ? AND f.created_at < ?';
      const total = q(`SELECT COUNT(*) c FROM filings f WHERE ${recv}`).get(p.utcFrom, p.utcTo).c;
      const byStatus = Object.fromEntries(q(`SELECT status, COUNT(*) c FROM filings f WHERE ${recv} GROUP BY status`).all(p.utcFrom, p.utcTo).map((r) => [r.status, r.c]));
      const closed = q(`SELECT COUNT(*) c, AVG(julianday(closed_at) - julianday(created_at)) d,
          SUM(date(closed_at) <= due_date) on_time FROM filings WHERE closed_at >= ? AND closed_at < ?`).get(p.utcFrom, p.utcTo);
      const today = nowLocal().date;
      const overdue = q(`SELECT COUNT(*) c FROM filings WHERE status NOT IN ('vybavene','odlozene') AND due_date < ?`).get(today).c;
      const byDep = q(`SELECT COALESCE(d.name, 'Spoločný zoznam (bez oddelenia)') department,
          SUM(f.created_at >= ? AND f.created_at < ?) received,
          SUM(f.closed_at >= ? AND f.closed_at < ?) closed,
          SUM(f.closed_at >= ? AND f.closed_at < ? AND date(f.closed_at) <= f.due_date) on_time,
          AVG(CASE WHEN f.closed_at >= ? AND f.closed_at < ? THEN julianday(f.closed_at) - julianday(f.created_at) END) avg_days,
          SUM(f.status NOT IN ('vybavene','odlozene') AND f.due_date < ?) overdue
        FROM filings f LEFT JOIN departments d ON d.id = f.department_id GROUP BY f.department_id ORDER BY department`)
        .all(p.utcFrom, p.utcTo, p.utcFrom, p.utcTo, p.utcFrom, p.utcTo, p.utcFrom, p.utcTo, today)
        .filter((r) => r.received || r.closed || r.overdue);
      return [
        stats('Súhrn', [
          ['Prijaté podania', total],
          ['Uzavreté v období', closed.c],
          ['Uzavreté v lehote', closed.c ? `${closed.on_time} (${pct(closed.on_time, closed.c)} %)` : 0],
          ['Priemerný čas vybavenia (dni)', round1(closed.d)],
          ['Momentálne po lehote', overdue],
        ], 'Uzavreté = vybavené alebo odložené.'),
        table('Prijaté podľa stavu', ['Stav', 'Počet'], Object.entries(FILING_STATUS).map(([k, label]) => [k === 'caka_na_obcana' ? 'Čaká na občana' : label, byStatus[k] ?? 0])),
        table('Podľa oddelenia', ['Oddelenie', 'Prijaté', 'Uzavreté', 'V lehote', 'Priemer dní', 'Teraz po lehote'],
          byDep.map((r) => [r.department, r.received, r.closed, r.closed ? `${pct(r.on_time, r.closed)} %` : '', round1(r.avg_days) ?? '', r.overdue])),
      ];
    },

    deadlines(p) {
      // month by month inside the period: podania (with deadlines) and podnety (time to close)
      const months = [];
      for (let m = p.from.slice(0, 7); m <= p.to.slice(0, 7);) {
        months.push(m);
        const [y, mo] = m.split('-').map(Number);
        m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
      }
      const rows = months.map((m) => {
        const a = m + '-01' < p.from ? p.from : m + '-01';
        const lastDay = addDays((m.slice(5) === '12' ? `${+m.slice(0, 4) + 1}-01` : `${m.slice(0, 5)}${String(+m.slice(5) + 1).padStart(2, '0')}`) + '-01', -1);
        const b = lastDay > p.to ? p.to : lastDay;
        const ua = utcStartOf(a); const ub = utcStartOf(addDays(b, 1));
        const f = q(`SELECT COUNT(*) c, SUM(date(closed_at) <= due_date) on_time, AVG(julianday(closed_at) - julianday(created_at)) d
          FROM filings WHERE closed_at >= ? AND closed_at < ?`).get(ua, ub);
        const pn = q(`SELECT COUNT(*) c, AVG(julianday(updated_at) - julianday(created_at)) d FROM podnety
          WHERE status IN ('vybaveny','odlozeny') AND hidden = 0 AND updated_at >= ? AND updated_at < ?`).get(ua, ub);
        return [m, f.c, f.c ? `${pct(f.on_time, f.c)} %` : '', round1(f.d) ?? '', pn.c, round1(pn.d) ?? ''];
      });
      const all = q(`SELECT COUNT(*) c, SUM(date(closed_at) <= due_date) on_time FROM filings WHERE closed_at >= ? AND closed_at < ?`).get(p.utcFrom, p.utcTo);
      return [
        stats('Súhrn', [
          ['Podania uzavreté v lehote', all.c ? `${pct(all.on_time, all.c)} % (${all.on_time} z ${all.c})` : null],
          ['Momentálne po lehote', q("SELECT COUNT(*) c FROM filings WHERE status NOT IN ('vybavene','odlozene') AND due_date < ?").get(nowLocal().date).c],
        ], 'Lehotu majú podania z podateľne. Podnety lehotu nemajú, uvádza sa iba čas do uzavretia.'),
        table('Po mesiacoch', ['Mesiac', 'Podania uzavreté', 'V lehote', 'Priemer dní (podania)', 'Podnety uzavreté', 'Priemer dní (podnety)'], rows),
      ];
    },

    waste(p) {
      const names = Object.fromEntries(WASTE_TYPES.map((t) => [t.code, t.name]));
      const prevFrom = `${+p.from.slice(0, 4) - 1}${p.from.slice(4)}`;
      const prevTo = `${+p.to.slice(0, 4) - 1}${p.to.slice(4)}`;
      const kg = (a, b) => Object.fromEntries(q(`SELECT waste_type t, ROUND(SUM(weight_kg), 1) kg FROM waste_weighings WHERE collected_on BETWEEN ? AND ? GROUP BY waste_type`).all(a, b).map((r) => [r.t, r.kg]));
      const now = kg(p.from, p.to); const prev = kg(prevFrom, prevTo);
      const types = WASTE_TYPES.map((t) => t.code).filter((c) => now[c] || prev[c]);
      const sum = (o) => round1(Object.values(o).reduce((a, v) => a + v, 0));
      const byMonth = q(`SELECT substr(collected_on, 1, 7) m, waste_type t, ROUND(SUM(weight_kg), 1) kg FROM waste_weighings
        WHERE collected_on BETWEEN ? AND ? GROUP BY m, t ORDER BY m`).all(p.from, p.to);
      const monthRows = [...new Set(byMonth.map((r) => r.m))].map((m) => [m, ...types.map((t) => byMonth.find((r) => r.m === m && r.t === t)?.kg ?? 0)]);
      const bins = q('SELECT COUNT(*) total, SUM(owner_id IS NOT NULL) assigned FROM waste_bins').get();
      const owners = q('SELECT owner_type t, COUNT(*) c FROM waste_owners GROUP BY owner_type').all();
      // fees for the calendar year of the end of the period (the formula is temporary until the VZN, see waste-fees.js)
      const year = +p.to.slice(0, 4);
      let fee = 0; let paid = 0; let arrears = 0; let arrearsN = 0; let over = 0; let overN = 0; let unpaid = 0;
      for (const { id } of q('SELECT id FROM waste_owners').all()) {
        const f = feeFor(id, year);
        fee += f.total_cents;
        if (f.paid_cents === null) { if (f.total_cents > 0) unpaid += 1; continue; }
        paid += f.paid_cents;
        if (f.balance_cents > 0) { arrears += f.balance_cents; arrearsN += 1; } else if (f.balance_cents < 0) { over -= f.balance_cents; overN += 1; }
      }
      return [
        stats('Súhrn', [
          ['Odpad spolu (kg)', sum(now)],
          ['Rovnaké obdobie minulý rok (kg)', sum(prev) || null],
          ['Zmena oproti minulému roku', sum(prev) ? `${Math.round(((sum(now) - sum(prev)) / sum(prev)) * 100)} %` : null],
          ['Nádoby (priradené / spolu)', `${bins.assigned ?? 0} / ${bins.total}`],
          ...owners.map((o) => [`Platitelia – ${OWNER_TYPES[o.t] ?? o.t}`, o.c]),
        ]),
        table('Podľa druhu odpadu (kg)', ['Druh', 'Obdobie', 'Minulý rok', 'Zmena'],
          types.map((t) => [names[t] ?? t, now[t] ?? 0, prev[t] ?? 0, prev[t] ? `${Math.round((((now[t] ?? 0) - prev[t]) / prev[t]) * 100)} %` : ''])),
        table('Po mesiacoch (kg)', ['Mesiac', ...types.map((t) => names[t] ?? t)], monthRows),
        stats(`Poplatky za rok ${year}`, [
          ['Predpis poplatkov spolu', eur(fee)],
          ['Zaplatené spolu', eur(paid)],
          ['Nedoplatky spolu', `${eur(arrears)} (${payers(arrearsN)})`],
          ['Preplatky spolu', `${eur(over)} (${payers(overN)})`],
          ['Platitelia bez zapísanej platby', unpaid],
        ], 'Výpočet poplatku je dočasný, kým obec nedodá vzorec podľa VZN. Uvádzajú sa iba súčty, nie jednotliví platitelia.'),
      ];
    },

    eservices(p) {
      const u = q(`SELECT COUNT(*) total, SUM(email_verified_at IS NOT NULL) verified, SUM(created_at >= ? AND created_at < ?) new
        FROM users WHERE role = 'citizen' AND active = 1`).get(p.utcFrom, p.utcTo);
      const b = q(`SELECT COUNT(*) c, SUM(citizen_id IS NOT NULL AND created_by = citizen_id) online FROM bookings
        WHERE date BETWEEN ? AND ? AND status <> 'cancelled'`).get(p.from, p.to);
      const f = q('SELECT COUNT(*) c FROM filings WHERE created_at >= ? AND created_at < ?').get(p.utcFrom, p.utcTo).c;
      const pn = q('SELECT COUNT(*) c, SUM(citizen_id IS NOT NULL) signed FROM podnety WHERE created_at >= ? AND created_at < ? AND hidden = 0').get(p.utcFrom, p.utcTo);
      const paired = q('SELECT COUNT(DISTINCT owner_id) owners, (SELECT COUNT(*) FROM waste_owners) total FROM waste_owner_accounts').get();
      return [
        stats('Kontá občanov', [
          ['Aktívne kontá občanov', u.total],
          ['S overeným e-mailom', u.verified ?? 0],
          ['Nové kontá v období', u.new ?? 0],
        ]),
        stats('Služby v období', [
          ['Termíny na úrade', b.c],
          ['Z toho objednané online', b.c ? `${b.online} (${pct(b.online, b.c)} %)` : 0],
          ['Podania cez elektronickú podateľňu', f],
          ['Podnety', pn.c],
          ['Z toho od prihlásených občanov', pn.c ? `${pn.signed} (${pct(pn.signed, pn.c)} %)` : 0],
          ['Platitelia za odpad spárovaní s kontom', paired.total ? `${paired.owners} z ${paired.total} (${pct(paired.owners, paired.total)} %)` : 0],
        ], 'Počty pochádzajú iba z údajov portálu; návštevníci webu sa nesledujú.'),
      ];
    },

    traffic(p) {
      const a = p.utcFrom.slice(0, 13); const b = p.utcTo.slice(0, 13);
      const byEntry = q('SELECT entry, SUM(cars) cars, SUM(trucks) trucks FROM traffic WHERE hour >= ? AND hour < ? GROUP BY entry ORDER BY entry').all(a, b);
      const cars = byEntry.reduce((s, r) => s + r.cars, 0); const trucks = byEntry.reduce((s, r) => s + r.trucks, 0);
      const byDay = q('SELECT substr(hour, 1, 10) day, SUM(cars + trucks) v FROM traffic WHERE hour >= ? AND hour < ? GROUP BY day').all(a, b);
      const top = byDay.reduce((m, r) => (r.v > (m?.v ?? 0) ? r : m), null);
      const byMonth = q('SELECT substr(hour, 1, 7) m, SUM(cars) cars, SUM(trucks) trucks FROM traffic WHERE hour >= ? AND hour < ? GROUP BY m ORDER BY m').all(a, b);
      return [
        stats('Súhrn', [
          ['Vozidlá spolu', cars + trucks],
          ['Z toho nákladné', trucks ? `${trucks} (${pct(trucks, cars + trucks)} %)` : 0],
          ['Priemerne za deň', byDay.length ? Math.round((cars + trucks) / byDay.length) : null],
          ['Najrušnejší deň', top ? `${top.day} (${top.v})` : null],
        ], 'Údaje zo zariadení na vstupoch do obce; dni bez údajov sa do priemeru nepočítajú.'),
        table('Podľa vstupu', ['Vstup', 'Osobné', 'Nákladné', 'Spolu'], byEntry.map((r) => [r.entry, r.cars, r.trucks, r.cars + r.trucks])),
        table('Po mesiacoch', ['Mesiac', 'Osobné', 'Nákladné', 'Spolu'], byMonth.map((r) => [r.m, r.cars, r.trucks, r.cars + r.trucks])),
      ];
    },
  };

  function toCsv(r) {
    const lines = [[r.title], [`Obdobie: ${r.from} – ${r.to}`], []];
    for (const s of r.sections) {
      lines.push([s.title]);
      if (s.kind === 'stats') for (const [k, v] of s.items) lines.push([k, v]);
      else { lines.push(s.cols); for (const row of s.rows) lines.push(row); }
      if (s.note) lines.push([s.note]);
      lines.push([]);
    }
    return '﻿' + lines.map((l) => l.map(csvCell).join(';')).join('\r\n');
  }

  route('GET', '/api/reports', (ctx) => {
    needReader(ctx);
    json(ctx.res, 200, { kinds: Object.entries(KINDS).map(([id, title]) => ({ id, title })), maxDays: MAX_DAYS });
  });

  route('GET', '/api/reports/:kind', (ctx) => {
    const u = needReader(ctx);
    const kind = ctx.params.kind;
    if (!KINDS[kind]) throw new HttpError(404, 'Neznámy report.');
    const p = readPeriod(ctx.url.searchParams);
    const report = { kind, title: KINDS[kind], from: p.from, to: p.to, days: p.days, generatedAt: new Date().toISOString(), sections: BUILD[kind](p) };
    if (ctx.url.searchParams.get('format') === 'csv') {
      audit(u.id, 'report.export', `${kind} ${p.from} – ${p.to}`);
      ctx.res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="report-${kind}-${p.from}-${p.to}.csv"`, 'Cache-Control': 'no-store' });
      ctx.res.end(toCsv(report));
      return;
    }
    json(ctx.res, 200, report);
  });
};

module.exports.KINDS = KINDS;
