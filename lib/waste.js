'use strict';
/*
 * Vážený odpad.
 * - Firma váži nádoby, nie ľudí. Nádoba patrí majiteľovi (lib/waste-owners.js); občan vidí iba váženia nádob majiteľov,
 *   s ktorými je jeho konto spárované.
 * - Verejne sa zobrazujú iba súčty; súčet z menej ako MIN_BINS nádob sa nezobrazí (nedá sa z neho vyčítať domácnosť).
 * - Údaje prichádzajú dvoma cestami, obe končia v importRecords():
 *     1. CSV z Excelu, ktorý nahrá pracovník úradu (POST /api/waste/import),
 *     2. API firmy: príjmový endpoint POST /api/waste/ingest s tokenom (zapne sa nastavením WASTE_INGEST_TOKEN).
 *        Ak firma ponúkne vlastné API na sťahovanie, stačí prevodník, ktorý zavolá importRecords() so záznamami.
 */
const crypto = require('node:crypto');
const { BIN_SIZES } = require('./waste-fees');
const { ownerLabel, ownerAddress } = require('./waste-owners');

const WASTE_TYPES = [
  { code: 'komunalny', name: 'Zmesový komunálny odpad', aliases: ['komunalny', 'zmesovy', 'zmesovy komunalny', 'zmesovy komunalny odpad', 'kko', 'zko', '200301'] },
  { code: 'plast', name: 'Plasty', aliases: ['plast', 'plasty', 'plasty a kovy', '200139'] },
  { code: 'papier', name: 'Papier', aliases: ['papier', 'papier a lepenka', '200101'] },
  { code: 'sklo', name: 'Sklo', aliases: ['sklo', '200102'] },
  { code: 'bio', name: 'Bioodpad', aliases: ['bio', 'bioodpad', 'biologicky rozlozitelny odpad', '200201'] },
];
const MIN_BINS = 5;          // menej nádob v súčte = súčet sa verejne nezobrazí
const MAX_KG = 5000;         // jedno váženie (kontajner 1100 l je výrazne menej; ochrana proti preklepu)
const MAX_ROWS = 100_000;    // riadkov v jednom súbore alebo volaní
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const BIN_RE = /^[A-Z0-9][A-Z0-9\-_/.]{0,39}$/;
const CHIP_RE = /^[A-Z0-9][A-Z0-9-]{2,39}$/; // formát od firmy zatiaľ nepoznáme: písmená, číslice, pomlčka
const CHIP_REASONS = ['lost', 'damaged', 'other']; // dôvod výmeny čipu: stratený, poškodený, iný

const plain = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[_\s]+/g, ' ').trim();
const TYPE_BY_ALIAS = new Map(WASTE_TYPES.flatMap((t) => [[t.code, t.code], [plain(t.name), t.code], ...t.aliases.map((a) => [plain(a), t.code])]));

// ------------------------------------------------------------ CSV
// Excel v slovenskom Windows ukladá CSV s bodkočiarkou a v kódovaní windows-1250; UTF-8 (aj s BOM) tiež funguje.
function decodeCsv(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, ''); }
  catch { return new TextDecoder('windows-1250').decode(buf); }
}
function splitCsvLine(line, sep) {
  const out = []; let cur = ''; let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') quoted = false; else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((v) => v.trim());
}
const HEADERS = {
  date: ['datum', 'datum zberu', 'datum vazenia', 'date'],
  bin: ['cislo nadoby', 'nadoba', 'kod nadoby', 'cip', 'bin', 'bin code'],
  type: ['druh', 'druh odpadu', 'typ', 'type'],
  kg: ['hmotnost kg', 'hmotnost', 'kg', 'vaha', 'vaha kg', 'weight kg', 'weight'],
};
// Vráti záznamy { line, date, bin, type, kg } (ešte neoverené) alebo vyhodí chybu s popisom pre človeka.
function parseCsv(buf) {
  const lines = decodeCsv(buf).split(/\r?\n/);
  const headerIdx = lines.findIndex((l) => l.trim());
  if (headerIdx < 0) throw new Error('Súbor je prázdny.');
  const header = lines[headerIdx];
  const sep = [';', '\t', ','].map((s) => [s, header.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const cols = splitCsvLine(header, sep).map((c) => plain(c).replace(/[()[\]]/g, '').trim());
  const col = {};
  for (const [key, names] of Object.entries(HEADERS)) col[key] = cols.findIndex((c) => names.includes(c));
  const missing = Object.entries(col).filter(([, i]) => i < 0).map(([k]) => ({ date: 'datum', bin: 'cislo_nadoby', type: 'druh', kg: 'hmotnost_kg' })[k]);
  if (missing.length) throw new Error(`V prvom riadku chýbajú stĺpce: ${missing.join(', ')}. Použite vzor CSV.`);
  const records = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const v = splitCsvLine(lines[i], sep);
    records.push({ line: i + 1, date: v[col.date], bin: v[col.bin], type: v[col.type], kg: v[col.kg] });
    if (records.length > MAX_ROWS) throw new Error(`Súbor má viac ako ${MAX_ROWS} riadkov. Rozdeľte ho.`);
  }
  return records;
}

// ------------------------------------------------------------ overenie jedného záznamu
function parseDate(s) {
  s = String(s ?? '').trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  let y, mo, d;
  if (m) [, y, mo, d] = m.map(Number);
  else if ((m = /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})$/.exec(s))) [, d, mo, y] = m.map(Number);
  else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
