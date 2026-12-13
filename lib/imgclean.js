'use strict';
// Odstránenie metadát z fotiek (EXIF s GPS polohou, model telefónu, čas, komentáre) pred uložením.
// JPEG: vynechá segmenty APP1–APP15 a COM. PNG: vynechá textové a EXIF bloky. Obraz sa nemení.

function cleanJpeg(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return buf;
  const out = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return buf; // neočakávaná štruktúra → radšej nemeniť
    const marker = buf[i + 1];
    if (marker === 0xd9) { out.push(buf.subarray(i)); return Buffer.concat(out); }
    if (marker === 0xda) { out.push(buf.subarray(i)); return Buffer.concat(out); } // začiatok obrazových dát
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { out.push(buf.subarray(i, i + 2)); i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    const seg = buf.subarray(i, i + 2 + len);
    const drop = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!drop) out.push(seg);
    i += 2 + len;
  }
  return buf;
}

function cleanPng(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(sig)) return buf;
  const out = [sig]; let i = 8;
  const DROP = new Set(['tEXt', 'iTXt', 'zTXt', 'eXIf', 'tIME']);
  while (i + 12 <= buf.length) {
    const len = buf.readUInt32BE(i); const type = buf.toString('latin1', i + 4, i + 8);
    const chunk = buf.subarray(i, i + 12 + len);
    if (!DROP.has(type)) out.push(chunk);
    i += 12 + len;
    if (type === 'IEND') break;
  }
  return Buffer.concat(out);
}

const clean = (buf, ext) => (ext === 'jpg' || ext === 'jpeg' ? cleanJpeg(buf) : ext === 'png' ? cleanPng(buf) : buf);
module.exports = { clean, cleanJpeg, cleanPng };
