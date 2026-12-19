'use strict';
/**
 * Public contacts of office staff with an optional photo.
 * - Records are independent of login accounts and only the admin manages them.
 * - A photo is accepted only together with recorded consent of the employee (time and who recorded it).
 * - Photos are JPEG or PNG up to 2 MB; metadata (EXIF/GPS, comments, text chunks) is removed before saving.
 * - The public list returns e-mails encoded so that simple address-harvesting robots do not read them.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const imgclean = require('./imgclean');

const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
const PHONE_RE = /^\+?[0-9 ()/-]{6,25}$/;

const encodeEmail = (email) => (email ? Buffer.from([...email].reverse().join(''), 'utf8').toString('base64') : '');

module.exports = function register({ route, need, json, HttpError, readJson, readBody, db, audit, sec, cfg }) {
  const q = (sql) => db.prepare(sql);
  const dir = path.join(cfg.uploadsDir, 'contacts');
  fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
  const photoPath = (name) => path.join(dir, path.basename(name));
  const removePhotoFile = (name) => { if (name) fs.rmSync(photoPath(name), { force: true }); };

  const departmentsOf = (id, onlyVisible = false) => q(`SELECT d.id, d.slug, d.name FROM staff_contact_departments cd JOIN departments d ON d.id = cd.department_id
    WHERE cd.contact_id = ?${onlyVisible ? ' AND d.visible = 1' : ''} ORDER BY d.sort`).all(id);
  const photoUrl = (c) => (c.photo_name ? `/api/contacts/${c.id}/photo?v=${c.photo_sha256.slice(0, 12)}` : null);
  const getContact = (id) => {
    const c = q('SELECT * FROM staff_contacts WHERE id = ?').get(Number(id));
    if (!c) throw new HttpError(404, 'Kontakt neexistuje.');
    return c;
  };

  // Validates the admin form; returns clean values or throws 400 with a Slovak message.
  function readContact(body) {
    const text = (key, max) => sec.cleanText(body[key], max);
    const c = {
      degree: text('degree', 30), first_name: text('first_name', 60), last_name: text('last_name', 60), position: text('position', 100),
      phone: text('phone', 25), mobile: text('mobile', 25), email: text('email', 254).toLowerCase(),
      sort: Number.isInteger(Number(body.sort)) ? Math.min(Math.max(Number(body.sort), 0), 999) : 0,
      visible: body.visible === false || body.visible === 0 ? 0 : 1,
    };
    if (!c.first_name || !c.last_name) throw new HttpError(400, 'Zadajte meno aj priezvisko.');
    if (!c.position) throw new HttpError(400, 'Zadajte pozíciu.');
    if (c.phone && !PHONE_RE.test(c.phone)) throw new HttpError(400, 'Telefón môže obsahovať iba číslice, medzery a znak +.');
    if (c.mobile && !PHONE_RE.test(c.mobile)) throw new HttpError(400, 'Mobil môže obsahovať iba číslice, medzery a znak +.');
    if (c.email && !sec.EMAIL_RE.test(c.email)) throw new HttpError(400, 'Zadajte platný e-mail.');
    const ids = [...new Set((Array.isArray(body.department_ids) ? body.department_ids : []).map(Number))];
    if (!ids.length) throw new HttpError(400, 'Vyberte aspoň jedno oddelenie, aby občan vedel, kam píše.');
    for (const id of ids) if (!q('SELECT 1 FROM departments WHERE id = ?').get(id)) throw new HttpError(400, 'Neplatné oddelenie.');
    return { c, ids };
  }

  function saveDepartments(contactId, ids) {
    q('DELETE FROM staff_contact_departments WHERE contact_id = ?').run(contactId);
    const ins = q('INSERT INTO staff_contact_departments (contact_id, department_id) VALUES (?,?)');
    for (const id of ids) ins.run(contactId, id);
  }

  const inTransaction = (fn) => {
    db.exec('BEGIN');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };

  // ---- public list (visible contacts in visible departments; e-mails encoded, decoded in the browser)
  route('GET', '/api/contacts', (ctx) => {
    const rows = q('SELECT * FROM staff_contacts WHERE visible = 1 ORDER BY sort, last_name, first_name').all();
    const contacts = rows.map((c) => ({
      id: c.id, degree: c.degree, first_name: c.first_name, last_name: c.last_name, position: c.position,
      phone: c.phone, mobile: c.mobile, email_enc: encodeEmail(c.email), photo: photoUrl(c), departments: departmentsOf(c.id, true),
    })).filter((c) => c.departments.length);
    const departments = q('SELECT id, slug, name, location, phone, email FROM departments WHERE visible = 1 ORDER BY sort').all()
      .map(({ email, ...d }) => ({ ...d, email_enc: encodeEmail(email) }));
    json(ctx.res, 200, { contacts, departments });
  });

  route('GET', '/api/contacts/:id/photo', (ctx) => {
    const c = q('SELECT * FROM staff_contacts WHERE id = ?').get(Number(ctx.params.id));
    const isAdmin = Boolean(ctx.session && !ctx.session.restricted && ctx.session.user.role === 'admin');
    if (!c || !c.photo_name || (!c.visible && !isAdmin)) throw new HttpError(404, 'Fotka neexistuje.');
    const buf = fs.readFileSync(photoPath(c.photo_name));
    if (sec.sha256(buf) !== c.photo_sha256) {
      audit(null, 'integrity.violation', `contact photo ${c.id}`);
      throw new HttpError(500, 'Kontrola integrity fotky zlyhala. Obnovte ju zo zálohy.');
    }
    ctx.res.writeHead(200, { 'Content-Type': c.photo_mime, 'Content-Length': buf.length, 'Cache-Control': c.visible ? 'public, max-age=86400' : 'private, no-store' });
    ctx.res.end(buf);
  });

  // ---- administration (admin only)
  const adminView = (c) => {
    const consentBy = c.photo_consent_by ? q('SELECT name FROM users WHERE id = ?').get(c.photo_consent_by)?.name : null;
    const { photo_name, photo_mime, photo_sha256, photo_consent_by, ...rest } = c;
    return { ...rest, photo: photoUrl(c), photo_consent_by_name: consentBy || null, departments: departmentsOf(c.id) };
  };

  route('GET', '/api/admin/contacts', (ctx) => {
    need(ctx, 'admin');
    const rows = q('SELECT * FROM staff_contacts ORDER BY sort, last_name, first_name').all();
    json(ctx.res, 200, { contacts: rows.map(adminView), departments: q('SELECT id, slug, name, visible FROM departments ORDER BY sort').all() });
  });

  route('POST', '/api/admin/contacts', async (ctx) => {
    const user = need(ctx, 'admin');
    const { c, ids } = readContact(await readJson(ctx.req));
    const id = inTransaction(() => {
      const newId = Number(q(`INSERT INTO staff_contacts (degree, first_name, last_name, position, phone, mobile, email, sort, visible)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(c.degree, c.first_name, c.last_name, c.position, c.phone, c.mobile, c.email, c.sort, c.visible).lastInsertRowid);
      saveDepartments(newId, ids);
      return newId;
    });
    audit(user.id, 'contact.create', `${id} ${c.first_name} ${c.last_name}`);
    json(ctx.res, 201, { contact: adminView(getContact(id)) });
  });

  route('PUT', '/api/admin/contacts/:id', async (ctx) => {
    const user = need(ctx, 'admin');
    const old = getContact(ctx.params.id);
    const { c, ids } = readContact(await readJson(ctx.req));
    inTransaction(() => {
      q(`UPDATE staff_contacts SET degree = ?, first_name = ?, last_name = ?, position = ?, phone = ?, mobile = ?, email = ?, sort = ?, visible = ?,
        updated_at = datetime('now') WHERE id = ?`).run(c.degree, c.first_name, c.last_name, c.position, c.phone, c.mobile, c.email, c.sort, c.visible, old.id);
      saveDepartments(old.id, ids);
    });
    audit(user.id, 'contact.update', `${old.id} ${c.first_name} ${c.last_name}${old.visible !== c.visible ? (c.visible ? ' (zobrazený)' : ' (skrytý)') : ''}`);
    json(ctx.res, 200, { contact: adminView(getContact(old.id)) });
  });

  route('DELETE', '/api/admin/contacts/:id', (ctx) => {
    const user = need(ctx, 'admin');
    const c = getContact(ctx.params.id);
    q('DELETE FROM staff_contacts WHERE id = ?').run(c.id);
    removePhotoFile(c.photo_name);
    audit(user.id, 'contact.delete', `${c.id} ${c.first_name} ${c.last_name}`);
    json(ctx.res, 200, { ok: true });
  });

  // Photo upload: raw image body; ?consent=1 confirms that the employee agreed to publishing the photo.
  route('PUT', '/api/admin/contacts/:id/photo', async (ctx) => {
    const user = need(ctx, 'admin');
    const c = getContact(ctx.params.id);
    if (ctx.url.searchParams.get('consent') !== '1') throw new HttpError(400, 'Fotku možno nahrať iba so súhlasom zamestnanca so zverejnením.');
    const raw = await readBody(ctx.req, PHOTO_MAX_BYTES);
    if (!raw.length) throw new HttpError(400, 'Súbor je prázdny.');
    const isPng = raw.subarray(0, 4).equals(imgclean.PNG_SIGNATURE.subarray(0, 4));
    let clean;
    try { clean = isPng ? imgclean.stripPng(raw) : imgclean.stripJpeg(raw, { keepAdobe: true }); } catch (e) {
      if (e instanceof imgclean.ImageFormatError) throw new HttpError(400, 'Fotka musí byť obrázok JPG alebo PNG.');
      throw e;
    }
    const ext = isPng ? 'png' : 'jpg';
    const name = `${c.id}-${crypto.randomUUID()}.${ext}`;
    fs.writeFileSync(photoPath(name), clean, { mode: 0o640, flag: 'wx' });
    q(`UPDATE staff_contacts SET photo_name = ?, photo_mime = ?, photo_sha256 = ?, photo_consent_at = datetime('now'), photo_consent_by = ?,
      updated_at = datetime('now') WHERE id = ?`).run(name, isPng ? 'image/png' : 'image/jpeg', sec.sha256(clean), user.id, c.id);
    removePhotoFile(c.photo_name);
    audit(user.id, 'contact.photo', `${c.id} ${c.first_name} ${c.last_name} – fotka so súhlasom zamestnanca`);
    json(ctx.res, 200, { contact: adminView(getContact(c.id)) });
  });

  // Photo removal, e.g. when the employee withdraws consent; the file is deleted from the server.
  route('DELETE', '/api/admin/contacts/:id/photo', (ctx) => {
    const user = need(ctx, 'admin');
    const c = getContact(ctx.params.id);
    if (!c.photo_name) throw new HttpError(404, 'Kontakt nemá fotku.');
    q(`UPDATE staff_contacts SET photo_name = NULL, photo_mime = NULL, photo_sha256 = NULL, photo_consent_at = NULL, photo_consent_by = NULL,
      updated_at = datetime('now') WHERE id = ?`).run(c.id);
    removePhotoFile(c.photo_name);
    audit(user.id, 'contact.photo_remove', `${c.id} ${c.first_name} ${c.last_name}`);
    json(ctx.res, 200, { contact: adminView(getContact(c.id)) });
  });
};