function parseKg(v) {
  const s = String(v ?? '').trim().replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}
function checkRecord(r, today) {
  const date = parseDate(r.date);
  if (!date) return { error: `neplatný dátum „${String(r.date ?? '').slice(0, 20)}“ (použite 2026-12-01 alebo 1. 12. 2026)` };
  if (date > today) return { error: `dátum ${date} je v budúcnosti` };
  if (date < '2000-01-01') return { error: `dátum ${date} je príliš starý` };
  const bin = String(r.bin ?? '').trim().toUpperCase();
  if (!BIN_RE.test(bin)) return { error: `neplatné číslo nádoby „${String(r.bin ?? '').slice(0, 40)}“` };
  const type = TYPE_BY_ALIAS.get(plain(r.type));
  if (!type) return { error: `neznámy druh odpadu „${String(r.type ?? '').slice(0, 40)}“ (povolené: ${WASTE_TYPES.map((t) => t.name).join(', ')})` };
  const kg = parseKg(r.kg);
  if (kg === null || kg <= 0 || kg > MAX_KG) return { error: `neplatná hmotnosť „${String(r.kg ?? '').slice(0, 20)}“ (kg, väčšia ako 0 a najviac ${MAX_KG})` };
  return { date, bin, type, kg: Math.round(kg * 100) / 100 };
}

