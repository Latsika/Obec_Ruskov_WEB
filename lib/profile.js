'use strict';
/*
 * Údaje konta občana (registrácia a sekcia Moje údaje v Konte).
 * - Typ: občan (person), podnikateľ – fyzická osoba (business_fo), firma – právnická osoba (business_po).
 * - Meno a priezvisko sú povinné pri každom type (pri firme ide o osobu, ktorá konto používa).
 * - Občan: nepovinne číslo domu, ulica a rozlíšenie st./ml. (pre evidenciu poplatku za odpad).
 * - Podnikateľ a firma: povinne obchodné meno a IČO, nepovinne DIČ, IČ DPH a sídlo.
 * Kontroly sú rovnaké ako pri platiteľoch v lib/waste-owners.js.
 */
const { NAME_RE, HOUSE_RE, SUFFIXES, OWNER_TYPES, MAX_STREET, MAX_SEAT, MAX_COMPANY, normalizeIco } = require('./waste-owners');

const PROFILE_FIELDS = ['account_type', 'first_name', 'last_name', 'name_suffix', 'house_no', 'street', 'company_name', 'ico', 'dic', 'ic_dph', 'seat'];

function readProfile(b, HttpError) {
  const clean = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');
  const type = b.account_type || 'person';
  if (!OWNER_TYPES.includes(type)) throw new HttpError(400, 'Neplatný typ konta.');
  const p = Object.fromEntries(PROFILE_FIELDS.map((k) => [k, null]));
  p.account_type = type;
  p.first_name = clean(b.first_name); p.last_name = clean(b.last_name);
  if (!NAME_RE.test(p.first_name)) throw new HttpError(400, 'Zadajte meno (písmená, medzera alebo pomlčka, najviac 60 znakov).');
  if (!NAME_RE.test(p.last_name)) throw new HttpError(400, 'Zadajte priezvisko (písmená, medzera alebo pomlčka, najviac 60 znakov).');
  if (type === 'person') {
    p.name_suffix = clean(b.name_suffix) || null;
    if (p.name_suffix && !SUFFIXES.includes(p.name_suffix)) throw new HttpError(400, 'Rozlíšenie mena môže byť iba st. alebo ml.');
    const house = String(b.house_no ?? '').replace(/\s+/g, '').toUpperCase();
    if (house && !HOUSE_RE.test(house)) throw new HttpError(400, 'Číslo domu zadajte napr. 123 alebo 123/A, alebo pole nechajte prázdne.');
    p.house_no = house || null;
    p.street = clean(b.street) || null;
    if (p.street && p.street.length > MAX_STREET) throw new HttpError(400, `Názov ulice môže mať najviac ${MAX_STREET} znakov.`);
  } else {
    p.company_name = clean(b.company_name);
    if (!p.company_name || p.company_name.length > MAX_COMPANY) throw new HttpError(400, `Zadajte obchodné meno (najviac ${MAX_COMPANY} znakov).`);
    p.ico = normalizeIco(b.ico);
    if (!p.ico) throw new HttpError(400, 'Neplatné IČO. Zadajte 8 číslic, napr. 35763469.');
    const dic = String(b.dic ?? '').replace(/\s+/g, '');
    if (dic && !/^\d{10}$/.test(dic)) throw new HttpError(400, 'DIČ má 10 číslic.');
    const icDph = String(b.ic_dph ?? '').replace(/\s+/g, '').toUpperCase();
    if (icDph && !/^SK\d{10}$/.test(icDph)) throw new HttpError(400, 'IČ DPH má tvar SK a 10 číslic, napr. SK2020123456.');
    p.dic = dic || null; p.ic_dph = icDph || null;
    p.seat = clean(b.seat) || null;
    if (p.seat && p.seat.length > MAX_SEAT) throw new HttpError(400, `Sídlo môže mať najviac ${MAX_SEAT} znakov.`);
  }
  p.name = `${p.first_name} ${p.last_name}${p.name_suffix ? ' ' + p.name_suffix : ''}`;
  return p;
}

module.exports = { readProfile, PROFILE_FIELDS };
