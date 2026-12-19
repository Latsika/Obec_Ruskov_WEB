'use strict';
/*
 * Majitelia nádob na odpad.
 * - Úrad (admin, zamestnanec) eviduje majiteľa: meno, priezvisko, rozlíšenie st./ml., číslo domu (oficiálne má Ruskov iba
 *   čísla domov, napr. Ruskov 123) a nepovinne neoficiálny názov ulice. Majiteľ nemusí mať konto na webe.
 * - Nádoby a platby patria majiteľovi; kontá občanov sa k nemu párujú (aj viac kont jednej domácnosti).
 * - Menovci: na rovnakom čísle domu nesmú byť dvaja s rovnakým menom bez rozlíšenia st./ml.
 *   Porovnanie nerozlišuje diakritiku ani veľkosť písmen.
 * - Pri zrušení konta sa zruší iba spárovanie (ON DELETE CASCADE); majiteľ, nádoby a platby ostávajú ako evidencia obce.
 * - Typ platiteľa: občan (person), podnikateľ – fyzická osoba (business_fo) alebo firma – právnická osoba (business_po).
 *   Podnikateľ a firma majú obchodné meno, IČO (s kontrolnou číslicou), sídlo a nepovinne DIČ, IČ DPH a názov prevádzky.
 *   Každá prevádzka je samostatný záznam (číslo domu = miesto nádob v Ruskove); rovnaká prevádzka sa nezaloží dvakrát.
 */
