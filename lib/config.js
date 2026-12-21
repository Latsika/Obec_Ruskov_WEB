'use strict';
// Centrálna konfigurácia. Hodnoty sa čítajú z .env (ak existuje) alebo z prostredia.
const path = require('node:path');
const root = path.resolve(__dirname, '..');
try { process.loadEnvFile(path.join(root, '.env')); } catch { /* .env je voliteľný */ }

const env = process.env;
const prod = env.NODE_ENV === 'production';
const dataDir = path.resolve(root, env.DATA_DIR || 'data');
const smtpPort = Number(env.SMTP_PORT) || 587;
// Adresa webu pre odkazy v e-mailoch a pozvánkach. Nikdy ju neberieme z hlavičky Host (tú môže podvrhnúť útočník).
function readPublicOrigin(value) {
  if (!value) {
    if (prod) throw new Error('PUBLIC_ORIGIN musí byť v produkcii nastavená (napr. https://www.ruskov.sk).');
    return '';
  }
  let u; try { u = new URL(value); } catch { throw new Error(`PUBLIC_ORIGIN nie je platná adresa: ${value}`); }
  if (!['https:', 'http:'].includes(u.protocol) || u.origin !== value.replace(/\/$/, '')) throw new Error(`PUBLIC_ORIGIN má obsahovať iba protokol a doménu, napr. https://www.ruskov.sk (teraz: ${value})`);
  if (prod && u.protocol !== 'https:') throw new Error('PUBLIC_ORIGIN musí v produkcii začínať https://.');
  return u.origin;
}
const publicOrigin = readPublicOrigin(env.PUBLIC_ORIGIN);
const publicHost = publicOrigin ? new URL(publicOrigin).hostname : 'localhost';

module.exports = {
  root,
  prod,
  port: Number(env.PORT) || 3000,
  host: env.HOST || '127.0.0.1',
  publicOrigin, // napr. https://www.ruskov.sk (v produkcii povinné, overené vyššie)
  cookieSecure: env.COOKIE_SECURE === '1' || prod,
  sessionTtlMin: Number(env.SESSION_TTL_MIN) || 120,
  dataDir,
  dbPath: path.join(dataDir, 'ruskov.db'),
  uploadsDir: path.join(dataDir, 'uploads'),
  backupsDir: path.resolve(root, env.BACKUP_DIR || path.join('data', 'backups')),
  backupMirrorDir: env.BACKUP_MIRROR_DIR ? path.resolve(root, env.BACKUP_MIRROR_DIR) : '',
  backupKeyHex: env.BACKUP_ENCRYPTION_KEY || '',
  backupTime: env.BACKUP_TIME || '02:30',
  // Kľúč na šifrovanie dokladov k neprítomnosti (64 hex). Bez neho sa raz vytvorí súbor v secretsDir (nie je v zálohe).
  filesKeyHex: env.FILES_ENCRYPTION_KEY || '',
  secretsDir: path.join(dataDir, 'secrets'),
  maxUploadMb: Number(env.MAX_UPLOAD_MB) || 25,
  auditRetentionDays: Number(env.AUDIT_RETENTION_DAYS) || 365,
  consentVersion: '2026-12',
  seedDemo: env.SEED_DEMO !== '0',
  wasteIngestToken: env.WASTE_INGEST_TOKEN || '', // príjem vážení od firmy cez API; prázdne = vypnuté
  // E-maily: bez SMTP_HOST sa ukladajú do data/outbox (localhost), so SMTP_HOST sa posielajú šifrovane
  smtp: {
    host: env.SMTP_HOST || '',
    port: smtpPort,
    secure: env.SMTP_SECURE || (smtpPort === 465 ? 'tls' : 'starttls'),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
  },
  mailFrom: env.MAIL_FROM || 'Obec Ruskov <no-reply@ruskov.local>',
  mailReplyTo: env.MAIL_REPLY_TO || '',
  mailRatePerMin: Number(env.MAIL_RATE_PER_MIN) || 30,
  apiRatePerMin: Number(env.API_RATE_PER_MIN) || 300, // limit požiadaviek na API z jednej IP adresy za minútu (testy ho zvyšujú)
  outboxDir: path.join(dataDir, 'outbox'),
  heloName: publicHost,
};
