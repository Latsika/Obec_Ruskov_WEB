'use strict';
// Centrálna konfigurácia. Hodnoty sa čítajú z .env (ak existuje) alebo z prostredia.
const path = require('node:path');
const root = path.resolve(__dirname, '..');
try { process.loadEnvFile(path.join(root, '.env')); } catch { /* .env je voliteľný */ }

const env = process.env;
const prod = env.NODE_ENV === 'production';
const dataDir = path.resolve(root, env.DATA_DIR || 'data');

module.exports = {
  root,
  prod,
  port: Number(env.PORT) || 3000,
  host: env.HOST || '127.0.0.1',
  publicOrigin: env.PUBLIC_ORIGIN || '', // napr. https://www.ruskov.sk (v produkcii povinné)
  cookieSecure: env.COOKIE_SECURE === '1' || prod,
  sessionTtlMin: Number(env.SESSION_TTL_MIN) || 120,
  dataDir,
  dbPath: path.join(dataDir, 'ruskov.db'),
  uploadsDir: path.join(dataDir, 'uploads'),
  backupsDir: path.resolve(root, env.BACKUP_DIR || path.join('data', 'backups')),
  backupMirrorDir: env.BACKUP_MIRROR_DIR ? path.resolve(root, env.BACKUP_MIRROR_DIR) : '',
  backupKeyHex: env.BACKUP_ENCRYPTION_KEY || '',
  backupTime: env.BACKUP_TIME || '02:30',
  maxUploadMb: Number(env.MAX_UPLOAD_MB) || 25,
  auditRetentionDays: Number(env.AUDIT_RETENTION_DAYS) || 365,
  consentVersion: '2026-12',
  seedDemo: env.SEED_DEMO !== '0',
};