const MUNICIPALITY = 'Ruskov';
const SUFFIXES = ['st.', 'ml.'];
const NAME_RE = /^\p{L}[\p{L} .'’-]{0,59}$/u;
const HOUSE_RE = /^\d{1,5}(\/?[0-9A-Z]{1,4})?$/; // 123, 123A, 123/A, 12/3
const MAX_STREET = 80;
const MAX_SEAT = 200;
const MAX_COMPANY = 120;
const OWNER_TYPES = ['person', 'business_fo', 'business_po'];
const isBusiness = (type) => type === 'business_fo' || type === 'business_po';

// IČO: 8 číslic, posledná je kontrolná (váhy 8 … 2, modulo 11). Staršie IČO bez úvodných núl sa doplní nulami.
function normalizeIco(v) {
  const s = String(v ?? '').replace(/\s+/g, '');
  if (!/^\d{6,8}$/.test(s)) return null;
  const ico = s.padStart(8, '0');
  const sum = [8, 7, 6, 5, 4, 3, 2].reduce((t, w, i) => t + w * Number(ico[i]), 0);
  return (11 - (sum % 11)) % 10 === Number(ico[7]) ? ico : null;
}

const plain = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const personName = (o) => `${o.first_name || ''} ${o.last_name || ''}${o.name_suffix ? ' ' + o.name_suffix : ''}`.trim();
const ownerLabel = (o) => (isBusiness(o.owner_type) ? `${o.company_name}${o.premises ? ` – ${o.premises}` : ''}` : personName(o));
const OWNER_TYPE_LABELS = { person: 'občan', business_fo: 'podnikateľ – FO', business_po: 'firma – PO' };
const ownerAddress = (o) => (o.house_no ? `${MUNICIPALITY} ${o.house_no}${o.street ? `, ${o.street}` : ''}` : null);

module.exports = function register({ route, need, json, HttpError, readJson, db, audit, feeFor }) {
  const q = (sql) => db.prepare(sql);
  const needStaff = (ctx) => need(ctx, 'admin', 'employee');
  const readYear = (v) => { const y = Number(v); if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new HttpError(400, 'Neplatný rok.'); return y; };
  const OWNER_COLUMNS = ['owner_type', 'first_name', 'last_name', 'name_suffix', 'company_name', 'ico', 'dic', 'ic_dph', 'seat',
    'contact_person', 'premises', 'house_no', 'street'];
  const getOwner = (id) => {
    const o = q('SELECT * FROM waste_owners WHERE id = ?').get(Number(id));
    if (!o) throw new HttpError(404, 'Majiteľ neexistuje.');
    return o;
  };

  // Údaje platiteľa z požiadavky podľa typu.
  // Občan: meno, priezvisko, číslo domu; nepovinne st./ml. a ulica.
  // Podnikateľ – FO: navyše obchodné meno, IČO, sídlo; firma – PO: obchodné meno, IČO, sídlo (bez mena a priezviska).
  // Podnikateľ aj firma: nepovinne DIČ, IČ DPH, názov prevádzky; firma aj kontaktná osoba.
  function readOwner(b) {
    const clean = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');
    const type = b.owner_type ?? 'person';
    if (!OWNER_TYPES.includes(type)) throw new HttpError(400, 'Neplatný typ platiteľa.');
    const o = { owner_type: type, first_name: null, last_name: null, name_suffix: null, company_name: null, ico: null, dic: null,
      ic_dph: null, seat: null, contact_person: null, premises: null };
    if (type !== 'business_po') {
      o.first_name = clean(b.first_name); o.last_name = clean(b.last_name);
      if (!NAME_RE.test(o.first_name)) throw new HttpError(400, 'Zadajte meno (písmená, medzera alebo pomlčka, najviac 60 znakov).');
      if (!NAME_RE.test(o.last_name)) throw new HttpError(400, 'Zadajte priezvisko (písmená, medzera alebo pomlčka, najviac 60 znakov).');
    }
    if (type === 'person') {
      o.name_suffix = clean(b.name_suffix) || null;
      if (o.name_suffix && !SUFFIXES.includes(o.name_suffix)) throw new HttpError(400, 'Rozlíšenie mena môže byť iba st. alebo ml.');
    } else {
      o.company_name = clean(b.company_name);
      if (!o.company_name || o.company_name.length > MAX_COMPANY) throw new HttpError(400, `Zadajte obchodné meno (najviac ${MAX_COMPANY} znakov).`);
      o.ico = normalizeIco(b.ico);
      if (!o.ico) throw new HttpError(400, 'Neplatné IČO. Zadajte 8 číslic, napr. 35763469.');
      const dic = String(b.dic ?? '').replace(/\s+/g, '');
      if (dic && !/^\d{10}$/.test(dic)) throw new HttpError(400, 'DIČ má 10 číslic.');
      const icDph = String(b.ic_dph ?? '').replace(/\s+/g, '').toUpperCase();
      if (icDph && !/^SK\d{10}$/.test(icDph)) throw new HttpError(400, 'IČ DPH má tvar SK a 10 číslic, napr. SK2020123456.');
      o.dic = dic || null; o.ic_dph = icDph || null;
      o.seat = clean(b.seat);
      if (!o.seat || o.seat.length > MAX_SEAT) throw new HttpError(400, `Zadajte sídlo (adresa, najviac ${MAX_SEAT} znakov).`);
      o.premises = clean(b.premises) || null;
      if (o.premises && o.premises.length > MAX_COMPANY) throw new HttpError(400, `Názov prevádzky môže mať najviac ${MAX_COMPANY} znakov.`);
      if (type === 'business_po') {
        o.contact_person = clean(b.contact_person) || null;
        if (o.contact_person && o.contact_person.length > MAX_COMPANY) throw new HttpError(400, 'Kontaktná osoba je príliš dlhá.');
      }
    }
    o.house_no = String(b.house_no ?? '').replace(/\s+/g, '').toUpperCase();
    if (!HOUSE_RE.test(o.house_no)) throw new HttpError(400, isBusiness(type) ? 'Zadajte číslo domu v Ruskove, kde sú nádoby (napr. 123).' : 'Zadajte číslo domu, napr. 123 alebo 123/A.');
    o.street = clean(b.street) || null;
    if (o.street && o.street.length > MAX_STREET) throw new HttpError(400, `Názov ulice môže mať najviac ${MAX_STREET} znakov.`);
    return o;
  }

  // Tá istá prevádzka (rovnaké IČO, číslo domu a názov prevádzky) sa nezaloží dvakrát; iná prevádzka toho istého IČO áno.
  function checkDuplicatePremises(o, excludeId = 0) {
    const same = q('SELECT * FROM waste_owners WHERE ico = ? AND house_no = ? AND id <> ?').all(o.ico, o.house_no, excludeId)
      .find((x) => plain(x.premises) === plain(o.premises));
    if (same) throw new HttpError(409, `Prevádzka ${ownerLabel(same)} (IČO ${o.ico}) na adrese ${MUNICIPALITY} ${o.house_no} už je evidovaná. Ak ide o inú prevádzku, zadajte jej názov.`);
  }
  const checkOwner = (o, excludeId = 0) => {
    if (isBusiness(o.owner_type)) { checkDuplicatePremises(o, excludeId); return null; }
    return checkNamesakes(o, excludeId);
  };

  // Menovci na rovnakom čísle domu. Bez rozlíšenia alebo s rovnakým rozlíšením = chyba 409. Ak má nový majiteľ rozlíšenie
  // a menovec nie, uloží sa a vráti sa upozornenie, aby úrad doplnil rozlíšenie aj menovcovi.
  function checkNamesakes(o, excludeId = 0) {
    const same = q("SELECT * FROM waste_owners WHERE owner_type = 'person' AND house_no = ? AND id <> ?").all(o.house_no, excludeId)
      .filter((x) => plain(x.first_name) === plain(o.first_name) && plain(x.last_name) === plain(o.last_name));
    if (!same.length) return null;
    const where = `${MUNICIPALITY} ${o.house_no}`;
    if (!o.name_suffix) throw new HttpError(409, `Na adrese ${where} už je evidovaná osoba ${ownerLabel(same[0])}. Vyberte rozlíšenie st. alebo ml.`);
    const clash = same.find((x) => x.name_suffix === o.name_suffix);
    if (clash) throw new HttpError(409, `Na adrese ${where} už je evidovaná osoba ${ownerLabel(clash)}. Vyberte iné rozlíšenie.`);
    const unmarked = same.find((x) => !x.name_suffix);
    return unmarked ? `Na adrese ${where} je aj ${ownerLabel(unmarked)} bez rozlíšenia. Doplňte mu ${o.name_suffix === 'st.' ? 'ml.' : 'st.'}` : null;
  }

  // ------------------------------------------------------------ zoznam a vyhľadávanie (meno, adresa, nádoba, čip aj starý čip)
  route('GET', '/api/waste/owners', (ctx) => {
    needStaff(ctx);
    const term = plain(ctx.url.searchParams.get('q') || '').slice(0, 60);
    const rows = q(`SELECT o.*, (SELECT COUNT(*) FROM waste_bins b WHERE b.owner_id = o.id) bins,
        (SELECT COUNT(*) FROM waste_owner_accounts a WHERE a.owner_id = o.id) accounts,
        (SELECT GROUP_CONCAT(b.code || ' ' || COALESCE(b.chip_no, ''), ' ') FROM waste_bins b WHERE b.owner_id = o.id) bin_text,
        (SELECT GROUP_CONCAT(h.chip_no, ' ') FROM waste_chip_history h JOIN waste_bins b ON b.code = h.bin_code WHERE b.owner_id = o.id) old_chips
      FROM waste_owners o`).all();
    const matches = (o) => !term || plain([ownerLabel(o), personName(o), o.ico || '', ownerAddress(o) || '', o.bin_text || '', o.old_chips || ''].join(' ')).includes(term);
    const sortKey = (o) => (isBusiness(o.owner_type) ? ownerLabel(o) : `${o.last_name} ${o.first_name}`);
    const owners = rows.filter(matches)
      .sort((a, b) => sortKey(a).localeCompare(sortKey(b), 'sk') || a.id - b.id)
      .slice(0, 200)
      .map((o) => ({ id: o.id, owner_type: o.owner_type, type_label: OWNER_TYPE_LABELS[o.owner_type], name: ownerLabel(o), ico: o.ico,
        address: ownerAddress(o), bins: o.bins, accounts: o.accounts }));
    json(ctx.res, 200, { owners, total: rows.length });
  });

  route('POST', '/api/waste/owners', async (ctx) => {
    const user = needStaff(ctx); const o = readOwner(await readJson(ctx.req));
    const warning = checkOwner(o);
    const id = Number(q(`INSERT INTO waste_owners (${OWNER_COLUMNS.join(', ')}, created_by) VALUES (${OWNER_COLUMNS.map(() => '?').join(',')},?)`)
      .run(...OWNER_COLUMNS.map((c) => o[c]), user.id).lastInsertRowid);
    audit(user.id, 'waste.owner_create', `#${id}`);
    json(ctx.res, 200, { id, warning });
  });

  route('PUT', '/api/waste/owners/:id', async (ctx) => {
    const user = needStaff(ctx); const current = getOwner(ctx.params.id); const o = readOwner(await readJson(ctx.req));
    const warning = checkOwner(o, current.id);
    q(`UPDATE waste_owners SET ${OWNER_COLUMNS.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`)
      .run(...OWNER_COLUMNS.map((c) => o[c]), current.id);
    audit(user.id, 'waste.owner_update', `#${current.id}`);
    json(ctx.res, 200, { ok: true, warning });
  });

  // ------------------------------------------------------------ karta majiteľa: údaje, spárované kontá, nádoby a poplatok
  route('GET', '/api/waste/owners/:id', (ctx) => {
    needStaff(ctx);
    const o = getOwner(ctx.params.id);
    const year = readYear(ctx.url.searchParams.get('year') || new Date().getFullYear());
    const accounts = q(`SELECT u.id, u.name, u.email, a.linked_at FROM waste_owner_accounts a JOIN users u ON u.id = a.user_id
      WHERE a.owner_id = ? ORDER BY a.linked_at, u.id`).all(o.id);
    const chipHistory = q(`SELECT h.bin_code, h.chip_no, h.reason, h.note, h.replaced_by, h.created_at FROM waste_chip_history h
      JOIN waste_bins b ON b.code = h.bin_code WHERE b.owner_id = ? ORDER BY h.id DESC`).all(o.id);
    const owner = { id: o.id, ...Object.fromEntries(OWNER_COLUMNS.map((c) => [c, o[c]])), type_label: OWNER_TYPE_LABELS[o.owner_type],
      name: ownerLabel(o), address: ownerAddress(o) };
    json(ctx.res, 200, { owner, accounts, fee: feeFor(o.id, year), chipHistory });
  });

  // ------------------------------------------------------------ spárovanie s kontom na úrade (podľa e-mailu) a odpojenie
  route('POST', '/api/waste/owners/:id/accounts', async (ctx) => {
    const user = needStaff(ctx); const o = getOwner(ctx.params.id); const b = await readJson(ctx.req);
    const u = q("SELECT id FROM users WHERE email = ? AND role = 'citizen' AND active = 1 AND email_verified_at IS NOT NULL").get(String(b.email ?? '').trim().toLowerCase());
    if (!u) throw new HttpError(400, 'Občan s týmto e-mailom neexistuje alebo nemá overený e-mail.');
    if (q('SELECT 1 FROM waste_owner_accounts WHERE owner_id = ? AND user_id = ?').get(o.id, u.id)) throw new HttpError(400, 'Toto konto už je s majiteľom spárované.');
    q('INSERT INTO waste_owner_accounts (owner_id, user_id, linked_by) VALUES (?,?,?)').run(o.id, u.id, user.id);
    audit(user.id, 'waste.owner_link', `majiteľ #${o.id} → konto #${u.id}`);
    json(ctx.res, 200, { ok: true });
  });

  route('DELETE', '/api/waste/owners/:id/accounts/:userId', (ctx) => {
    const user = needStaff(ctx); const o = getOwner(ctx.params.id);
    const r = q('DELETE FROM waste_owner_accounts WHERE owner_id = ? AND user_id = ?').run(o.id, Number(ctx.params.userId));
    if (!r.changes) throw new HttpError(404, 'Toto konto nie je s majiteľom spárované.');
    audit(user.id, 'waste.owner_unlink', `majiteľ #${o.id} ✕ konto #${Number(ctx.params.userId)}`);
    json(ctx.res, 200, { ok: true });
  });
};
module.exports.ownerLabel = ownerLabel;
module.exports.ownerAddress = ownerAddress;
module.exports.plainName = plain;
module.exports.normalizeIco = normalizeIco;
module.exports.OWNER_TYPE_LABELS = OWNER_TYPE_LABELS;
