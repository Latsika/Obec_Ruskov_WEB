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
 * - Párovací kód: úrad ho vytvorí a vytlačí na párovací list; občan ho zadá po prihlásení. Kód platí 365 dní pre celú
 *   domácnosť alebo firmu (najviac 5 kont na platiteľa), pri podnikateľovi a firme pre všetky prevádzky s rovnakým IČO.
 *   Ukladá sa iba odtlačok; nový kód zruší starý. Chybné pokusy sú obmedzené na 5 za hodinu na konto aj IP adresu.
 *   Pri pripojení nového konta dostanú ostatné spárované kontá upozornenie.
 * - Kód zadaný pri registrácii sa uloží ako odtlačok a spáruje sa až po potvrdení e-mailu (pairPending).
 * - Návrhy spárovania pre úrad: kontá so zhodným IČO alebo menom a číslom domu; spárovanie vždy potvrdí zamestnanec.
 * - Import platiteľov z CSV s kontrolou pred uložením; rovnaké kontroly ako pri ručnom zakladaní.
 */
const crypto = require('node:crypto');

const MUNICIPALITY = 'Ruskov';
// Párovací kód: 8 znakov bez ľahko zameniteľných (0/O, 1/I/L), zobrazený ako XXXX-XXXX.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const CODE_VALID_DAYS = 365;
const MAX_ACCOUNTS_PER_OWNER = 5;
const PAIR_FAILS_PER_HOUR = 5;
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

const normalizeCode = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function generateCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return code;
}
const formatCode = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;

