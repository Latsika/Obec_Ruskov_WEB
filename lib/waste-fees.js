'use strict';
/*
 * Poplatky za odpad: veľkosti nádob, ceny na rok, zaplatené sumy a výpočet preplatku alebo nedoplatku.
 * - Ceny a zaplatené sumy zadáva admin alebo zamestnanec; nádoby priraďuje iba admin (lib/waste.js).
 * - Výpočet je DOČASNÝ a celý vo funkcii computeFee(); presný vzorec dodá obec (VZN) a nahradí sa iba táto funkcia.
 * - Peniaze sa počítajú v celých číslach: ceny v desaťtisícinách eura (price_e4), sumy v centoch.
 */
const BIN_SIZES = [110, 120, 240, 1100];
const PRICE_ITEMS = [
  ...BIN_SIZES.map((s) => ({ item: `handling_${s}`, label: `Manipulácia s nádobou ${s} l (€ za jeden vývoz)` })),
  { item: 'chip', label: 'Správa čipu (€ za nádobu na rok)' },
  { item: 'per_kg', label: 'Odpad podľa hmotnosti (€ za kg)' },
];
const MAX_PRICE_EUR = 100_000;

// Dočasný vzorec: za každú nádobu (počet vývozov × cena za manipuláciu podľa veľkosti + ročný poplatok za čip)
// + odvážené kg × cena za kg. Vstup: nádoby s počtom vývozov a kg za rok, ceny { item: price_e4 }.
function computeFee(bins, prices) {
  const lines = bins.map((b) => {
    const handlingE4 = b.size_l ? (prices[`handling_${b.size_l}`] ?? 0) * b.collections : 0;
    const chipE4 = prices.chip ?? 0;
    const kgE4 = Math.round((prices.per_kg ?? 0) * b.kg);
    return { code: b.code, size_l: b.size_l, collections: b.collections, kg: b.kg, missingSize: !b.size_l,
      handling_cents: Math.round(handlingE4 / 100), chip_cents: Math.round(chipE4 / 100), kg_cents: Math.round(kgE4 / 100) };
  });
  for (const l of lines) l.total_cents = l.handling_cents + l.chip_cents + l.kg_cents;
  return { lines, total_cents: lines.reduce((a, l) => a + l.total_cents, 0) };
}

// "12,50" / "12.5" / 12.5 → desaťtisíciny eura; null pri neplatnej hodnote
function parseEuroE4(v) {
  const s = String(v ?? '').trim().replace(/\s/g, '').replace('€', '').replace(',', '.');
  if (!/^\d+(\.\d{1,4})?$/.test(s)) return null;
  const n = Math.round(Number(s) * 10000);
  return n <= MAX_PRICE_EUR * 10000 ? n : null;
}

