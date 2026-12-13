'use strict';
/*
 * Obnova zo zálohy.  Server musí byť zastavený!
 *   node scripts/restore.js                 → zoznam záloh
 *   node scripts/restore.js <ID>            → obnova z lokálnej zálohy
 *   node scripts/restore.js <ID> --mirror   → obnova zo zrkadla (dešifruje, ak treba)
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
process.removeAllListeners('warning');
const cfg = require('../lib/config');
const backup = require('../lib/backup');

const [id, flag] = process.argv.slice(2);
if (!id) {
  console.log('Dostupné zálohy (najnovšia prvá):');
  for (const b of backup.listBackups()) console.log(`  ${b.id}  ${b.broken ? 'POŠKODENÁ' : `${b.files} súborov, ${b.reason}`}`);
  process.exit(0);
}
if (!backup.ID_RE.test(id)) { console.error('Neplatné ID zálohy.'); process.exit(1); }

const fromMirror = flag === '--mirror';
const src = path.join(fromMirror ? cfg.backupMirrorDir : cfg.backupsDir, id);
const manifest = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));
const key = manifest.encrypted ? backup.backupKey() : null;
if (manifest.encrypted && !key) { console.error('Záloha je šifrovaná – nastavte BACKUP_ENCRYPTION_KEY.'); process.exit(1); }

// 1) Načítať a overiť VŠETKY súbory ešte pred akoukoľvek zmenou
const files = manifest.files.map((f) => {
  let buf = fs.readFileSync(path.join(src, f.path + (key ? '.enc' : '')));
  if (key) buf = backup.decryptBuffer(buf, key);
  if (crypto.createHash('sha256').update(buf).digest('hex') !== f.sha256) { console.error(`Kontrolný súčet nesedí: ${f.path} – obnova zrušená.`); process.exit(2); }
  return { ...f, buf };
});
console.log(`✓ Overených ${files.length} súborov.`);

// 2) Odložiť súčasný stav
const keep = path.join(cfg.dataDir, `pred-obnovou-${new Date().toISOString().replace(/[:.]/g, '-')}`);
fs.mkdirSync(keep, { recursive: true });
for (const n of ['ruskov.db', 'ruskov.db-wal', 'ruskov.db-shm']) if (fs.existsSync(path.join(cfg.dataDir, n))) fs.renameSync(path.join(cfg.dataDir, n), path.join(keep, n));
if (fs.existsSync(cfg.uploadsDir)) fs.renameSync(cfg.uploadsDir, path.join(keep, 'uploads'));
console.log(`✓ Súčasný stav odložený do ${keep}`);

// 3) Obnoviť
fs.mkdirSync(cfg.uploadsDir, { recursive: true });
for (const f of files) {
  const out = f.path === 'ruskov.db' ? cfg.dbPath : path.join(cfg.dataDir, f.path);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, f.buf, { mode: 0o640 });
}
console.log(`✓ Obnovené zo zálohy ${id}. Spustite server: npm start`);