module.exports = function register({ route, need, json, HttpError, readJson, readBody, db, audit, feeFor, sec, clientIp, notify }) {
  const readBodyLimited = (req) => readBody(req, 2 * 1024 * 1024);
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
    const code = activeCode(o);
    const pairCode = code ? { created_at: code.created_at, expires_at: code.expires_at, allPremises: !!code.ico } : null;
    json(ctx.res, 200, { owner, accounts, fee: feeFor(o.id, year), chipHistory, pairCode, suggestions: pairSuggestions(o) });
  });

  // ------------------------------------------------------------ spárovanie s kontom na úrade (podľa e-mailu) a odpojenie
  route('POST', '/api/waste/owners/:id/accounts', async (ctx) => {
    const user = needStaff(ctx); const o = getOwner(ctx.params.id); const b = await readJson(ctx.req);
    const u = q("SELECT id FROM users WHERE email = ? AND role = 'citizen' AND active = 1 AND email_verified_at IS NOT NULL").get(String(b.email ?? '').trim().toLowerCase());
    if (!u) throw new HttpError(400, 'Občan s týmto e-mailom neexistuje alebo nemá overený e-mail.');
    if (q('SELECT 1 FROM waste_owner_accounts WHERE owner_id = ? AND user_id = ?').get(o.id, u.id)) throw new HttpError(400, 'Toto konto už je s majiteľom spárované.');
    checkAccountLimit([o]);
    linkAccount(o, u.id, user.id);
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

  // ------------------------------------------------------------ párovacie kódy
  // Rozsah kódu: podnikateľ a firma = všetky prevádzky s rovnakým IČO, občan = jeden platiteľ.
  const codeOwners = (code) => (code.ico ? q('SELECT * FROM waste_owners WHERE ico = ? ORDER BY id').all(code.ico) : [getOwner(code.owner_id)]);
  const activeCode = (o) => (isBusiness(o.owner_type) && o.ico
    ? q("SELECT * FROM waste_pair_codes WHERE ico = ? AND revoked_at IS NULL AND expires_at > datetime('now') ORDER BY id DESC").get(o.ico)
    : q("SELECT * FROM waste_pair_codes WHERE owner_id = ? AND ico IS NULL AND revoked_at IS NULL AND expires_at > datetime('now') ORDER BY id DESC").get(o.id));

  // Spárovanie jedného konta s platiteľom + upozornenie ostatným spárovaným kontám (domácnosť, firma).
  function linkAccount(o, userId, linkedBy) {
    const others = q('SELECT user_id FROM waste_owner_accounts WHERE owner_id = ? AND user_id <> ?').all(o.id, userId).map((r) => r.user_id);
    q('INSERT INTO waste_owner_accounts (owner_id, user_id, linked_by) VALUES (?,?,?)').run(o.id, userId, linkedBy);
    if (!notify || !others.length) return;
    const name = q('SELECT name FROM users WHERE id = ?').get(userId)?.name || 'nové konto';
    const where = ownerAddress(o) ? `, ${ownerAddress(o)}` : '';
    for (const uid of others) {
      notify(uid, null, 'Nové konto pri platiteľovi za odpad', `K platiteľovi ${ownerLabel(o)}${where} sa pripojilo konto ${name}. Ak o tom neviete, kontaktujte obecný úrad.`, { url: '/odpady', topic: 'waste-pair' })
        .catch((e) => console.warn('[odpady] upozornenie sa neodoslalo:', e.message));
    }
  }
  function checkAccountLimit(owners) {
    const full = owners.find((o) => q('SELECT COUNT(*) c FROM waste_owner_accounts WHERE owner_id = ?').get(o.id).c >= MAX_ACCOUNTS_PER_OWNER);
    if (full) throw new HttpError(400, `Platiteľ ${ownerLabel(full)} už má ${MAX_ACCOUNTS_PER_OWNER} spárovaných kont. Ak treba konto vymeniť, obráťte sa na obecný úrad.`);
  }

  // Úrad vytvorí nový kód (starý v rovnakom rozsahu prestane platiť). Kód sa vráti iba teraz – na vytlačenie.
  route('POST', '/api/waste/owners/:id/pair-code', (ctx) => {
    const user = needStaff(ctx); const o = getOwner(ctx.params.id);
    const ico = isBusiness(o.owner_type) && o.ico ? o.ico : null;
    let code;
    db.exec('BEGIN');
    try {
      if (ico) q("UPDATE waste_pair_codes SET revoked_at = datetime('now') WHERE ico = ? AND revoked_at IS NULL").run(ico);
      else q("UPDATE waste_pair_codes SET revoked_at = datetime('now') WHERE owner_id = ? AND ico IS NULL AND revoked_at IS NULL").run(o.id);
      do { code = generateCode(); } while (q('SELECT 1 FROM waste_pair_codes WHERE code_hash = ?').get(sec.sha256(code)));
      q(`INSERT INTO waste_pair_codes (code_hash, owner_id, ico, created_by, expires_at) VALUES (?,?,?,?, datetime('now', '+${CODE_VALID_DAYS} days'))`)
        .run(sec.sha256(code), o.id, ico, user.id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    const saved = activeCode(o);
    audit(user.id, 'waste.pair_code', ico ? `IČO ${ico} (všetky prevádzky)` : `majiteľ #${o.id}`);
    const owners = codeOwners(saved).map((x) => ({ name: ownerLabel(x), address: ownerAddress(x) }));
    json(ctx.res, 200, { code: formatCode(code), expires_at: saved.expires_at, owners, ico });
  });

  // Chybné pokusy: najviac 5 za hodinu na konto aj na IP adresu (počítajú sa iba chybné kódy).
  const pairFails = new Map();
  const failCount = (key) => { const now = Date.now(); const arr = (pairFails.get(key) || []).filter((t) => now - t < 3600e3); pairFails.set(key, arr); return arr; };
  const blockedFor = (keys) => keys.some((k) => failCount(k).length >= PAIR_FAILS_PER_HOUR);
  const validCodeRow = (code) => (code.length === CODE_LENGTH
    ? q("SELECT * FROM waste_pair_codes WHERE code_hash = ? AND revoked_at IS NULL AND expires_at > datetime('now')").get(sec.sha256(code)) : null);

  // Občan zadá kód. Bez confirm sa iba zobrazí, komu kód patrí; s confirm: true sa konto spáruje.
  route('POST', '/api/waste/pair', async (ctx) => {
    const user = need(ctx, 'citizen'); const b = await readJson(ctx.req);
    const keys = [`u:${user.id}`, `ip:${clientIp(ctx.req)}`];
    if (blockedFor(keys)) throw new HttpError(429, 'Príliš veľa nesprávnych kódov. Skúste to znova o hodinu alebo sa obráťte na obecný úrad.');
    const row = validCodeRow(normalizeCode(b.code));
    if (!row) {
      keys.forEach((k) => failCount(k).push(Date.now()));
      audit(user.id, 'waste.pair_fail', 'nesprávny alebo neplatný kód');
      throw new HttpError(400, 'Kód nie je správny alebo už neplatí. Skontrolujte ho na párovacom liste z obecného úradu.');
    }
    const owners = codeOwners(row);
    const linked = new Set(q('SELECT owner_id FROM waste_owner_accounts WHERE user_id = ?').all(user.id).map((r) => r.owner_id));
    const toLink = owners.filter((o) => !linked.has(o.id));
    const preview = owners.map((o) => ({ name: ownerLabel(o), address: ownerAddress(o), linked: linked.has(o.id) }));
    if (!toLink.length) throw new HttpError(400, 'Vaše konto už je s týmto platiteľom spárované.');
    if (b.confirm !== true) return json(ctx.res, 200, { owners: preview });
    checkAccountLimit(toLink);
    db.exec('BEGIN');
    try { for (const o of toLink) linkAccount(o, user.id, null); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(user.id, 'waste.pair_code_use', toLink.map((o) => `majiteľ #${o.id}`).join(', '));
    json(ctx.res, 200, { ok: true, owners: preview, linked: toLink.length });
  });

  // Občan sa sám odpojí od platiteľa (napr. po odsťahovaní). Údaje platiteľa ostávajú v evidencii obce.
  route('DELETE', '/api/waste/my-owners/:id', (ctx) => {
    const user = need(ctx, 'citizen');
    const r = q('DELETE FROM waste_owner_accounts WHERE owner_id = ? AND user_id = ?').run(Number(ctx.params.id), user.id);
    if (!r.changes) throw new HttpError(404, 'S týmto platiteľom nie ste spárovaný.');
    audit(user.id, 'waste.owner_unlink_self', `majiteľ #${Number(ctx.params.id)}`);
    json(ctx.res, 200, { ok: true });
  });

  // ------------------------------------------------------------ registrácia: kód a menovci
  // Overí kód zadaný pri registrácii a vráti jeho odtlačok (uloží sa ku kontu). Chybný kód sa počíta do limitu podľa IP.
  function pairCodeForRegistration(rawCode, ip) {
    const code = normalizeCode(rawCode);
    if (!code) return null;
    const keys = [`ip:${ip}`];
    if (blockedFor(keys)) throw new HttpError(429, 'Príliš veľa nesprávnych kódov. Skúste to znova o hodinu alebo kód vynechajte.');
    if (!validCodeRow(code)) {
      keys.forEach((k) => failCount(k).push(Date.now()));
      throw new HttpError(400, 'Kód z obecného úradu nie je správny alebo už neplatí. Opravte ho alebo pole nechajte prázdne.');
    }
    return sec.sha256(code);
  }
  // Po potvrdení e-mailu: spárovanie podľa kódu z registrácie a upozornenie občanovi o výsledku.
  function pairPending(userId) {
    const u = q('SELECT id, pending_pair_hash FROM users WHERE id = ?').get(userId);
    if (!u?.pending_pair_hash) return;
    q('UPDATE users SET pending_pair_hash = NULL WHERE id = ?').run(userId);
    const row = q("SELECT * FROM waste_pair_codes WHERE code_hash = ? AND revoked_at IS NULL AND expires_at > datetime('now')").get(u.pending_pair_hash);
    const say = (title, body) => notify && notify(userId, null, title, body, { url: '/odpady', topic: 'waste-pair' }).catch((e) => console.warn('[odpady] upozornenie sa neodoslalo:', e.message));
    if (!row) return say('Kód z registrácie už neplatí', 'Kód z obecného úradu, ktorý ste zadali pri registrácii, medzitým prestal platiť. Zadajte nový kód na stránke Odpady alebo sa obráťte na obecný úrad.');
    const linked = new Set(q('SELECT owner_id FROM waste_owner_accounts WHERE user_id = ?').all(userId).map((r) => r.owner_id));
    const free = (o) => q('SELECT COUNT(*) c FROM waste_owner_accounts WHERE owner_id = ?').get(o.id).c < MAX_ACCOUNTS_PER_OWNER;
    const toLink = codeOwners(row).filter((o) => !linked.has(o.id) && free(o));
    for (const o of toLink) linkAccount(o, userId, null);
    audit(userId, 'waste.pair_code_use', `pri registrácii: ${toLink.map((o) => `majiteľ #${o.id}`).join(', ') || 'nič (plné alebo už spárované)'}`);
    if (toLink.length) say('Konto je spárované s platiteľom za odpad', `Vaše konto je spárované: ${toLink.map(ownerLabel).join(', ')}. Nádoby a poplatok nájdete na stránke Odpady.`);
    else say('Spárovanie sa nepodarilo', 'Platiteľ z vášho kódu už má najviac spárovaných kont. Obráťte sa na obecný úrad.');
  }
  // Menovec pri registrácii alebo úprave údajov: rovnaké meno na rovnakom čísle domu medzi platiteľmi aj kontami.
  // Vráti meno menovca (na upozornenie) alebo null. Neprezrádza nič ďalšie.
  function findNamesake(p, excludeUserId = 0) {
    if (p.account_type !== 'person' || !p.house_no) return null;
    const same = (x) => plain(x.first_name) === plain(p.first_name) && plain(x.last_name) === plain(p.last_name)
      && (!p.name_suffix || !x.name_suffix || x.name_suffix === p.name_suffix);
    const hit = q("SELECT first_name, last_name, name_suffix FROM waste_owners WHERE owner_type = 'person' AND house_no = ?").all(p.house_no).find(same)
      || q("SELECT first_name, last_name, name_suffix FROM users WHERE account_type = 'person' AND house_no = ? AND id <> ?").all(p.house_no, excludeUserId).find(same);
    return hit ? personName(hit) : null;
  }

  // ------------------------------------------------------------ návrhy spárovania pre úrad
  function pairSuggestions(o) {
    const linked = new Set(q('SELECT user_id FROM waste_owner_accounts WHERE owner_id = ?').all(o.id).map((r) => r.user_id));
    const base = "SELECT id, name, email, first_name, last_name, name_suffix, house_no, ico FROM users WHERE role = 'citizen' AND active = 1 AND email_verified_at IS NOT NULL";
    const rows = isBusiness(o.owner_type) && o.ico
      ? q(`${base} AND ico = ?`).all(o.ico).map((u) => ({ ...u, reason: `IČO ${o.ico}` }))
      : o.house_no ? q(`${base} AND house_no = ?`).all(o.house_no)
        .filter((u) => plain(u.first_name) === plain(o.first_name) && plain(u.last_name) === plain(o.last_name))
        .map((u) => ({ ...u, reason: `meno a číslo domu ${o.house_no}` })) : [];
    return rows.filter((u) => !linked.has(u.id)).slice(0, 10).map((u) => ({ id: u.id, name: u.name, email: u.email, reason: u.reason }));
  }

  // ------------------------------------------------------------ import platiteľov z CSV (kontrola pred uložením)
  const CSV_COLUMNS = { typ: 'owner_type', meno: 'first_name', priezvisko: 'last_name', 'st ml': 'name_suffix', 'cislo domu': 'house_no', ulica: 'street',
    'obchodne meno': 'company_name', ico: 'ico', dic: 'dic', 'ic dph': 'ic_dph', sidlo: 'seat', prevadzka: 'premises', 'kontaktna osoba': 'contact_person' };
  const CSV_TYPES = { '': 'person', obcan: 'person', person: 'person', podnikatel: 'business_fo', fo: 'business_fo', business_fo: 'business_fo',
    firma: 'business_po', po: 'business_po', business_po: 'business_po' };
  const MAX_OWNER_ROWS = 5000;
  function parseOwnersCsv(buf) {
    const { decodeCsv, splitCsvLine } = require('./waste'); // až pri volaní – waste.js načítava tento modul
    const lines = decodeCsv(buf).split(/\r?\n/);
    const headerIdx = lines.findIndex((l) => l.trim());
    if (headerIdx < 0) throw new HttpError(400, 'Súbor je prázdny.');
    const sep = [';', '\t', ','].map((s) => [s, lines[headerIdx].split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
    const cols = splitCsvLine(lines[headerIdx], sep).map((c) => CSV_COLUMNS[plain(c).replace(/[_\s.]+/g, ' ').trim()]);
    if (!cols.includes('house_no') || !(cols.includes('last_name') || cols.includes('company_name'))) {
      throw new HttpError(400, 'V prvom riadku chýbajú stĺpce. Potrebné sú aspoň cislo_domu a priezvisko alebo obchodne_meno. Použite vzor CSV.');
    }
    const rows = [];
    for (let i = headerIdx + 1; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      const v = splitCsvLine(lines[i], sep); const r = { line: i + 1 };
      cols.forEach((c, j) => { if (c) r[c] = v[j] ?? ''; });
      rows.push(r);
      if (rows.length > MAX_OWNER_ROWS) throw new HttpError(400, `Súbor má viac ako ${MAX_OWNER_ROWS} riadkov. Rozdeľte ho.`);
    }
    return rows;
  }
  // Riadky sa ukladajú postupne v jednej transakcii, takže menovci a duplicitné prevádzky sa nájdu aj v rámci súboru.
  // Pri kontrole (dry) sa transakcia na konci vráti späť.
  route('POST', '/api/waste/owners/import', async (ctx) => {
    const user = needStaff(ctx); const dry = ctx.url.searchParams.get('dry') === '1';
    const rows = parseOwnersCsv(await readBodyLimited(ctx.req));
    const result = { rowsNew: 0, rowsRejected: 0, errors: [], warnings: [] };
    db.exec('BEGIN');
    try {
      for (const r of rows) {
        try {
          const type = CSV_TYPES[plain(r.owner_type || '')];
          if (!type) throw new HttpError(400, 'Neplatný typ (občan, podnikateľ alebo firma).');
          const o = readOwner({ ...r, owner_type: type, name_suffix: (r.name_suffix || '').replace(/^(st|ml)$/i, (m) => m.toLowerCase() + '.') });
          const warning = checkOwner(o);
          q(`INSERT INTO waste_owners (${OWNER_COLUMNS.join(', ')}, created_by) VALUES (${OWNER_COLUMNS.map(() => '?').join(',')},?)`).run(...OWNER_COLUMNS.map((c) => o[c]), user.id);
          result.rowsNew++;
          if (warning) result.warnings.push({ line: r.line, warning });
        } catch (e) {
          if (!(e instanceof HttpError)) throw e;
          result.rowsRejected++;
          if (result.errors.length < 200) result.errors.push({ line: r.line, error: e.message });
        }
      }
      db.exec(dry ? 'ROLLBACK' : 'COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    if (!dry) audit(user.id, 'waste.owner_import', `nových ${result.rowsNew}, odmietnutých ${result.rowsRejected}`);
    json(ctx.res, 200, { ...result, dryRun: dry });
  });

  return { pairCodeForRegistration, pairPending, findNamesake };
};
module.exports.ownerLabel = ownerLabel;
module.exports.normalizeCode = normalizeCode;
module.exports.NAME_RE = NAME_RE;
module.exports.HOUSE_RE = HOUSE_RE;
module.exports.SUFFIXES = SUFFIXES;
module.exports.OWNER_TYPES = OWNER_TYPES;
module.exports.MAX_STREET = MAX_STREET;
module.exports.MAX_SEAT = MAX_SEAT;
module.exports.MAX_COMPANY = MAX_COMPANY;
module.exports.generateCode = generateCode;
module.exports.CODE_ALPHABET = CODE_ALPHABET;
module.exports.ownerAddress = ownerAddress;
module.exports.plainName = plain;
module.exports.normalizeIco = normalizeIco;
module.exports.OWNER_TYPE_LABELS = OWNER_TYPE_LABELS;
