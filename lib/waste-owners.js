'use strict';
/*
 * Majitelia nádob na odpad.
 * - Úrad (admin, zamestnanec) eviduje majiteľa: meno, priezvisko, rozlíšenie st./ml., číslo domu (oficiálne má Ruskov iba
 *   čísla domov, napr. Ruskov 123) a nepovinne neoficiálny názov ulice. Majiteľ nemusí mať konto na webe.
 * - Nádoby a platby patria majiteľovi; kontá občanov sa k nemu párujú (aj viac kont jednej domácnosti).
 * - Menovci: na rovnakom čísle domu nesmú byť dvaja s rovnakým menom bez rozlíšenia st./ml.
 *   Porovnanie nerozlišuje diakritiku ani veľkosť písmen.
 * - Pri zrušení konta sa zruší iba spárovanie (ON DELETE CASCADE); majiteľ, nádoby a platby ostávajú ako evidencia obce.
 */
const MUNICIPALITY = 'Ruskov';
const SUFFIXES = ['st.', 'ml.'];
const NAME_RE = /^\p{L}[\p{L} .'’-]{0,59}$/u;
const HOUSE_RE = /^\d{1,5}(\/?[0-9A-Z]{1,4})?$/; // 123, 123A, 123/A, 12/3
const MAX_STREET = 80;

const plain = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const ownerLabel = (o) => `${o.first_name} ${o.last_name}${o.name_suffix ? ' ' + o.name_suffix : ''}`.trim();
const ownerAddress = (o) => (o.house_no ? `${MUNICIPALITY} ${o.house_no}${o.street ? `, ${o.street}` : ''}` : null);

module.exports = function register({ route, need, json, HttpError, readJson, db, audit, feeFor }) {
  const q = (sql) => db.prepare(sql);
  const needStaff = (ctx) => need(ctx, 'admin', 'employee');
  const readYear = (v) => { const y = Number(v); if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new HttpError(400, 'Neplatný rok.'); return y; };
  const getOwner = (id) => {
    const o = q('SELECT * FROM waste_owners WHERE id = ?').get(Number(id));
    if (!o) throw new HttpError(404, 'Majiteľ neexistuje.');
    return o;
  };

  // Údaje majiteľa z požiadavky. Povinné: meno, priezvisko, číslo domu; nepovinné: st./ml., ulica.
  function readOwner(b) {
    const clean = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');
    const first = clean(b.first_name); const last = clean(b.last_name);
    if (!NAME_RE.test(first)) throw new HttpError(400, 'Zadajte meno (písmená, medzera alebo pomlčka, najviac 60 znakov).');
    if (!NAME_RE.test(last)) throw new HttpError(400, 'Zadajte priezvisko (písmená, medzera alebo pomlčka, najviac 60 znakov).');
    const suffix = clean(b.name_suffix) || null;
    if (suffix && !SUFFIXES.includes(suffix)) throw new HttpError(400, 'Rozlíšenie mena môže byť iba st. alebo ml.');
    const house = String(b.house_no ?? '').replace(/\s+/g, '').toUpperCase();
    if (!HOUSE_RE.test(house)) throw new HttpError(400, 'Zadajte číslo domu, napr. 123 alebo 123/A.');
    const street = clean(b.street);
    if (street.length > MAX_STREET) throw new HttpError(400, `Názov ulice môže mať najviac ${MAX_STREET} znakov.`);
    return { first_name: first, last_name: last, name_suffix: suffix, house_no: house, street: street || null };
  }

  // Menovci na rovnakom čísle domu. Bez rozlíšenia alebo s rovnakým rozlíšením = chyba 409. Ak má nový majiteľ rozlíšenie
  // a menovec nie, uloží sa a vráti sa upozornenie, aby úrad doplnil rozlíšenie aj menovcovi.
  function checkNamesakes(o, excludeId = 0) {
    const same = q('SELECT * FROM waste_owners WHERE house_no = ? AND id <> ?').all(o.house_no, excludeId)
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
    const matches = (o) => !term || plain([ownerLabel(o), ownerAddress(o) || '', o.bin_text || '', o.old_chips || ''].join(' ')).includes(term);
    const owners = rows.filter(matches)
      .sort((a, b) => a.last_name.localeCompare(b.last_name, 'sk') || a.first_name.localeCompare(b.first_name, 'sk') || a.id - b.id)
      .slice(0, 200)
      .map((o) => ({ id: o.id, name: ownerLabel(o), address: ownerAddress(o), bins: o.bins, accounts: o.accounts }));
    json(ctx.res, 200, { owners, total: rows.length });
  });

  route('POST', '/api/waste/owners', async (ctx) => {
    const user = needStaff(ctx); const o = readOwner(await readJson(ctx.req));
    const warning = checkNamesakes(o);
    const id = Number(q('INSERT INTO waste_owners (first_name, last_name, name_suffix, house_no, street, created_by) VALUES (?,?,?,?,?,?)')
      .run(o.first_name, o.last_name, o.name_suffix, o.house_no, o.street, user.id).lastInsertRowid);
    audit(user.id, 'waste.owner_create', `#${id}`);
    json(ctx.res, 200, { id, warning });
  });

  route('PUT', '/api/waste/owners/:id', async (ctx) => {
    const user = needStaff(ctx); const current = getOwner(ctx.params.id); const o = readOwner(await readJson(ctx.req));
    const warning = checkNamesakes(o, current.id);
    q("UPDATE waste_owners SET first_name = ?, last_name = ?, name_suffix = ?, house_no = ?, street = ?, updated_at = datetime('now') WHERE id = ?")
      .run(o.first_name, o.last_name, o.name_suffix, o.house_no, o.street, current.id);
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
    const owner = { id: o.id, first_name: o.first_name, last_name: o.last_name, name_suffix: o.name_suffix, house_no: o.house_no, street: o.street,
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