module.exports = function register({ route, need, json, HttpError, readJson, readBody, db, audit, cfg }) {
  const q = (sql) => db.prepare(sql);

  // Číslo čipu z požiadavky: bez medzier, veľkými písmenami; prázdne = null. Neplatný formát = chyba 400.
  const readChip = (value) => {
    if (value === null || value === undefined || String(value).trim() === '') return null;
    const chip = String(value).replace(/\s+/g, '').toUpperCase();
    if (!CHIP_RE.test(chip)) throw new HttpError(400, 'Číslo čipu môže obsahovať iba písmená, číslice a pomlčku (3 – 40 znakov).');
    return chip;
  };
  // Čip nesmie mať iná nádoba a nesmie byť zablokovaný (vymenený).
  const checkChipFree = (chip, code) => {
    const other = q('SELECT code FROM waste_bins WHERE chip_no = ? AND code <> ?').get(chip, code);
    if (other) throw new HttpError(400, `Čip ${chip} už má nádoba ${other.code}.`);
    const blocked = q('SELECT bin_code FROM waste_chip_history WHERE chip_no = ?').get(chip);
    if (blocked) throw new HttpError(400, `Čip ${chip} je zablokovaný (vymenený pri nádobe ${blocked.bin_code}).`);
  };
  const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const canUpload = (u) => ['admin', 'employee', 'mayor'].includes(u.role) || (u.role === 'deputy' && u.deputyMayor);
  const needUploader = (ctx) => { const u = need(ctx); if (!canUpload(u)) throw new HttpError(403, 'Na nahrávanie údajov o odpadoch nemáte oprávnenie.'); return u; };

  // Spoločný vstup pre CSV aj API. Uloží platné záznamy (rovnaká nádoba + deň + druh = prepis), vráti súhrn a chyby.
  function importRecords(records, { source, filename = null, userId = null, dryRun = false }) {
    const today = todayIso(); const rejected = []; const valid = new Map();
    for (const r of records) {
      const c = checkRecord(r, today);
      if (c.error) { rejected.push({ line: r.line, error: c.error }); continue; }
      valid.set(`${c.bin}|${c.date}|${c.type}`, c); // duplicita v súbore: platí posledný riadok
    }
    const exists = q('SELECT 1 FROM waste_weighings WHERE bin_code = ? AND collected_on = ? AND waste_type = ?');
    let rowsNew = 0; let rowsUpdated = 0;
    for (const c of valid.values()) { if (exists.get(c.bin, c.date, c.type)) rowsUpdated++; else rowsNew++; }
    const newBins = new Set([...valid.values()].map((c) => c.bin).filter((b) => !q('SELECT 1 FROM waste_bins WHERE code = ?').get(b))).size;
    const result = { rowsNew, rowsUpdated, rowsRejected: rejected.length, newBins, errors: rejected.slice(0, 50), dryRun };
    if (dryRun || !valid.size) return result;
    db.exec('BEGIN');
    try {
      result.importId = Number(q('INSERT INTO waste_imports (source, filename, rows_new, rows_updated, rows_rejected, user_id) VALUES (?,?,?,?,?,?)')
        .run(source, filename, rowsNew, rowsUpdated, rejected.length, userId).lastInsertRowid);
      const bin = q('INSERT OR IGNORE INTO waste_bins (code) VALUES (?)');
      const up = q(`INSERT INTO waste_weighings (bin_code, collected_on, waste_type, weight_kg, import_id) VALUES (?,?,?,?,?)
        ON CONFLICT (bin_code, collected_on, waste_type) DO UPDATE SET weight_kg = excluded.weight_kg, import_id = excluded.import_id`);
      for (const c of valid.values()) { bin.run(c.bin); up.run(c.bin, c.date, c.type, c.kg, result.importId); }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(userId, 'waste.import', `${source}${filename ? ' ' + filename : ''}: nové ${rowsNew}, prepísané ${rowsUpdated}, odmietnuté ${rejected.length}`);
    return result;
  }

  // ------------------------------------------------------------ obdobie z URL
  function readPeriod(sp) {
    const years = q("SELECT DISTINCT substr(collected_on, 1, 4) y FROM waste_weighings ORDER BY y DESC").all().map((r) => Number(r.y));
    const year = Number(sp.get('year')) || years[0] || new Date().getFullYear();
    const month = Number(sp.get('month')) || null;
    if (year < 2000 || year > 2100 || (month && (month < 1 || month > 12))) throw new HttpError(400, 'Neplatné obdobie.');
    const from = month ? `${year}-${String(month).padStart(2, '0')}-01` : `${year}-01-01`;
    const to = month ? `${year}-${String(month).padStart(2, '0')}-31` : `${year}-12-31`;
    return { years, year, month, from, to };
  }
  const hide = (rows) => rows.map((r) => (r.bins < MIN_BINS ? { ...r, kg: null } : r)); // malé súčty sa nezobrazia

  // ------------------------------------------------------------ verejné súčty
  route('GET', '/api/waste/summary', (ctx) => {
    const p = readPeriod(ctx.url.searchParams);
    const totals = hide(q(`SELECT waste_type type, ROUND(SUM(weight_kg), 1) kg, COUNT(DISTINCT bin_code) bins FROM waste_weighings
      WHERE collected_on BETWEEN ? AND ? GROUP BY waste_type`).all(p.from, p.to));
    const byMonth = hide(q(`SELECT CAST(substr(collected_on, 6, 2) AS INTEGER) month, waste_type type, ROUND(SUM(weight_kg), 1) kg, COUNT(DISTINCT bin_code) bins
      FROM waste_weighings WHERE collected_on BETWEEN ? AND ? GROUP BY month, waste_type ORDER BY month`).all(`${p.year}-01-01`, `${p.year}-12-31`));
    // posledný zber každého druhu (celkovo, nie v zvolenom období)
    const last = hide(q(`SELECT w.waste_type type, w.collected_on date, ROUND(SUM(w.weight_kg), 1) kg, COUNT(*) bins FROM waste_weighings w
      JOIN (SELECT waste_type, MAX(collected_on) d FROM waste_weighings GROUP BY waste_type) m ON m.waste_type = w.waste_type AND m.d = w.collected_on
      GROUP BY w.waste_type`).all());
    json(ctx.res, 200, { types: WASTE_TYPES.map(({ code, name }) => ({ code, name })), years: p.years, year: p.year, month: p.month, minBins: MIN_BINS, totals, byMonth, last });
  });

  // ------------------------------------------------------------ môj odpad (iba nádoby majiteľov spárovaných s prihláseným)
  route('GET', '/api/waste/mine', (ctx) => {
    const user = need(ctx); const p = readPeriod(ctx.url.searchParams);
    const myOwners = 'owner_id IN (SELECT owner_id FROM waste_owner_accounts WHERE user_id = ?)';
    const binRows = q(`SELECT code, size_l, chip_no FROM waste_bins WHERE ${myOwners} ORDER BY code`).all(user.id);
    const bins = binRows.map((r) => r.code);
    if (!bins.length) { json(ctx.res, 200, { bins: [] }); return; }
    const mine = `bin_code IN (SELECT code FROM waste_bins WHERE ${myOwners})`;
    const last = q(`SELECT w.waste_type type, w.collected_on date, ROUND(SUM(w.weight_kg), 1) kg FROM waste_weighings w
      JOIN (SELECT waste_type, MAX(collected_on) d FROM waste_weighings WHERE ${mine} GROUP BY waste_type) m ON m.waste_type = w.waste_type AND m.d = w.collected_on
      WHERE w.${mine} GROUP BY w.waste_type`).all(user.id, user.id);
    const period = q(`SELECT waste_type type, ROUND(SUM(weight_kg), 1) kg, COUNT(*) collections FROM waste_weighings WHERE ${mine} AND collected_on BETWEEN ? AND ? GROUP BY waste_type`).all(user.id, p.from, p.to);
    const allTime = q(`SELECT waste_type type, ROUND(SUM(weight_kg), 1) kg, MIN(collected_on) since FROM waste_weighings WHERE ${mine} GROUP BY waste_type`).all(user.id);
    json(ctx.res, 200, { bins, sizes: binRows, year: p.year, month: p.month, last, period, allTime });
  });

  // ------------------------------------------------------------ úrad: nahrávanie CSV, história, nádoby
  const cleanName = (s) => (typeof s === 'string' && s ? s.replace(/[^\w.\- ]+/g, '_').slice(0, 100) : null);
  route('POST', '/api/waste/import', async (ctx) => {
    const user = needUploader(ctx);
    const buf = await readBody(ctx.req, MAX_FILE_BYTES);
    const filename = cleanName(ctx.url.searchParams.get('name')) || 'subor.csv';
    let records;
    try { records = parseCsv(buf); } catch (e) { throw new HttpError(400, e.message); }
    json(ctx.res, 200, importRecords(records, { source: 'csv', filename, userId: user.id, dryRun: ctx.url.searchParams.get('dry') === '1' }));
  });

  route('GET', '/api/waste/admin', (ctx) => {
    const user = needUploader(ctx);
    const imports = q(`SELECT i.id, i.source, i.filename, i.rows_new, i.rows_updated, i.rows_rejected, i.created_at, u.name user FROM waste_imports i
      LEFT JOIN users u ON u.id = i.user_id ORDER BY i.id DESC LIMIT 30`).all();
    const stats = q(`SELECT (SELECT COUNT(*) FROM waste_bins) bins, (SELECT COUNT(*) FROM waste_bins WHERE owner_id IS NOT NULL) assigned,
      (SELECT COUNT(*) FROM waste_weighings) weighings, (SELECT MAX(collected_on) FROM waste_weighings) last_date`).get();
    let bins = null;
    if (['admin', 'employee'].includes(user.role)) { // nádoby s majiteľmi vidí úrad (starosta a zástupca iba nahrávajú)
      const term = String(ctx.url.searchParams.get('q') || '').trim().toUpperCase().slice(0, 40);
      bins = q(`SELECT b.code, b.size_l, b.chip_no, b.owner_id, o.owner_type, o.first_name, o.last_name, o.name_suffix, o.company_name, o.premises, o.ico, o.house_no, o.street,
          (SELECT MAX(collected_on) FROM waste_weighings w WHERE w.bin_code = b.code) last_date
        FROM waste_bins b LEFT JOIN waste_owners o ON o.id = b.owner_id
        WHERE ? = '' OR b.code LIKE ? OR b.chip_no LIKE ? OR UPPER(COALESCE(o.first_name, '') || ' ' || COALESCE(o.last_name, '')) LIKE ? OR UPPER(o.company_name) LIKE ? OR o.ico = ? OR o.house_no LIKE ?
          OR b.code IN (SELECT bin_code FROM waste_chip_history WHERE chip_no LIKE ?)
        ORDER BY b.code LIMIT 200`).all(term, `%${term}%`, `%${term}%`, `%${term}%`, `%${term}%`, term.replace(/\s+/g, ''), `${term}`, `%${term}%`)
        .map(({ owner_type, first_name, last_name, name_suffix, company_name, premises, ico, house_no, street, ...b }) => ({ ...b,
          owner: b.owner_id ? ownerLabel({ owner_type, first_name, last_name, name_suffix, company_name, premises }) : null,
          address: b.owner_id ? ownerAddress({ house_no, street }) : null }));
    }
    json(ctx.res, 200, { stats, imports, bins, sizes: BIN_SIZES, types: WASTE_TYPES.map(({ code, name }) => ({ code, name })), apiEnabled: !!cfg.wasteIngestToken });
  });

  // Body: { owner_id } priradí nádobu majiteľovi, { owner_id: null } priradenie zruší, { size_l } nastaví veľkosť
  // (110, 120, 240, 1100; null = nezadaná), { chip_no } nastaví prvé číslo čipu. Kľúč, ktorý v tele nie je, sa nemení.
  // Nádoba priradená majiteľovi musí mať číslo čipu. Admin a zamestnanec.
  route('PUT', '/api/waste/bins/:code', async (ctx) => {
    const staff = need(ctx, 'admin', 'employee'); const code = String(ctx.params.code).toUpperCase();
    if (!BIN_RE.test(code)) throw new HttpError(400, 'Neplatné číslo nádoby.');
    const b = await readJson(ctx.req);
    const sizeGiven = 'size_l' in b; const ownerGiven = 'owner_id' in b; const chipGiven = 'chip_no' in b;
    if (sizeGiven && b.size_l !== null && !BIN_SIZES.includes(Number(b.size_l))) throw new HttpError(400, `Veľkosť nádoby musí byť ${BIN_SIZES.join(', ')} l.`);
    const chip = chipGiven ? readChip(b.chip_no) : null;
    if (chip) checkChipFree(chip, code);
    let ownerId = null;
    if (ownerGiven && b.owner_id !== null) {
      const o = q('SELECT id FROM waste_owners WHERE id = ?').get(Number(b.owner_id));
      if (!o) throw new HttpError(400, 'Majiteľ neexistuje.');
      ownerId = o.id;
    }
    // Pri priradení majiteľovi treba čip; priradenej nádobe sa čip nezmaže. Zmena veľkosti staršej nádoby bez čipu ostáva možná.
    const current = q('SELECT owner_id, chip_no FROM waste_bins WHERE code = ?').get(code);
    // existujúci čip sa mení iba výmenou (chip-replace), aby sa starý čip zapísal do histórie a zablokoval
    if (chipGiven && current?.chip_no && chip !== current.chip_no) throw new HttpError(400, 'Na zmenu čipu použite Vymeniť čip.');
    const chipAfter = chipGiven ? chip : current?.chip_no ?? null;
    const assignedAfter = ownerGiven ? ownerId !== null : !!current?.owner_id;
    if ((ownerGiven && ownerId !== null && !chipAfter) || (chipGiven && !chip && assignedAfter)) throw new HttpError(400, 'Nádoba priradená majiteľovi musí mať číslo čipu.');
    q('INSERT OR IGNORE INTO waste_bins (code) VALUES (?)').run(code);
    if (ownerGiven) q('UPDATE waste_bins SET owner_id = ? WHERE code = ?').run(ownerId, code);
    if (sizeGiven) q('UPDATE waste_bins SET size_l = ? WHERE code = ?').run(b.size_l === null ? null : Number(b.size_l), code);
    if (chipGiven) q('UPDATE waste_bins SET chip_no = ? WHERE code = ?').run(chip, code);
    audit(staff.id, 'waste.bin_assign', `${code}${ownerGiven ? ` → majiteľ ${ownerId ? '#' + ownerId : 'nikto'}` : ''}${sizeGiven ? ` veľkosť ${b.size_l ?? '—'} l` : ''}${chipGiven ? ` čip ${chip ?? '—'}` : ''}`);
    json(ctx.res, 200, { ok: true });
  });

  // Výmena čipu (stratený, poškodený, iný dôvod): nádoba ostáva, takže váženia, poplatky a priradenie sa nemenia.
  // Starý čip sa zapíše do histórie a je natrvalo zablokovaný. Body: { chip_no, reason, note }. Iba admin.
  route('POST', '/api/waste/bins/:code/chip-replace', async (ctx) => {
    const admin = need(ctx, 'admin'); const code = String(ctx.params.code).toUpperCase();
    if (!BIN_RE.test(code)) throw new HttpError(400, 'Neplatné číslo nádoby.');
    const b = await readJson(ctx.req);
    const bin = q('SELECT chip_no FROM waste_bins WHERE code = ?').get(code);
    if (!bin) throw new HttpError(404, 'Nádoba neexistuje.');
    if (!bin.chip_no) throw new HttpError(400, 'Nádoba ešte nemá čip. Zadajte ho priamo pri nádobe.');
    const chip = readChip(b.chip_no);
    if (!chip) throw new HttpError(400, 'Zadajte nové číslo čipu.');
    if (chip === bin.chip_no) throw new HttpError(400, 'Nové číslo čipu je rovnaké ako súčasné.');
    checkChipFree(chip, code);
    if (!CHIP_REASONS.includes(b.reason)) throw new HttpError(400, 'Vyberte dôvod výmeny: stratený, poškodený alebo iný.');
    const note = typeof b.note === 'string' ? b.note.trim() : '';
    if (note.length > 200) throw new HttpError(400, 'Poznámka môže mať najviac 200 znakov.');
    db.exec('BEGIN');
    try {
      q('INSERT INTO waste_chip_history (bin_code, chip_no, reason, note, replaced_by, user_id) VALUES (?,?,?,?,?,?)').run(code, bin.chip_no, b.reason, note || null, chip, admin.id);
      q('UPDATE waste_bins SET chip_no = ? WHERE code = ?').run(chip, code);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(admin.id, 'waste.chip_replace', `${code}: ${bin.chip_no} → ${chip} (${b.reason})`);
    json(ctx.res, 200, { ok: true });
  });

  // ------------------------------------------------------------ príprava na API firmy
  // Firma posiela { records: [{ date, bin, type, kg }] } s hlavičkou Authorization: Bearer <WASTE_INGEST_TOKEN>.
  // Bez nastaveného tokenu endpoint neexistuje (404).
  route('POST', '/api/waste/ingest', { csrf: false }, async (ctx) => {
    if (!cfg.wasteIngestToken) throw new HttpError(404, 'Nenájdené.');
    const given = String(ctx.req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const a = crypto.createHash('sha256').update(given).digest(); const e = crypto.createHash('sha256').update(cfg.wasteIngestToken).digest();
    if (!given || !crypto.timingSafeEqual(a, e)) throw new HttpError(401, 'Neplatný token.');
    let body; try { body = JSON.parse((await readBody(ctx.req, MAX_FILE_BYTES)).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'Neplatný JSON.'); }
    if (!Array.isArray(body.records) || body.records.length > MAX_ROWS) throw new HttpError(400, `Očakávam { records: [...] } s najviac ${MAX_ROWS} záznamami.`);
    const records = body.records.map((r, i) => ({ line: i + 1, date: r?.date, bin: r?.bin, type: r?.type, kg: r?.kg }));
    json(ctx.res, 200, importRecords(records, { source: 'api', filename: cleanName(body.source) }));
  });

  return { importRecords, parseCsv, WASTE_TYPES };
};
module.exports.parseCsv = parseCsv;
module.exports.decodeCsv = decodeCsv;
module.exports.splitCsvLine = splitCsvLine;
module.exports.checkRecord = checkRecord;
module.exports.WASTE_TYPES = WASTE_TYPES;
