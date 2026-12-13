'use strict';
/*
 * Zálohovanie podľa pravidla 3-2-1:
 *   3 kópie dát (produkcia + lokálna záloha + zrkadlo), 2 rôzne úložiská, 1 mimo budovy.
 * - Databáza sa zálohuje konzistentne cez `VACUUM INTO` (snapshot aj počas behu).
 * - Dokumenty sa kopírujú; nezmenené súbory sa hard-linkujú z predchádzajúcej zálohy (šetrí miesto).
 * - Každá záloha má manifest so SHA-256 všetkých súborov → dá sa kedykoľvek overiť.
 * - Zrkadlo (BACKUP_MIRROR_DIR, napr. NAS / sieťový disk) je voliteľne šifrované AES-256-GCM.
 * - Rotácia GFS: všetky zálohy 7 dní, 1 týždenne 5 týždňov, 1 mesačne 12 mesiacov.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const cfg = require('./config');

const ID_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
const hashFile = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function walk(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, base) : [path.relative(base, p)];
  });
}

function dbIntegrity(file) {
  const bdb = new DatabaseSync(file, { readOnly: true });
  try { return bdb.prepare('PRAGMA integrity_check').get().integrity_check; } finally { bdb.close(); }
}

function listBackups() {
  if (!fs.existsSync(cfg.backupsDir)) return [];
  return fs.readdirSync(cfg.backupsDir).filter((d) => ID_RE.test(d)).sort().reverse().map((id) => {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(cfg.backupsDir, id, 'manifest.json'), 'utf8'));
      return { id, createdAt: m.createdAt, reason: m.reason, files: m.files.length, bytes: m.files.reduce((s, f) => s + f.size, 0), mirrored: m.mirrored, encrypted: m.encrypted };
    } catch { return { id, broken: true }; }
  });
}

function latestBackupDir() {
  const b = listBackups().find((x) => !x.broken);
  return b ? path.join(cfg.backupsDir, b.id) : null;
}

function encryptBuffer(buf, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([Buffer.from('RKB1'), iv, c.getAuthTag(), enc]);
}
function decryptBuffer(buf, key) {
  if (buf.subarray(0, 4).toString() !== 'RKB1') throw new Error('Neznámy formát zašifrovaného súboru');
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(4, 16));
  d.setAuthTag(buf.subarray(16, 32));
  return Buffer.concat([d.update(buf.subarray(32)), d.final()]);
}
function backupKey() {
  if (!cfg.backupKeyHex) return null;
  const key = Buffer.from(cfg.backupKeyHex, 'hex');
  if (key.length !== 32) throw new Error('BACKUP_ENCRYPTION_KEY musí mať 64 hex znakov (32 bajtov)');
  return key;
}

function createBackup(db, reason = 'manual') {
  const id = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(cfg.backupsDir, id);
  const tmp = dir + '.partial';
  fs.mkdirSync(path.join(tmp, 'uploads'), { recursive: true, mode: 0o700 });
  const prev = latestBackupDir();
  const prevManifest = prev ? JSON.parse(fs.readFileSync(path.join(prev, 'manifest.json'), 'utf8')) : null;
  const prevHashes = new Map((prevManifest?.files || []).map((f) => [f.path, f.sha256]));

  try {
    // 1) Konzistentný snapshot databázy
    const dbOut = path.join(tmp, 'ruskov.db');
    db.exec(`VACUUM INTO '${dbOut.replace(/'/g, "''")}'`);
    const integrity = dbIntegrity(dbOut);
    if (integrity !== 'ok') throw new Error('Integrity check zálohy DB zlyhal: ' + integrity);

    // 2) Dokumenty (hard-link, ak sa nezmenili)
    let linked = 0;
    for (const rel of walk(cfg.uploadsDir)) {
      const src = path.join(cfg.uploadsDir, rel);
      const dst = path.join(tmp, 'uploads', rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      const h = hashFile(src);
      const prevFile = prev && path.join(prev, 'uploads', rel);
      if (prevHashes.get('uploads/' + rel.split(path.sep).join('/')) === h && fs.existsSync(prevFile)) {
        try { fs.linkSync(prevFile, dst); linked++; continue; } catch { /* iný FS → kópia */ }
      }
      fs.copyFileSync(src, dst);
    }

    // 3) Manifest s kontrolnými súčtami
    const files = walk(tmp).map((rel) => {
      const p = path.join(tmp, rel);
      return { path: rel.split(path.sep).join('/'), size: fs.statSync(p).size, sha256: hashFile(p) };
    });
    const manifest = { id, createdAt: new Date().toISOString(), reason, dbIntegrity: integrity, linked, files, mirrored: false, encrypted: false };
    // kotva registra Zastupiteľstva: neskoršie prepísanie histórie by nesedelo s touto zálohou
    try { const h = db.prepare('SELECT seq, hash, ts FROM council_ledger ORDER BY seq DESC LIMIT 1').get(); if (h) manifest.ledgerHead = h; } catch { /* staršia DB */ }

    // 4) Zrkadlo (druhé úložisko, ideálne mimo servera)
    if (cfg.backupMirrorDir) {
      const key = backupKey();
      const mdir = path.join(cfg.backupMirrorDir, id);
      for (const f of files) {
        const out = path.join(mdir, f.path + (key ? '.enc' : ''));
        fs.mkdirSync(path.dirname(out), { recursive: true });
        const buf = fs.readFileSync(path.join(tmp, f.path));
        fs.writeFileSync(out, key ? encryptBuffer(buf, key) : buf, { mode: 0o600 });
      }
      manifest.mirrored = true; manifest.encrypted = !!key;
      fs.writeFileSync(path.join(mdir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    }

    fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2));
    fs.renameSync(tmp, dir); // atomické „zverejnenie“ zálohy – polovičná záloha nikdy nevyzerá ako hotová
    const pruned = pruneBackups();
    return { ...manifest, pruned };
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

