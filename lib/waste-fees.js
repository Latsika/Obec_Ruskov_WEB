'use strict';
/*
 * Poplatky za odpad: veľkosti nádob, ceny na rok, zaplatené sumy a výpočet preplatku alebo nedoplatku.
 * - Ceny a zaplatené sumy zadáva admin alebo zamestnanec. Nádoby a platby patria majiteľovi (lib/waste-owners.js),
 *   občan ich vidí cez spárovanie svojho konta s majiteľom.
 * - Výpočet je DOČASNÝ a celý vo funkcii computeFee(); presný vzorec dodá obec (VZN) a nahradí sa iba táto funkcia.
 * - Peniaze sa počítajú v celých číslach: ceny v desaťtisícinách eura (price_e4), sumy v centoch.
 * - Cenník má kategórie podľa typu platiteľa (občan, podnikateľ – FO, firma – PO). Kategória podnikateľov používa ceny
 *   občanov, kým úrad nezapne vlastné ceny (waste_price_own). Ročný paušál sa pripočíta raz za platiteľa.
 */
const { ownerLabel, ownerAddress, OWNER_TYPE_LABELS } = require('./waste-owners');

const BIN_SIZES = [110, 120, 240, 1100];
const PRICE_ITEMS = [
  ...BIN_SIZES.map((s) => ({ item: `handling_${s}`, label: `Manipulácia s nádobou ${s} l (€ za jeden vývoz)` })),
  { item: 'chip', label: 'Správa čipu (€ za nádobu na rok)' },
  { item: 'per_kg', label: 'Odpad podľa hmotnosti (€ za kg)' },
  { item: 'flat', label: 'Ročný paušál (€ za platiteľa na rok, nepovinné)' },
];
const PRICE_CATEGORIES = [
  { category: 'person', label: 'Občan' },
  { category: 'business_fo', label: 'Podnikateľ – fyzická osoba' },
  { category: 'business_po', label: 'Firma – právnická osoba' },
];
const CATEGORY_IDS = PRICE_CATEGORIES.map((c) => c.category);
const MAX_PRICE_EUR = 100_000;

