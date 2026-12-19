'use strict';
// Odpady: čítanie CSV z Excelu (kódovanie, oddeľovače, hlavičky) a kontrola jedného záznamu.
const assert = require('node:assert');
const { parseCsv, checkRecord } = require('../lib/waste');

const today = '2026-12-13';
// UTF-8 s BOM, bodkočiarka, desatinná čiarka, slovenský dátum
let r = parseCsv(Buffer.from('﻿datum;cislo_nadoby;druh;hmotnost_kg\r\n9. 12. 2026;ru-0042;Zmesový komunálny odpad;24,6\r\n\r\n', 'utf8'));
assert.deepStrictEqual(r, [{ line: 2, date: '9. 12. 2026', bin: 'ru-0042', type: 'Zmesový komunálny odpad', kg: '24,6' }]);
assert.deepStrictEqual(checkRecord(r[0], today), { date: '2026-12-09', bin: 'RU-0042', type: 'komunalny', kg: 24.6 });
// iné poradie a názvy stĺpcov (s diakritikou a jednotkou v zátvorke)
r = parseCsv(Buffer.from('Nádoba;Hmotnosť (kg);Dátum;Druh odpadu\r\nA1;3.5;2026-12-01;Papier', 'utf8'));
assert.deepStrictEqual(checkRecord(r[0], today), { date: '2026-12-01', bin: 'A1', type: 'papier', kg: 3.5 });
// windows-1250 (Excel v slovenskom Windows): ý = 0xFD, á = 0xE1
const win = Buffer.from([...Buffer.from('datum;cislo_nadoby;druh;hmotnost_kg\n2026-12-01;A1;Zmesov', 'latin1'), 0xFD, ...Buffer.from(' komun', 'latin1'), 0xE1, ...Buffer.from('lny odpad;10', 'latin1')]);
assert.strictEqual(checkRecord(parseCsv(win)[0], today).type, 'komunalny', 'windows-1250 ý a á');
// čiarka ako oddeľovač a úvodzovky
r = parseCsv(Buffer.from('datum,cislo_nadoby,druh,hmotnost_kg\n2026-12-01,"B 7",plast,"4,5"\n'));
assert.deepStrictEqual(checkRecord(r[0], today), { error: 'neplatné číslo nádoby „B 7“' });
assert.strictEqual(r[0].kg, '4,5');
// chybné hodnoty
const bad = (x) => checkRecord({ date: '2026-12-01', bin: 'A1', type: 'sklo', kg: '5', ...x }, today).error;
assert.match(bad({ date: '31. 2. 2026' }), /neplatný dátum/);
assert.match(bad({ date: '2026-12-14' }), /v budúcnosti/);
assert.match(bad({ type: 'kamene' }), /neznámy druh/);
assert.match(bad({ kg: '0' }), /neplatná hmotnosť/);
assert.match(bad({ kg: '-3' }), /neplatná hmotnosť/);
assert.match(bad({ kg: '9000' }), /neplatná hmotnosť/);
assert.match(bad({ bin: 'A1;DROP' }), /neplatné číslo nádoby/);
assert.strictEqual(bad({ kg: '1 250,5' }), undefined, 'medzera v tisícoch a desatinná čiarka');
// chýbajúce stĺpce
assert.throws(() => parseCsv(Buffer.from('datum;nadoba\n2026-12-01;A1')), /chýbajú stĺpce: druh, hmotnost_kg/);
assert.throws(() => parseCsv(Buffer.from('  \n')), /prázdny/);
// poplatky: dočasný vzorec a čítanie súm v eurách
const { computeFee, parseEuroE4 } = require('../lib/waste-fees');
assert.strictEqual(parseEuroE4('1,20'), 12000); assert.strictEqual(parseEuroE4('0.035'), 350); assert.strictEqual(parseEuroE4(' 1 200 € '), 12000000);
for (const bad of ['', 'abc', '-1', '1,23456', '1e3', '100001']) assert.strictEqual(parseEuroE4(bad), null, bad);
const prices = { handling_120: 12000, handling_1100: 85000, chip: 30000, per_kg: 300 }; // 1,20 €; 8,50 €; 3 €; 0,03 €/kg
const fee = computeFee([{ code: 'A', size_l: 120, collections: 26, kg: 512.4 }, { code: 'B', size_l: null, collections: 4, kg: 10 }], prices);
assert.deepStrictEqual(fee.lines.map((l) => [l.handling_cents, l.chip_cents, l.kg_cents, l.total_cents, l.missingSize]), [[3120, 300, 1537, 4957, false], [0, 300, 30, 330, true]]);
assert.strictEqual(fee.total_cents, 5287);
assert.strictEqual(computeFee([], prices).total_cents, 0);
assert.strictEqual(fee.flat_cents, 0);
const withFlat = computeFee([{ code: 'A', size_l: 120, collections: 1, kg: 0 }], { ...prices, flat: 100000 }); // paušál 10 € raz za platiteľa
assert.deepStrictEqual([withFlat.flat_cents, withFlat.total_cents], [1000, 120 + 300 + 1000]);
// IČO: kontrolná číslica, doplnenie úvodných núl
const { normalizeIco } = require('../lib/waste-owners');
assert.strictEqual(normalizeIco('35 763 469'), '35763469'); assert.strictEqual(normalizeIco('151653'), '00151653');
for (const bad of ['12345678', '1234', '123456789', 'abcdefgh', '']) assert.strictEqual(normalizeIco(bad), null, bad);
console.log('✓ Odpady: poplatky (vývozy × cena podľa veľkosti + čip + kg + ročný paušál, sumy v centoch, nezadaná veľkosť), kontrola IČO');
console.log('✓ Odpady: CSV z Excelu (UTF-8 aj windows-1250, ; aj ,), slovenský dátum a desatinná čiarka, odmietnutie chybných riadkov');
