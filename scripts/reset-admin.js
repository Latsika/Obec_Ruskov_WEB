'use strict';
/*
 * Obnova prístupu administrátora bez straty dát.
 *   node scripts/reset-admin.js                       → nové náhodné heslo pre admin@ruskov.local
 *   node scripts/reset-admin.js email@obec.sk         → pre iného administrátora
 *   node scripts/reset-admin.js email@obec.sk "Heslo" → nastaví zadané heslo
 * Zároveň zruší 2FA (pri ďalšom prihlásení si ho admin nastaví znova) a odhlási všetky zariadenia.
 * Spúšťa sa priamo na serveri – kto má prístup k serveru, má prístup ku všetkému.
 */
process.removeAllListeners('warning');
const { db, audit } = require('../lib/db');
const sec = require('../lib/security');

(async () => {
  const email = (process.argv[2] || 'admin@ruskov.local').toLowerCase();
  const u = db.prepare("SELECT * FROM users WHERE email = ? AND role = 'admin'").get(email);
  if (!u) {
    const admins = db.prepare("SELECT email FROM users WHERE role = 'admin'").all().map((r) => r.email);
    console.error(`Administrátor ${email} neexistuje. Administrátori v databáze: ${admins.join(', ') || 'žiadni'}`);
    process.exit(1);
  }
  const pw = process.argv[3] || sec.randomToken(12);
  const err = sec.passwordProblem(pw, email);
  if (err) { console.error(err); process.exit(1); }
  db.prepare('UPDATE users SET pass_hash = ?, active = 1, failed_logins = 0, locked_until = NULL, totp_enabled = 0, totp_secret = NULL WHERE id = ?')
    .run(await sec.hashPassword(pw), u.id);
  db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(u.id);
  db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(u.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  audit(null, 'admin.reset_cli', email);
  console.log(`\n  E-mail: ${email}\n  Heslo:  ${pw}\n\n  2FA bolo zrušené – po prihlásení si ho nastavíte znova (odtlačok alebo aplikácia).\n`);
})();
