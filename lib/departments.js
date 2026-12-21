'use strict';
/**
 * Administration of office departments (admin only).
 * - A department groups contacts, employees and bookable services.
 * - on_home: shown as a tab in the "Úrad" section of the home page and when booking; visible: shown on the web at all.
 * - Only an unused department can be deleted; a used one can only be hidden (existing bookings and contacts stay intact).
 * - The slug is created once from the name and never changes, so links like /#matrika keep working.
 */
const ICONS = ['doc', 'book', 'home', 'coin', 'users', 'user', 'grid', 'wrench', 'trash', 'shield', 'calendar', 'phone', 'pin', 'news', 'board'];
const PHONE_RE = /^\+?[0-9 ()/-]{6,25}$/;

const slugify = (name) => name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'oddelenie';

module.exports = function register({ route, need, json, HttpError, readJson, db, audit, sec }) {
  const q = (sql) => db.prepare(sql);

  const usage = (id) => ({
    contacts: q('SELECT COUNT(*) c FROM staff_contact_departments WHERE department_id = ?').get(id).c,
    employees: q('SELECT COUNT(*) c FROM user_departments WHERE department_id = ?').get(id).c,
    services: q('SELECT COUNT(*) c FROM services WHERE department_id = ?').get(id).c,
    filings: q('SELECT COUNT(*) c FROM filings WHERE department_id = ?').get(id).c,
    delegates: q('SELECT COUNT(*) c FROM att_delegates WHERE department_id = ?').get(id).c,
  });
  const view = (d) => ({ ...d, agenda: JSON.parse(d.agenda || '[]'), usage: usage(d.id) });
  const getDepartment = (id) => {
    const d = q('SELECT * FROM departments WHERE id = ?').get(Number(id));
    if (!d) throw new HttpError(404, 'Oddelenie neexistuje.');
    return d;
  };

  // Validates the admin form; returns clean values or throws 400 with a Slovak message.
  function readDepartment(body) {
    const text = (key, max) => sec.cleanText(body[key], max);
    const d = {
      name: text('name', 100), description: text('description', 500), location: text('location', 150),
      phone: text('phone', 25), email: text('email', 254).toLowerCase(),
      icon: ICONS.includes(body.icon) ? body.icon : 'doc',
      sort: Number.isInteger(Number(body.sort)) ? Math.min(Math.max(Number(body.sort), 0), 999) : 0,
      on_home: body.on_home ? 1 : 0, visible: body.visible === false || body.visible === 0 ? 0 : 1,
      agenda: (Array.isArray(body.agenda) ? body.agenda : String(body.agenda ?? '').split('\n')).map((a) => sec.cleanText(a, 200)).filter(Boolean).slice(0, 20),
    };
    if (!d.name) throw new HttpError(400, 'Zadajte názov oddelenia.');
    if (d.phone && !PHONE_RE.test(d.phone)) throw new HttpError(400, 'Telefón môže obsahovať iba číslice, medzery a znak +.');
    if (d.email && !sec.EMAIL_RE.test(d.email)) throw new HttpError(400, 'Zadajte platný e-mail.');
    return d;
  }
  const nameTaken = (name, exceptId = 0) => q('SELECT 1 FROM departments WHERE lower(name) = lower(?) AND id <> ?').get(name, exceptId);

  route('GET', '/api/admin/departments', (ctx) => {
    need(ctx, 'admin');
    json(ctx.res, 200, { departments: q('SELECT * FROM departments ORDER BY sort, name').all().map(view), icons: ICONS });
  });

  route('POST', '/api/admin/departments', async (ctx) => {
    const user = need(ctx, 'admin');
    const d = readDepartment(await readJson(ctx.req));
    if (nameTaken(d.name)) throw new HttpError(400, 'Oddelenie s týmto názvom už existuje.');
    const base = slugify(d.name); let slug = base;
    for (let i = 2; q('SELECT 1 FROM departments WHERE slug = ?').get(slug); i++) slug = `${base}-${i}`;
    const id = Number(q(`INSERT INTO departments (slug, name, description, agenda, location, phone, email, icon, sort, on_home, visible)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(slug, d.name, d.description, JSON.stringify(d.agenda), d.location, d.phone, d.email, d.icon, d.sort, d.on_home, d.visible).lastInsertRowid);
    audit(user.id, 'department.create', `${id} ${d.name}`);
    json(ctx.res, 201, { department: view(getDepartment(id)) });
  });

  route('PUT', '/api/admin/departments/:id', async (ctx) => {
    const user = need(ctx, 'admin');
    const old = getDepartment(ctx.params.id);
    const d = readDepartment(await readJson(ctx.req));
    if (nameTaken(d.name, old.id)) throw new HttpError(400, 'Oddelenie s týmto názvom už existuje.');
    q(`UPDATE departments SET name = ?, description = ?, agenda = ?, location = ?, phone = ?, email = ?, icon = ?, sort = ?, on_home = ?, visible = ?
      WHERE id = ?`).run(d.name, d.description, JSON.stringify(d.agenda), d.location, d.phone, d.email, d.icon, d.sort, d.on_home, d.visible, old.id);
    const flags = [old.visible !== d.visible ? (d.visible ? 'zobrazené' : 'skryté') : '', old.on_home !== d.on_home ? (d.on_home ? 'v sekcii Úrad' : 'mimo sekcie Úrad') : ''].filter(Boolean);
    audit(user.id, 'department.update', `${old.id} ${d.name}${flags.length ? ` (${flags.join(', ')})` : ''}`);
    json(ctx.res, 200, { department: view(getDepartment(old.id)) });
  });

  route('DELETE', '/api/admin/departments/:id', (ctx) => {
    const user = need(ctx, 'admin');
    const d = getDepartment(ctx.params.id);
    const u = usage(d.id);
    const used = [u.contacts && `${u.contacts} kontakt(y)`, u.employees && `${u.employees} zamestnanec(ci)`, u.services && `${u.services} služba(y) na objednanie`, u.filings && `${u.filings} podanie(a) v podateľni`, u.delegates && `${u.delegates} poverenie(a) v dochádzke`].filter(Boolean);
    if (used.length) throw new HttpError(409, `Oddelenie sa nedá zmazať, používa ho: ${used.join(', ')}. Môžete ho skryť.`);
    q('DELETE FROM departments WHERE id = ?').run(d.id);
    audit(user.id, 'department.delete', `${d.id} ${d.name}`);
    json(ctx.res, 200, { ok: true });
  });
};

module.exports.slugify = slugify;
