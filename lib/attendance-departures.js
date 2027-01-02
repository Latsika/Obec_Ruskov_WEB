'use strict';
/**
 * Kinds of departure the kiosk offers (PO decision of 2027-01-02). The admin adds, renames, sorts, hides and deletes them
 * and enters the code of the municipality's payroll system.
 * - "out" and "trip_out" are fixed: the worked time depends on them, so only their name, code and order change.
 * - A personal departure belongs to a kind of time; the kind decides about the approval and the document.
 * - A departure that was already used is only hidden, because attendance records are kept for years and refer to it.
 */
const crypto = require('node:crypto');

const FIXED = ['out', 'trip_out'];
/** Kinds a personal departure may belong to: not work, not vacation (counted in days), not recorded by payroll (PN). */
const KIND_SQL = "active = 1 AND rule IN ('approve','report') AND work = 0 AND vacation = 0";

module.exports = function register({ route, need, json, HttpError, readJson, db, audit, sec }) {
  const q = (sql) => db.prepare(sql);
  const bad = (msg) => new HttpError(400, msg);

  const get = (key) => q('SELECT * FROM att_departures WHERE key = ?').get(String(key));
  const isUsed = (key) => !!q('SELECT 1 FROM att_punches WHERE reason = ? LIMIT 1').get(key);
  const personal = () => q("SELECT key, name FROM att_departures WHERE event = 'personal' AND active = 1 ORDER BY sort, name").all();
  const nameOf = (key) => get(key)?.name || 'Osobný odchod';

  const overview = () => ({
    departures: q(`SELECT d.key, d.event, d.name, d.kind_id, k.name kind, d.pay_code, d.sort, d.active
      FROM att_departures d LEFT JOIN att_time_kinds k ON k.id = d.kind_id ORDER BY d.sort, d.name`).all()
      .map((d) => ({ ...d, fixed: FIXED.includes(d.key), used: isUsed(d.key) })),
    kinds: q(`SELECT id, name, rule, needs_doc FROM att_time_kinds WHERE ${KIND_SQL} ORDER BY sort, name`).all(),
  });

  function readDeparture(b, old) {
    const name = sec.cleanText(b.name, 40);
    if (!name) throw bad('Zadajte názov odchodu.');
    if (q('SELECT 1 FROM att_departures WHERE name = ? COLLATE NOCASE AND key <> ?').get(name, old?.key || '')) throw bad('Odchod s týmto názvom už existuje.');
    const sort = Number.isInteger(Number(b.sort)) ? Math.min(Math.max(Number(b.sort), 0), 999) : 0;
    const d = { name, sort, pay_code: sec.cleanText(b.pay_code, 20), active: b.active === false || b.active === 0 ? 0 : 1, kind_id: Number(b.kind_id) };
    if (old && FIXED.includes(old.key)) return { ...d, active: 1, kind_id: old.kind_id };
    const keepsKind = old && old.kind_id === d.kind_id; // a kind hidden later stays with the departure
    if (!keepsKind && !q(`SELECT 1 FROM att_time_kinds WHERE id = ? AND ${KIND_SQL}`).get(d.kind_id)) throw bad('Vyberte druh času, pod ktorý odchod patrí.');
    return d;
  }

  route('GET', '/api/attendance/departures', (ctx) => {
    need(ctx, 'admin');
    json(ctx.res, 200, overview());
  });

  route('POST', '/api/attendance/departures', async (ctx) => {
    const u = need(ctx, 'admin');
    const d = readDeparture(await readJson(ctx.req), null);
    const key = `d${crypto.randomBytes(6).toString('hex')}`;
    q("INSERT INTO att_departures (key, event, name, kind_id, pay_code, sort, active) VALUES (?, 'personal', ?,?,?,?,?)").run(key, d.name, d.kind_id, d.pay_code, d.sort, d.active);
    audit(u.id, 'attendance.departure', `nový: ${d.name}${d.pay_code ? ` (kód ${d.pay_code})` : ''}`);
    json(ctx.res, 201, { key, ...overview() });
  });

  route('PUT', '/api/attendance/departures/:key', async (ctx) => {
    const u = need(ctx, 'admin');
    const old = get(ctx.params.key);
    if (!old) throw new HttpError(404, 'Odchod neexistuje.');
    const d = readDeparture(await readJson(ctx.req), old);
    q('UPDATE att_departures SET name = ?, kind_id = ?, pay_code = ?, sort = ?, active = ? WHERE key = ?').run(d.name, d.kind_id, d.pay_code, d.sort, d.active, old.key);
    audit(u.id, 'attendance.departure', `${old.name} → ${d.name}, kód „${old.pay_code}“ → „${d.pay_code}“${old.active !== d.active ? (d.active ? ' (zobrazený)' : ' (skrytý)') : ''}`);
    json(ctx.res, 200, overview());
  });

  route('DELETE', '/api/attendance/departures/:key', (ctx) => {
    const u = need(ctx, 'admin');
    const old = get(ctx.params.key);
    if (!old) throw new HttpError(404, 'Odchod neexistuje.');
    if (FIXED.includes(old.key)) throw bad('Tento odchod sa nedá zmazať, závisí od neho výpočet odpracovaného času.');
    const used = isUsed(old.key);
    if (used) q('UPDATE att_departures SET active = 0 WHERE key = ?').run(old.key);
    else q('DELETE FROM att_departures WHERE key = ?').run(old.key);
    audit(u.id, 'attendance.departure_delete', `${old.name}${used ? ' (použitý, iba skrytý)' : ''}`);
    json(ctx.res, 200, { removed: !used, ...overview() });
  });

  return { get, personal, nameOf };
};
