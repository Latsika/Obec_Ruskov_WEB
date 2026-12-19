'use strict';
// Odstránenie metadát z fotiek (EXIF s GPS polohou, model telefónu, čas, komentáre) pred uložením. Obraz sa nemení.
// Prísne funkcie (stripJpeg, stripPng) pri poškodenom súbore vyhodia ImageFormatError – použijú ich kontakty,
// ktoré takýto súbor odmietnu. Mierne funkcie (cleanJpeg, cleanPng) poškodený súbor vrátia bez zmeny – používajú ich podnety.

class ImageFormatError extends Error {}
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_DROPPED_CHUNKS = new Set(['tEXt', 'iTXt', 'zTXt', 'eXIf', 'tIME']);

// JPEG bez segmentov APP1–APP15 a COM; APP0 (JFIF) ostáva. keepAdobe ponechá APP14 (informácia o farbách pri CMYK).
function stripJpeg(buf, { keepAdobe = false } = {}) {
  const fail = () => { throw new ImageFormatError('Neplatný JPEG.'); };
  if (buf[0] !== 0xff || buf[1] !== 0xd8) fail();
  const parts = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) fail();
    const marker = buf[i + 1];
    if (marker === 0xff) { i += 1; continue; } // výplňový bajt
    if (marker === 0xd9 || marker === 0xda) { parts.push(buf.subarray(i)); return Buffer.concat(parts); } // koniec alebo začiatok obrazových dát
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { parts.push(buf.subarray(i, i + 2)); i += 2; continue; }
    const end = i + 2 + buf.readUInt16BE(i + 2);
    if (end > buf.length) fail();
    const isMetadata = (marker >= 0xe1 && marker <= 0xef && !(keepAdobe && marker === 0xee)) || marker === 0xfe;
    if (!isMetadata) parts.push(buf.subarray(i, end));
    i = end;
  }
  return fail();
}

// PNG bez textových, EXIF a časových blokov.
function stripPng(buf) {
  const fail = () => { throw new ImageFormatError('Neplatný PNG.'); };
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) fail();
  const parts = [PNG_SIGNATURE];
  let i = 8;
  while (i + 12 <= buf.length) {
    const end = i + 12 + buf.readUInt32BE(i);
    if (end > buf.length) fail();
    const type = buf.toString('latin1', i + 4, i + 8);
    if (!PNG_DROPPED_CHUNKS.has(type)) parts.push(buf.subarray(i, end));
    if (type === 'IEND') return Buffer.concat(parts);
    i = end;
  }
  return fail();
}

const lenient = (strip) => (buf) => { try { return strip(buf); } catch (e) { if (e instanceof ImageFormatError) return buf; throw e; } };
const cleanJpeg = lenient((buf) => stripJpeg(buf));
const cleanPng = lenient(stripPng);
const clean = (buf, ext) => (ext === 'jpg' || ext === 'jpeg' ? cleanJpeg(buf) : ext === 'png' ? cleanPng(buf) : buf);

module.exports = { clean, cleanJpeg, cleanPng, stripJpeg, stripPng, ImageFormatError, PNG_SIGNATURE };
