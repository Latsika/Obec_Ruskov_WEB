'use strict';
/**
 * Forms to download for a bookable service (e.g. an application form to fill in at home).
 * - An employee of the service's department (or the admin) uploads and removes them; anyone can download them,
 *   without logging in (PO decision, 21. 12. 2026).
 * - PDF, DOCX, XLSX, ODT, ODS only; at most 10 MB per file and 10 forms per service. The content must match the
 *   extension (checkUpload); the SHA-256 fingerprint is checked again on every download.
 * - A removed form is only hidden (deleted_at); the file stays on disk and in backups.
 * - The office tablet shows the names and a QR code leading to /tlaciva?sluzba=<id> on the citizen's own phone.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const qr = require('./qr');

const FORM_EXT = ['pdf', 'docx', 'xlsx', 'odt', 'ods'];
const MAX_MB = 10;
const MAX_FILES = 10;

module.exports = function register({ route, need, json, HttpError, readBody, db, audit, sec, cfg, checkUpload, clientIp, siteOrigin }) {
  const q = (sql) => db.prepare(sql);
  const view = (f) => ({ id: f.id, title: f.title, filename: f.filename, size: f.size, ext: f.filename.split('.').pop().toLowerCase(), created_at: f.created_at });
  const filesOf = (serviceId) => q('SELECT * FROM service_files WHERE service_id = ? AND deleted_at IS NULL ORDER BY created_at, id').all(serviceId).map(view);
  const activeService = (id) => {
    const s = q('SELECT s.id, s.name, s.department_id, d.name department FROM services s JOIN departments d ON d.id = s.department_id WHERE s.id = ? AND s.active = 1').get(Number(id));
    if (!s) throw new HttpError(404, 'Služba neexistuje.');
    return s;
  };
  /** Staff of the service's department or the admin. */
  const manager = (ctx, serviceId) => {
    const u = need(ctx, 'admin', 'employee');
    const s = q('SELECT id, name, department_id FROM services WHERE id = ?').get(Number(serviceId));
    if (!s) throw new HttpError(404, 'Služba neexistuje.');
    if (u.role !== 'admin' && !q('SELECT 1 FROM user_departments WHERE user_id = ? AND department_id = ?').get(u.id, s.department_id)) throw new HttpError(403, 'Služba nepatrí na vaše oddelenie.');
    return { u, s };
  };

  // ---- public: list, page link as a QR code (office tablet), download
  route('GET', '/api/services/:id/files', (ctx) => {
    const s = activeService(ctx.params.id);
    json(ctx.res, 200, { service: { id: s.id, name: s.name, department: s.department }, files: filesOf(s.id) });
  });

  route('GET', '/api/services/:id/files/qr', (ctx) => {
    const s = activeService(ctx.params.id);
    const url = `${siteOrigin()}/tlaciva?sluzba=${s.id}`;
    json(ctx.res, 200, { url, svg: qr.toSvg(url, { scale: 6 }) });
  });

  route('GET', '/api/service-files/:id', (ctx) => {
    const f = q('SELECT f.* FROM service_files f JOIN services s ON s.id = f.service_id WHERE f.id = ? AND f.deleted_at IS NULL AND s.active = 1').get(String(ctx.params.id));
    if (!f) throw new HttpError(404, 'Tlačivo neexistuje.');
    const buf = fs.readFileSync(path.join(cfg.uploadsDir, path.basename(f.stored_name)));
    if (sec.sha256(buf) !== f.sha256) { // someone changed the file on disk: do not hand it out
      audit(null, 'integrity.violation', `service_file ${f.id} ${f.filename}`, sec.anonymizeIp(clientIp(ctx.req)));
      throw new HttpError(500, 'Kontrola integrity súboru zlyhala. Obnovte ho zo zálohy.');
    }
    ctx.res.writeHead(200, {
      'Content-Type': f.mime, 'Content-Length': buf.length,
      'Content-Disposition': `attachment; filename="${f.filename.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
      'X-Checksum-SHA256': f.sha256, 'Cache-Control': 'public, max-age=300',
    });
    ctx.res.end(buf);
  });

  // ---- staff of the department: upload and remove
  route('POST', '/api/staff/services/:id/files', async (ctx) => {
    const { u, s } = manager(ctx, ctx.params.id);
    const p = ctx.url.searchParams;
    const title = sec.cleanText(p.get('title'), 150);
    const filename = sec.cleanText(p.get('filename'), 150).replace(/[/\\]/g, '_');
    const ext = filename.split('.').pop().toLowerCase();
    if (!title) throw new HttpError(400, 'Zadajte názov tlačiva (napr. Žiadosť o vydanie duplikátu).');
    if (!FORM_EXT.includes(ext)) throw new HttpError(400, 'Tlačivo môže byť PDF, DOCX, XLSX, ODT alebo ODS.');
    if (q('SELECT COUNT(*) c FROM service_files WHERE service_id = ? AND deleted_at IS NULL').get(s.id).c >= MAX_FILES) throw new HttpError(400, `Pri službe môže byť najviac ${MAX_FILES} tlačív.`);
    const buf = await readBody(ctx.req, MAX_MB * 1024 * 1024);
    const { mime } = checkUpload(filename, buf);
    const sha = sec.sha256(buf);
    const dup = q('SELECT title FROM service_files WHERE service_id = ? AND sha256 = ? AND deleted_at IS NULL').get(s.id, sha);
    if (dup) throw new HttpError(409, `Rovnaký súbor už pri službe je („${dup.title}“).`);
    const id = crypto.randomUUID(); const stored = `svc-${id}.${ext}`;
    fs.writeFileSync(path.join(cfg.uploadsDir, stored), buf, { mode: 0o640, flag: 'wx' });
    q('INSERT INTO service_files (id, service_id, title, filename, stored_name, mime, size, sha256, uploaded_by) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, s.id, title, filename, stored, mime, buf.length, sha, u.id);
    audit(u.id, 'service_file.upload', `${s.name}: ${title} (${filename})`);
    json(ctx.res, 201, { file: view(q('SELECT * FROM service_files WHERE id = ?').get(id)) });
  });

  route('DELETE', '/api/staff/service-files/:id', (ctx) => {
    const f = q('SELECT * FROM service_files WHERE id = ? AND deleted_at IS NULL').get(String(ctx.params.id));
    if (!f) throw new HttpError(404, 'Tlačivo neexistuje.');
    const { u, s } = manager(ctx, f.service_id);
    q("UPDATE service_files SET deleted_at = datetime('now') WHERE id = ?").run(f.id);
    audit(u.id, 'service_file.remove', `${s.name}: ${f.title}`);
    json(ctx.res, 200, { ok: true });
  });

  return { filesOf };
};