function verifyBackup(id) {
  if (!ID_RE.test(id)) throw new Error('Neplatné ID zálohy');
  const dir = path.join(cfg.backupsDir, id);
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const problems = [];
  for (const f of m.files) {
    const p = path.join(dir, f.path);
    if (!fs.existsSync(p)) { problems.push(`chýba ${f.path}`); continue; }
    if (hashFile(p) !== f.sha256) problems.push(`nesedí kontrolný súčet ${f.path}`);
  }
  const integrity = fs.existsSync(path.join(dir, 'ruskov.db')) ? dbIntegrity(path.join(dir, 'ruskov.db')) : 'missing';
  if (integrity !== 'ok') problems.push('databáza: ' + integrity);
  return { id, ok: problems.length === 0, checked: m.files.length, problems };
}

function pruneBackups(now = Date.now()) {
  const all = listBackups().filter((b) => !b.broken);
  const keep = new Set();
  const weeks = new Set(); const months = new Set();
  for (const b of all) { // od najnovšej
    const t = new Date(b.createdAt).getTime(); const age = (now - t) / 864e5;
    const d = new Date(t);
    const week = `${d.getUTCFullYear()}-${Math.floor((t / 864e5 + 3) / 7)}`;
    const month = `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
    if (age <= 7) keep.add(b.id);
    else if (age <= 35 && !weeks.has(week)) { weeks.add(week); keep.add(b.id); }
    else if (age <= 366 && !months.has(month)) { months.add(month); keep.add(b.id); }
  }
  if (all[0]) keep.add(all[0].id); // poslednú zálohu nikdy nemažeme
  const removed = all.filter((b) => !keep.has(b.id)).map((b) => b.id);
  for (const id of removed) fs.rmSync(path.join(cfg.backupsDir, id), { recursive: true, force: true });
  return removed;
}

function scheduleDaily(db, hhmm, log) {
  const [h, m] = hhmm.split(':').map(Number);
  const next = () => {
    const n = new Date(); const t = new Date(n); t.setHours(h, m, 0, 0);
    if (t <= n) t.setDate(t.getDate() + 1);
    return t - n;
  };
  const run = () => {
    try { const r = createBackup(db, 'scheduled'); log('backup.scheduled', `${r.id} (${r.files.length} súborov)`); }
    catch (e) { log('backup.failed', e.message); console.error('[záloha] ZLYHALA:', e); }
    setTimeout(run, next()).unref();
  };
  setTimeout(run, next()).unref();
}

module.exports = { createBackup, verifyBackup, listBackups, pruneBackups, scheduleDaily, decryptBuffer, backupKey, ID_RE };