module.exports = function register({ route, need, json, HttpError, readJson, db, audit }) {
  const q = (sql) => db.prepare(sql);
  const needStaff = (ctx) => need(ctx, 'admin', 'employee');
  const readYear = (v) => { const y = Number(v); if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new HttpError(400, 'Neplatný rok.'); return y; };
  const pricesFor = (year) => Object.fromEntries(q('SELECT item, price_e4 FROM waste_prices WHERE year = ?').all(year).map((r) => [r.item, r.price_e4]));

  // Ročný prehľad pre jedného občana: nádoby, vývozy a kg za rok, výpočet, zaplatené, rozdiel.
  function feeFor(userId, year) {
    const bins = q(`SELECT b.code, b.size_l, b.chip_no,
        (SELECT COUNT(*) FROM waste_weighings w WHERE w.bin_code = b.code AND w.collected_on BETWEEN ? AND ?) collections,
        (SELECT COALESCE(ROUND(SUM(weight_kg), 1), 0) FROM waste_weighings w WHERE w.bin_code = b.code AND w.collected_on BETWEEN ? AND ?) kg
      FROM waste_bins b WHERE b.user_id = ? ORDER BY b.code`).all(`${year}-01-01`, `${year}-12-31`, `${year}-01-01`, `${year}-12-31`, userId);
    const prices = pricesFor(year);
    const pricesSet = PRICE_ITEMS.some((p) => prices[p.item] !== undefined);
    const fee = computeFee(bins, prices);
    fee.lines.forEach((l, i) => { l.chip_no = bins[i].chip_no ?? null; }); // číslo čipu iba na zobrazenie, výpočet ho nepotrebuje
    const paid = q('SELECT paid_cents FROM waste_payments WHERE user_id = ? AND year = ?').get(userId, year)?.paid_cents ?? null;
    // kladný rozdiel = nedoplatok (občan má doplatiť), záporný = preplatok
    return { year, pricesSet, ...fee, paid_cents: paid, balance_cents: paid === null ? null : fee.total_cents - paid };
  }

  // ------------------------------------------------------------ ceny na rok
  route('GET', '/api/waste/prices', (ctx) => {
    needStaff(ctx);
    const year = readYear(ctx.url.searchParams.get('year') || new Date().getFullYear());
    const prices = pricesFor(year);
    const years = q('SELECT DISTINCT year FROM waste_prices ORDER BY year DESC').all().map((r) => r.year);
    json(ctx.res, 200, { year, years, items: PRICE_ITEMS.map((p) => ({ ...p, price_e4: prices[p.item] ?? null })) });
  });
  // Body: { year, prices: { handling_110: "1,20", …, chip, per_kg } } – prázdna hodnota položku zmaže
  route('PUT', '/api/waste/prices', async (ctx) => {
    const user = needStaff(ctx); const b = await readJson(ctx.req); const year = readYear(b.year);
    const changes = [];
    for (const { item } of PRICE_ITEMS) {
      const raw = b.prices?.[item];
      if (raw === undefined) continue;
      if (raw === '' || raw === null) { changes.push([item, null]); continue; }
      const e4 = parseEuroE4(raw);
      if (e4 === null) throw new HttpError(400, `Neplatná cena „${String(raw).slice(0, 20)}“. Zadajte číslo v eurách, napr. 1,20.`);
      changes.push([item, e4]);
    }
    db.exec('BEGIN');
    try {
      for (const [item, e4] of changes) {
        if (e4 === null) q('DELETE FROM waste_prices WHERE year = ? AND item = ?').run(year, item);
        else q(`INSERT INTO waste_prices (year, item, price_e4, updated_by) VALUES (?,?,?,?)
          ON CONFLICT (year, item) DO UPDATE SET price_e4 = excluded.price_e4, updated_by = excluded.updated_by, updated_at = datetime('now')`).run(year, item, e4, user.id);
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(user.id, 'waste.prices', `${year}: ${changes.map(([i, e4]) => `${i}=${e4 === null ? '—' : (e4 / 10000).toFixed(4)}`).join(', ')}`);
    json(ctx.res, 200, { ok: true });
  });

  // ------------------------------------------------------------ občan podľa e-mailu (úrad): nádoby, výpočet, zaplatené
  route('GET', '/api/waste/citizen', (ctx) => {
    needStaff(ctx);
    const email = String(ctx.url.searchParams.get('email') || '').trim().toLowerCase();
    const year = readYear(ctx.url.searchParams.get('year') || new Date().getFullYear());
    const u = q("SELECT id, name, email FROM users WHERE email = ? AND role = 'citizen' AND active = 1 AND email_verified_at IS NOT NULL").get(email);
    if (!u) throw new HttpError(404, 'Občan s týmto e-mailom neexistuje alebo nemá overený e-mail.');
    // história čipov jeho nádob (vymenené čipy sú zablokované)
    const chipHistory = q(`SELECT h.bin_code, h.chip_no, h.reason, h.note, h.replaced_by, h.created_at FROM waste_chip_history h
      JOIN waste_bins b ON b.code = h.bin_code WHERE b.user_id = ? ORDER BY h.id DESC`).all(u.id);
    json(ctx.res, 200, { user: u, fee: feeFor(u.id, year), chipHistory });
  });

  // Body: { user_id, year, paid: "120,00" } – zaplatená suma za rok; prázdna hodnota záznam zmaže
  route('PUT', '/api/waste/payments', async (ctx) => {
    const user = needStaff(ctx); const b = await readJson(ctx.req); const year = readYear(b.year);
    const cit = q("SELECT id FROM users WHERE id = ? AND role = 'citizen'").get(Number(b.user_id));
    if (!cit) throw new HttpError(404, 'Občan neexistuje.');
    if (b.paid === '' || b.paid === null) {
      q('DELETE FROM waste_payments WHERE user_id = ? AND year = ?').run(cit.id, year);
      audit(user.id, 'waste.payment', `#${cit.id} ${year}: zmazané`);
    } else {
      const e4 = parseEuroE4(b.paid);
      if (e4 === null || e4 % 100) throw new HttpError(400, 'Zadajte sumu v eurách s najviac dvoma desatinnými miestami, napr. 120,50.');
      q(`INSERT INTO waste_payments (user_id, year, paid_cents, updated_by) VALUES (?,?,?,?)
        ON CONFLICT (user_id, year) DO UPDATE SET paid_cents = excluded.paid_cents, updated_by = excluded.updated_by, updated_at = datetime('now')`).run(cit.id, year, e4 / 100, user.id);
      audit(user.id, 'waste.payment', `#${cit.id} ${year}: ${(e4 / 10000).toFixed(2)} €`);
    }
    json(ctx.res, 200, { ok: true, fee: feeFor(cit.id, year) });
  });

  // ------------------------------------------------------------ občan: môj poplatok
  route('GET', '/api/waste/my-fee', (ctx) => {
    const user = need(ctx);
    json(ctx.res, 200, feeFor(user.id, readYear(ctx.url.searchParams.get('year') || new Date().getFullYear())));
  });

  return { feeFor };
};
module.exports.computeFee = computeFee;
module.exports.parseEuroE4 = parseEuroE4;
module.exports.BIN_SIZES = BIN_SIZES;