// Dočasný vzorec: za každú nádobu (počet vývozov × cena za manipuláciu podľa veľkosti + ročný poplatok za čip)
// + odvážené kg × cena za kg, k tomu raz ročný paušál (ak je zadaný). Vstup: nádoby s počtom vývozov a kg za rok,
// ceny { item: price_e4 }.
function computeFee(bins, prices) {
  const lines = bins.map((b) => {
    const handlingE4 = b.size_l ? (prices[`handling_${b.size_l}`] ?? 0) * b.collections : 0;
    const chipE4 = prices.chip ?? 0;
    const kgE4 = Math.round((prices.per_kg ?? 0) * b.kg);
    return { code: b.code, size_l: b.size_l, collections: b.collections, kg: b.kg, missingSize: !b.size_l,
      handling_cents: Math.round(handlingE4 / 100), chip_cents: Math.round(chipE4 / 100), kg_cents: Math.round(kgE4 / 100) };
  });
  for (const l of lines) l.total_cents = l.handling_cents + l.chip_cents + l.kg_cents;
  const flat_cents = Math.round((prices.flat ?? 0) / 100);
  return { lines, flat_cents, total_cents: lines.reduce((a, l) => a + l.total_cents, 0) + flat_cents };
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
  const readCategory = (v) => { const c = v || 'person'; if (!CATEGORY_IDS.includes(c)) throw new HttpError(400, 'Neplatná kategória cenníka.'); return c; };
  const hasOwnPrices = (year, category) => category === 'person' || !!q('SELECT 1 FROM waste_price_own WHERE year = ? AND category = ?').get(year, category);
  const storedPrices = (year, category) => Object.fromEntries(q('SELECT item, price_e4 FROM waste_prices WHERE year = ? AND category = ?').all(year, category).map((r) => [r.item, r.price_e4]));
  // Ceny, ktoré platia pre kategóriu: vlastné, alebo ceny občanov (predvolené „rovnaké ako pre občanov“).
  const pricesFor = (year, category = 'person') => storedPrices(year, hasOwnPrices(year, category) ? category : 'person');

  // Ročný prehľad pre jedného majiteľa: nádoby, vývozy a kg za rok, výpočet, zaplatené, rozdiel.
  function feeFor(ownerId, year) {
    const category = q('SELECT owner_type FROM waste_owners WHERE id = ?').get(ownerId)?.owner_type ?? 'person';
    const bins = q(`SELECT b.code, b.size_l, b.chip_no,
        (SELECT COUNT(*) FROM waste_weighings w WHERE w.bin_code = b.code AND w.collected_on BETWEEN ? AND ?) collections,
        (SELECT COALESCE(ROUND(SUM(weight_kg), 1), 0) FROM waste_weighings w WHERE w.bin_code = b.code AND w.collected_on BETWEEN ? AND ?) kg
      FROM waste_bins b WHERE b.owner_id = ? ORDER BY b.code`).all(`${year}-01-01`, `${year}-12-31`, `${year}-01-01`, `${year}-12-31`, ownerId);
    const prices = pricesFor(year, category);
    const pricesSet = PRICE_ITEMS.some((p) => prices[p.item] !== undefined);
    const fee = computeFee(bins, prices);
    fee.lines.forEach((l, i) => { l.chip_no = bins[i].chip_no ?? null; }); // číslo čipu iba na zobrazenie, výpočet ho nepotrebuje
    const paid = q('SELECT paid_cents FROM waste_payments WHERE owner_id = ? AND year = ?').get(ownerId, year)?.paid_cents ?? null;
    // kladný rozdiel = nedoplatok (občan má doplatiť), záporný = preplatok
    return { year, category, ownPrices: hasOwnPrices(year, category), pricesSet, ...fee, paid_cents: paid, balance_cents: paid === null ? null : fee.total_cents - paid };
  }

  // ------------------------------------------------------------ ceny na rok
  route('GET', '/api/waste/prices', (ctx) => {
    needStaff(ctx);
    const year = readYear(ctx.url.searchParams.get('year') || new Date().getFullYear());
    const category = readCategory(ctx.url.searchParams.get('category'));
    const prices = storedPrices(year, category);
    const years = q('SELECT DISTINCT year FROM waste_prices ORDER BY year DESC').all().map((r) => r.year);
    json(ctx.res, 200, { year, category, categories: PRICE_CATEGORIES, own: hasOwnPrices(year, category), years,
      items: PRICE_ITEMS.map((p) => ({ ...p, price_e4: prices[p.item] ?? null })) });
  });
  // Body: { year, category, own, prices: { handling_110: "1,20", …, chip, per_kg, flat } } – prázdna hodnota položku zmaže.
  // own (iba kategórie podnikateľov): true = vlastné ceny, false = rovnaké ako pre občanov (uložené ceny sa nepoužívajú).
  route('PUT', '/api/waste/prices', async (ctx) => {
    const user = needStaff(ctx); const b = await readJson(ctx.req); const year = readYear(b.year);
    const category = readCategory(b.category);
    const own = category === 'person' ? true : b.own === true;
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
        if (e4 === null) q('DELETE FROM waste_prices WHERE year = ? AND category = ? AND item = ?').run(year, category, item);
        else q(`INSERT INTO waste_prices (year, category, item, price_e4, updated_by) VALUES (?,?,?,?,?)
          ON CONFLICT (year, category, item) DO UPDATE SET price_e4 = excluded.price_e4, updated_by = excluded.updated_by, updated_at = datetime('now')`).run(year, category, item, e4, user.id);
      }
      if (category !== 'person') {
        if (own) q('INSERT OR IGNORE INTO waste_price_own (year, category, updated_by) VALUES (?,?,?)').run(year, category, user.id);
        else q('DELETE FROM waste_price_own WHERE year = ? AND category = ?').run(year, category);
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(user.id, 'waste.prices', `${year} ${category}${category === 'person' ? '' : own ? ' (vlastné ceny)' : ' (ako občan)'}: ${changes.map(([i, e4]) => `${i}=${e4 === null ? '—' : (e4 / 10000).toFixed(4)}`).join(', ')}`);
    json(ctx.res, 200, { ok: true });
  });

  // Body: { owner_id, year, paid: "120,00" } – zaplatená suma majiteľa za rok; prázdna hodnota záznam zmaže
  route('PUT', '/api/waste/payments', async (ctx) => {
    const user = needStaff(ctx); const b = await readJson(ctx.req); const year = readYear(b.year);
    const owner = q('SELECT id FROM waste_owners WHERE id = ?').get(Number(b.owner_id));
    if (!owner) throw new HttpError(404, 'Majiteľ neexistuje.');
    if (b.paid === '' || b.paid === null) {
      q('DELETE FROM waste_payments WHERE owner_id = ? AND year = ?').run(owner.id, year);
      audit(user.id, 'waste.payment', `majiteľ #${owner.id} ${year}: zmazané`);
    } else {
      const e4 = parseEuroE4(b.paid);
      if (e4 === null || e4 % 100) throw new HttpError(400, 'Zadajte sumu v eurách s najviac dvoma desatinnými miestami, napr. 120,50.');
      q(`INSERT INTO waste_payments (owner_id, year, paid_cents, updated_by) VALUES (?,?,?,?)
        ON CONFLICT (owner_id, year) DO UPDATE SET paid_cents = excluded.paid_cents, updated_by = excluded.updated_by, updated_at = datetime('now')`).run(owner.id, year, e4 / 100, user.id);
      audit(user.id, 'waste.payment', `majiteľ #${owner.id} ${year}: ${(e4 / 10000).toFixed(2)} €`);
    }
    json(ctx.res, 200, { ok: true, fee: feeFor(owner.id, year) });
  });

  // ------------------------------------------------------------ občan: poplatok za každého majiteľa, s ktorým je spárovaný
  route('GET', '/api/waste/my-fee', (ctx) => {
    const user = need(ctx);
    const year = readYear(ctx.url.searchParams.get('year') || new Date().getFullYear());
    const owners = q(`SELECT o.* FROM waste_owners o JOIN waste_owner_accounts a ON a.owner_id = o.id WHERE a.user_id = ? ORDER BY o.id`).all(user.id);
    json(ctx.res, 200, { year, owners: owners.map((o) => ({ id: o.id, name: ownerLabel(o), type_label: OWNER_TYPE_LABELS[o.owner_type], address: ownerAddress(o), ...feeFor(o.id, year) })) });
  });

  return { feeFor };
};
module.exports.computeFee = computeFee;
module.exports.parseEuroE4 = parseEuroE4;
module.exports.BIN_SIZES = BIN_SIZES;
