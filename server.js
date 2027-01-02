'use strict';
/*
 * Obec Ruskov – web a občiansky portál.
 * Bez externých závislostí: Node.js 22.5+ (node:http, node:sqlite, node:crypto).
 * Spustenie: node server.js  →  http://localhost:3000
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cfg = require('./lib/config');
const { db, audit, getSettings, seedDemo, seedBookingDemo, seedWasteDemo, seedWasteFeesDemo, seedWasteChipsDemo, seedContactsDemo } = require('./lib/db');
const sec = require('./lib/security');
const backup = require('./lib/backup');
const { nowLocal, hhmm } = require('./lib/time');
const ledger = require('./lib/ledger').create(db); // nemenný register záznamov Zastupiteľstva
// fronta e-mailov (SMTP alebo data/outbox); odpovede idú na MAIL_REPLY_TO, inak na e-mail obce z Nastavení
const officeReplyTo = () => cfg.mailReplyTo || (sec.EMAIL_RE.test(getSettings().email) ? getSettings().email : '');
const mailer = require('./lib/mailer').createMailer({ db, cfg, replyTo: officeReplyTo });

const PUBLIC_DIR = path.join(__dirname, 'public');
const ROLES = ['admin', 'editor', 'employee', 'mayor', 'deputy', 'citizen'];
const MFA_ROLES = ['admin', 'mayor', 'deputy']; // povinné dvojfaktorové overenie
const requiresMfa = (u) => MFA_ROLES.includes(u.role) || !!u.council_access;
const hasCouncil = (u) => ['admin', 'mayor', 'deputy'].includes(u.role) || !!u.council_access;
const CATEGORIES = ['Úradná tabuľa', 'VZN', 'Rozpočet', 'Zmluvy', 'Faktúry', 'Objednávky', 'Zápisnice', 'Tlačivá'];
const loginLimiter = sec.createLimiter({ windowMs: 15 * 60e3, max: 8 });
const registerLimiter = sec.createLimiter({ windowMs: 60 * 60e3, max: 5 });
const apiLimiter = sec.createLimiter({ windowMs: 60e3, max: cfg.apiRatePerMin });
const verifyMailLimiter = sec.createLimiter({ windowMs: 60 * 60e3, max: 3 }); // e-maily s odkazom na jednu adresu za hodinu
const namesakeLimiter = sec.createLimiter({ windowMs: 60 * 60e3, max: 10 }); // overenia menovcov pri registrácii z jednej IP
const { readProfile, PROFILE_FIELDS } = require('./lib/profile');
const VERIFY_LINK_HOURS = 24;
const UNVERIFIED_DELETE_DAYS = 7;

// ---------------------------------------------------------------- pomocné
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const json = (res, status, data) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
};
const clientIp = (req) => req.socket.remoteAddress || '';
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
const COOKIE = cfg.cookieSecure ? '__Host-sid' : 'sid';
function setSessionCookie(res, token, maxAgeSec) {
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${cfg.cookieSecure ? '; Secure' : ''}`);
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Požiadavka je príliš veľká.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'Očakávam JSON.');
  try { return JSON.parse((await readBody(req, 100_000)).toString('utf8') || '{}'); }
  catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'Neplatný JSON.'); }
}

// ---------------------------------------------------------------- relácie
function loadSession(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token || token.length > 100) return null;
  const row = db.prepare(`SELECT s.id_hash, s.csrf, s.expires_at, s.mfa_ok, u.id, u.email, u.name, u.role, u.active, u.title, u.council_access, u.deputy_mayor,
      (SELECT GROUP_CONCAT(department_id) FROM user_departments WHERE user_id = u.id) departments
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`).get(sec.sha256(token));
  if (!row || !row.active || new Date(row.expires_at + 'Z') < new Date()) return null;
  // posuvná expirácia
  db.prepare("UPDATE sessions SET expires_at = datetime('now', ?) WHERE id_hash = ?").run(`+${cfg.sessionTtlMin} minutes`, row.id_hash);
  const restricted = requiresMfa(row) && !row.mfa_ok;
  const departments = row.departments ? row.departments.split(',').map(Number) : [];
  return { idHash: row.id_hash, csrf: row.csrf, restricted, user: { id: row.id, email: row.email, name: row.name, role: row.role, departments, title: row.title, council: hasCouncil(row), deputyMayor: row.role === 'deputy' && !!row.deputy_mayor } };
}
function createSession(res, userId, mfaOk = false) {
  const token = sec.randomToken(32);
  db.prepare("INSERT INTO sessions (id_hash, user_id, csrf, expires_at, mfa_ok) VALUES (?,?,?, datetime('now', ?), ?)")
    .run(sec.sha256(token), userId, sec.randomToken(24), `+${cfg.sessionTtlMin} minutes`, mfaOk ? 1 : 0);
  setSessionCookie(res, token, cfg.sessionTtlMin * 60);
}
setInterval(() => db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run(), 10 * 60e3).unref();
setInterval(() => db.prepare("DELETE FROM audit WHERE ts < datetime('now', ?)").run(`-${cfg.auditRetentionDays} days`), 24 * 3600e3).unref();

// ---------------------------------------------------------------- router
const routes = [];
const route = (method, pattern, opts, handler) => {
  if (typeof opts === 'function') { handler = opts; opts = {}; }
  const keys = []; const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, opts, handler });
};
const need = (ctx, ...roles) => {
  if (!ctx.session) throw new HttpError(401, 'Musíte sa prihlásiť.');
  if (ctx.session.restricted && !ctx.opts?.mfaSetup) throw new HttpError(403, 'Pre vašu rolu je povinné dvojfaktorové overenie. Nastavte si ho v časti Zabezpečenie.');
  if (roles.length && !roles.includes(ctx.session.user.role)) throw new HttpError(403, 'Na túto akciu nemáte oprávnenie.');
  return ctx.session.user;
};

// ---- verejné
route('GET', '/api/health', (ctx) => json(ctx.res, 200, { ok: true, time: new Date().toISOString() }));

route('GET', '/api/me', (ctx) => json(ctx.res, 200, { user: ctx.session?.user || null, csrf: ctx.session?.csrf || null, restricted: !!ctx.session?.restricted }));

route('GET', '/api/settings', (ctx) => {
  const s = getSettings();
  json(ctx.res, 200, { ...s, office_hours: JSON.parse(s.office_hours), traffic_entries: JSON.parse(s.traffic_entries), categories: CATEGORIES });
});

route('GET', '/api/documents', (ctx) => {
  const q = ctx.url.searchParams;
  const where = ['deleted_at IS NULL'];
  const args = [];
  if (!ctx.session) where.push("visibility = 'public'");
  if (q.get('category')) { where.push('category = ?'); args.push(q.get('category')); }
  if (q.get('year')) { where.push("strftime('%Y', published_at) = ?"); args.push(q.get('year')); }
  if (q.get('q')) { where.push('(title LIKE ? OR description LIKE ? OR counterparty LIKE ?)'); const l = `%${sec.cleanText(q.get('q'), 100)}%`; args.push(l, l, l); }
  const limit = Math.min(Number(q.get('limit')) || 100, 500);
  const rows = db.prepare(`SELECT id, title, category, description, filename, mime, size, sha256, visibility, amount_eur, counterparty, published_at
    FROM documents WHERE ${where.join(' AND ')} ORDER BY published_at DESC LIMIT ${limit}`).all(...args);
  json(ctx.res, 200, { documents: rows });
});

route('GET', '/api/documents/:id/download', (ctx) => {
  const d = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(ctx.params.id);
  if (!d || (d.visibility !== 'public' && !ctx.session)) throw new HttpError(404, 'Dokument neexistuje.');
  const file = path.join(cfg.uploadsDir, path.basename(d.stored_name));
  const buf = fs.readFileSync(file);
  // Integrita: ak niekto súbor na disku zmenil, nevydáme ho a zalogujeme incident.
  if (sec.sha256(buf) !== d.sha256) {
    audit(null, 'integrity.violation', `${d.id} ${d.filename}`, sec.anonymizeIp(clientIp(ctx.req)));
    throw new HttpError(500, 'Kontrola integrity súboru zlyhala. Obnovte ho zo zálohy.');
  }
  ctx.res.writeHead(200, {
    'Content-Type': d.mime, 'Content-Length': buf.length,
    'Content-Disposition': `attachment; filename="${d.filename.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(d.filename)}`,
    'X-Checksum-SHA256': d.sha256, 'Cache-Control': d.visibility === 'public' ? 'public, max-age=300' : 'private, no-store',
  });
  ctx.res.end(buf);
});

route('GET', '/api/stats', (ctx) => {
  const byCat = Object.fromEntries(db.prepare("SELECT category, COUNT(*) c FROM documents WHERE deleted_at IS NULL GROUP BY category").all().map((r) => [r.category, r.c]));
  const sums = Object.fromEntries(db.prepare(`SELECT category, ROUND(SUM(amount_eur),2) s FROM documents
     WHERE deleted_at IS NULL AND amount_eur IS NOT NULL AND published_at >= datetime('now','start of year') GROUP BY category`).all().map((r) => [r.category, r.s]));
  const last = db.prepare("SELECT title, published_at FROM documents WHERE deleted_at IS NULL AND visibility='public' ORDER BY published_at DESC LIMIT 1").get();
  json(ctx.res, 200, { byCategory: byCat, sumsThisYear: sums, total: Object.values(byCat).reduce((a, b) => a + b, 0), lastDocument: last,
    citizens: db.prepare("SELECT COUNT(*) c FROM users WHERE role='citizen' AND active=1").get().c });
});

route('GET', '/api/news', (ctx) => json(ctx.res, 200, { news: db.prepare('SELECT id, title, body, tag, published_at FROM news ORDER BY published_at DESC LIMIT 12').all() }));

route('GET', '/api/cameras', (ctx) => {
  const staff = ['admin', 'editor'].includes(ctx.session?.user.role);
  const rows = db.prepare(`SELECT id, name, location, is_public, counts_traffic, entry, active, ${staff ? 'stream_url' : "'' AS stream_url"} FROM cameras
    WHERE active = 1 ${staff ? '' : 'AND is_public = 1'} ORDER BY id`).all();
  json(ctx.res, 200, { cameras: rows });
});

// Ukážkový „snímok“ kamery (SVG). V produkcii sem príde proxy na HLS/JPEG z NVR alebo MediaMTX.
route('GET', '/api/cameras/:id/snapshot', (ctx) => {
  const c = db.prepare('SELECT * FROM cameras WHERE id = ? AND active = 1').get(Number(ctx.params.id));
  const staff = ['admin', 'editor'].includes(ctx.session?.user.role);
  if (!c || (!c.is_public && !staff)) throw new HttpError(404, 'Kamera neexistuje.');
  const t = new Date(); const hue = (c.id * 47) % 360; const night = t.getHours() < 7 || t.getHours() > 17;
  const carX = (t.getSeconds() * 11 + c.id * 90) % 760 - 60;
  const esc = (s) => s.replace(/[<>&"]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[ch]));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
  <defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${night ? '#0c1626' : `hsl(${200 + hue / 12},55%,72%)`}"/><stop offset="1" stop-color="${night ? '#1d2a3c' : '#e8eef2'}"/></linearGradient></defs>
  <rect width="640" height="360" fill="url(#s)"/>
  <path d="M0 210 L120 170 L230 195 L360 150 L470 185 L640 160 L640 360 L0 360Z" fill="${night ? '#13261c' : '#6f9a6a'}"/>
  <g fill="${night ? '#2a3a4c' : '#cfd6d9'}"><rect x="70" y="150" width="70" height="60"/><polygon points="62,150 105,118 148,150"/><rect x="430" y="140" width="90" height="70"/><polygon points="422,140 475,104 528,140"/><rect x="300" y="120" width="16" height="90"/><polygon points="292,120 308,84 324,120"/></g>
  <g fill="${night ? '#ffd76a' : '#7a8a94'}" opacity="${night ? 0.9 : 0.5}"><rect x="85" y="165" width="12" height="12"/><rect x="113" y="165" width="12" height="12"/><rect x="450" y="160" width="14" height="14"/><rect x="485" y="160" width="14" height="14"/></g>
  <rect y="245" width="640" height="60" fill="${night ? '#22262b' : '#5d646b'}"/>
  <g stroke="#f2f2f2" stroke-width="3" stroke-dasharray="26 22" opacity=".7"><line x1="0" y1="275" x2="640" y2="275"/></g>
  <g transform="translate(${carX} 252)"><rect width="74" height="22" rx="6" fill="hsl(${hue},55%,45%)"/><rect x="12" y="-12" width="44" height="16" rx="5" fill="hsl(${hue},45%,35%)"/><circle cx="16" cy="24" r="7" fill="#111"/><circle cx="58" cy="24" r="7" fill="#111"/>${night ? '<circle cx="72" cy="10" r="4" fill="#fff6b0"/>' : ''}</g>
  <rect width="640" height="360" fill="none" stroke="#000" stroke-opacity=".15" stroke-width="8"/>
  <text x="16" y="30" font-family="monospace" font-size="16" fill="#fff" stroke="#000" stroke-width="3" paint-order="stroke">${esc(c.name)} · ${t.toLocaleString('sk-SK', { timeZone: 'Europe/Bratislava' })}</text>
  <text x="16" y="344" font-family="monospace" font-size="12" fill="#fff" opacity=".8">UKÁŽKA – bez reálneho prenosu</text></svg>`;
  ctx.res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
  ctx.res.end(svg);
});

route('GET', '/api/traffic', (ctx) => {
  const days = Math.min(Math.max(Number(ctx.url.searchParams.get('days')) || 7, 1), 90);
  const daily = db.prepare(`SELECT entry, substr(hour,1,10) day, SUM(cars) cars, SUM(trucks) trucks FROM traffic
    WHERE hour >= strftime('%Y-%m-%d %H', 'now', ?) GROUP BY entry, day ORDER BY day`).all(`-${days} days`);
  const today = db.prepare(`SELECT CAST(substr(hour,12,2) AS INTEGER) h, SUM(cars + trucks) v FROM traffic
    WHERE substr(hour,1,10) = date('now') GROUP BY h ORDER BY h`).all();
  json(ctx.res, 200, { days, daily, today });
});

// Príjem dát zo zariadení na vstupoch (kamera s detekciou / edge zariadenie). Autentifikácia: Bearer token zariadenia.
route('POST', '/api/traffic/ingest', { csrf: false }, async (ctx) => {
  const token = (ctx.req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const dev = token && db.prepare('SELECT * FROM devices WHERE token_hash = ?').get(sec.sha256(token));
  if (!dev) throw new HttpError(401, 'Neplatný token zariadenia.');
  const b = await readJson(ctx.req);
  const ts = new Date(b.ts || Date.now());
  if (isNaN(ts)) throw new HttpError(400, 'Neplatný čas.');
  const cars = Math.max(0, Math.min(10000, Number(b.cars) | 0)); const trucks = Math.max(0, Math.min(10000, Number(b.trucks) | 0));
  const hour = ts.toISOString().slice(0, 13).replace('T', ' ');
  db.prepare(`INSERT INTO traffic (entry, hour, cars, trucks) VALUES (?,?,?,?)
    ON CONFLICT(entry, hour) DO UPDATE SET cars = cars + excluded.cars, trucks = trucks + excluded.trucks`).run(dev.entry, hour, cars, trucks);
  db.prepare("UPDATE devices SET last_seen_at = datetime('now') WHERE id = ?").run(dev.id);
  json(ctx.res, 202, { ok: true });
});

// ---- overenie e-mailovej adresy
// Odkaz vedie na PUBLIC_ORIGIN (nikdy nie na hlavičku Host, ktorú môže podvrhnúť útočník). Token je za znakom #,
// takže sa nedostane do logov servera; v DB je iba jeho SHA-256.
const siteOrigin = () => cfg.publicOrigin || `http://localhost:${cfg.port}`;
function sendVerificationEmail(user) {
  const token = sec.randomToken(32);
  db.prepare("INSERT INTO email_tokens (token_hash, user_id, expires_at) VALUES (?,?, datetime('now', ?))")
    .run(sec.sha256(token), user.id, `+${VERIFY_LINK_HOURS} hours`);
  const town = getSettings().municipality;
  mailer.enqueue(user.email, `Potvrďte svoju e-mailovú adresu – ${town}`, [
    `Dobrý deň, ${user.name},`, '',
    `ďakujeme za registráciu na webe ${town}. Svoju e-mailovú adresu potvrdíte kliknutím na tento odkaz:`, '',
    `${siteOrigin()}/overenie#${token}`, '',
    `Odkaz platí ${VERIFY_LINK_HOURS} hodín a dá sa použiť iba raz. Kým adresu nepotvrdíte, prihlásenie nie je možné.`,
    `Ak ste sa neregistrovali, tento e-mail ignorujte. Nepotvrdené konto sa po ${UNVERIFIED_DELETE_DAYS} dňoch automaticky zmaže.`, '',
    town,
  ].join('\n'));
}
function sendAlreadyRegisteredEmail(user) {
  const town = getSettings().municipality;
  mailer.enqueue(user.email, `Pokus o registráciu s vašou adresou – ${town}`, [
    'Dobrý deň,', '',
    `niekto sa práve pokúsil vytvoriť nové konto na webe ${town} s vašou e-mailovou adresou. Konto s touto adresou už máte, preto sme nové nevytvorili.`, '',
    `Ak ste to boli vy, prihláste sa tu: ${siteOrigin()}/prihlasenie`,
    'Zabudnuté heslo vám obnoví obecný úrad. Ak ste to neboli vy, nemusíte nič robiť.', '',
    town,
  ].join('\n'));
}
function deleteUnverifiedAccounts() {
  db.prepare("DELETE FROM email_tokens WHERE expires_at < datetime('now', '-1 day')").run();
  const r = db.prepare(`DELETE FROM users WHERE role = 'citizen' AND email_verified_at IS NULL AND pass_hash <> '!'
    AND created_at < datetime('now', ?)`).run(`-${UNVERIFIED_DELETE_DAYS} days`);
  if (r.changes) audit(null, 'user.unverified_deleted', `${r.changes} nepotvrdených kont`);
}

// ---- autentifikácia
// Odpoveď je rovnaká, či účet s adresou existuje alebo nie (neprezrádza, kto má konto).
route('POST', '/api/auth/register', { csrf: false }, async (ctx) => {
  const ip = clientIp(ctx.req);
  const b = await readJson(ctx.req);
  const email = sec.cleanText(b.email, 254).toLowerCase();
  if (!sec.EMAIL_RE.test(email)) throw new HttpError(400, 'Zadajte platný e-mail.');
  // staršie klienty posielajú jedno pole name – rozdelí sa pri prvej medzere
  if (b.first_name === undefined && b.last_name === undefined && typeof b.name === 'string') {
    const n = sec.cleanText(b.name, 120); const i = n.indexOf(' ');
    if (i < 1) throw new HttpError(400, 'Zadajte meno a priezvisko.');
    Object.assign(b, { first_name: n.slice(0, i), last_name: n.slice(i + 1) });
  }
  const profile = readProfile(b, HttpError);
  const pwErr = sec.passwordProblem(b.password, email); if (pwErr) throw new HttpError(400, pwErr);
  if (b.consent !== true) throw new HttpError(400, 'Pre vytvorenie účtu je potrebné potvrdiť oboznámenie so spracúvaním osobných údajov.');
  // Menovec na rovnakom čísle domu: upozorniť, ale neblokovať (môže ísť o osobu, ktorú už eviduje úrad).
  if (profile.house_no && b.namesake_confirmed !== true) {
    if (!namesakeLimiter.hit(ip).allowed) throw new HttpError(429, 'Príliš veľa pokusov. Skúste to neskôr.');
    const namesake = wasteOwners.findNamesake(profile);
    if (namesake) throw Object.assign(new HttpError(409, `Na adrese Ruskov ${profile.house_no} už evidujeme osobu s menom ${namesake}. Ak ste to vy, pokračujte. Ak nie, vyberte rozlíšenie st. alebo ml.`), { code: 'namesake' });
  }
  const pairHash = wasteOwners.pairCodeForRegistration(b.pair_code, ip);
  const name = profile.name;
  // limit platí pre skutočné vytvorenie konta (hash hesla, zápis, e-mail); chybné kódy a menovci majú vlastné limity
  if (!registerLimiter.hit(ip).allowed) throw new HttpError(429, 'Príliš veľa registrácií. Skúste to neskôr.');
  const hash = await sec.hashPassword(b.password); // vždy, aby čas odpovede neprezradil existujúci účet
  const existing = db.prepare('SELECT id, email, name, email_verified_at FROM users WHERE email = ?').get(email);
  if (existing) {
    if (verifyMailLimiter.hit(email).allowed) {
      if (existing.email_verified_at) sendAlreadyRegisteredEmail(existing); else sendVerificationEmail(existing);
    }
    audit(existing.id, 'user.register_existing', '', sec.anonymizeIp(ip));
  } else {
    const r = db.prepare(`INSERT INTO users (email, name, pass_hash, role, consent_version, consent_at, pending_pair_hash, ${PROFILE_FIELDS.join(', ')})
      VALUES (?,?,?,'citizen',?, datetime('now'), ?, ${PROFILE_FIELDS.map(() => '?').join(', ')})`)
      .run(email, name, hash, cfg.consentVersion, pairHash, ...PROFILE_FIELDS.map((k) => profile[k]));
    const id = Number(r.lastInsertRowid);
    verifyMailLimiter.hit(email);
    sendVerificationEmail({ id, email, name });
    audit(id, 'user.register', '', sec.anonymizeIp(ip));
  }
  json(ctx.res, 201, { ok: true, verify: true });
});

route('POST', '/api/auth/verify', { csrf: false }, async (ctx) => {
  const token = String((await readJson(ctx.req)).token || '').slice(0, 100);
  const t = db.prepare("SELECT token_hash, user_id FROM email_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now')").get(sec.sha256(token));
  if (!t) throw new HttpError(400, 'Odkaz je neplatný, už bol použitý alebo vypršal. Ak ste adresu už potvrdili, prihláste sa. Inak si na stránke prihlásenia dajte poslať nový odkaz.');
  db.exec('BEGIN');
  try {
    db.prepare("UPDATE email_tokens SET used_at = datetime('now') WHERE token_hash = ?").run(t.token_hash);
    db.prepare("DELETE FROM email_tokens WHERE user_id = ? AND used_at IS NULL").run(t.user_id);
    db.prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?").run(t.user_id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  audit(t.user_id, 'user.email_verified');
  wasteOwners.pairPending(t.user_id); // kód z registrácie (ak bol zadaný)
  json(ctx.res, 200, { ok: true });
});

route('POST', '/api/auth/verify/resend', { csrf: false }, async (ctx) => {
  const email = sec.cleanText((await readJson(ctx.req)).email, 254).toLowerCase();
  if (!sec.EMAIL_RE.test(email)) throw new HttpError(400, 'Zadajte platný e-mail.');
  // limit platí pre každú adresu rovnako, či konto existuje alebo nie
  if (!verifyMailLimiter.hit(email).allowed) throw new HttpError(429, 'Odkaz sme na túto adresu poslali už 3-krát za poslednú hodinu. Skúste to neskôr.');
  const u = db.prepare("SELECT id, email, name FROM users WHERE email = ? AND email_verified_at IS NULL AND pass_hash <> '!'").get(email);
  if (u) sendVerificationEmail(u);
  json(ctx.res, 200, { ok: true });
});

route('POST', '/api/auth/login', { csrf: false }, async (ctx) => {
  const ip = clientIp(ctx.req);
  const b = await readJson(ctx.req);
  const email = sec.cleanText(b.email, 254).toLowerCase(); const password = String(b.password || '').slice(0, 200);
  const lim = loginLimiter.hit(ip + '|' + email);
  if (!lim.allowed) throw new HttpError(429, `Príliš veľa pokusov. Skúste to o ${Math.ceil(lim.retryAfterSec / 60)} min.`);
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!u) { await sec.burnPasswordTime(password); throw new HttpError(401, 'Nesprávny e-mail alebo heslo.'); }
  if (u.locked_until && new Date(u.locked_until + 'Z') > new Date()) throw new HttpError(423, 'Účet je dočasne zablokovaný pre opakované neúspešné pokusy.');
  const ok = await sec.verifyPassword(password, u.pass_hash);
  if (!ok || !u.active) {
    const fails = u.failed_logins + 1;
    db.prepare("UPDATE users SET failed_logins = ?, locked_until = CASE WHEN ? >= 10 THEN datetime('now','+30 minutes') ELSE locked_until END WHERE id = ?").run(fails >= 10 ? 0 : fails, fails, u.id);
    audit(u.id, 'auth.fail', '', sec.anonymizeIp(ip));
    throw new HttpError(401, 'Nesprávny e-mail alebo heslo.');
  }
  loginLimiter.reset(ip + '|' + email);
  if (!u.email_verified_at) {
    const e = new HttpError(403, 'Najprv potvrďte svoju e-mailovú adresu kliknutím na odkaz, ktorý sme vám poslali. Nevidíte ho? Pozrite sa aj do priečinka Spam alebo si ho dajte poslať znova.');
    e.code = 'email_unverified';
    throw e;
  }
  mfa.afterPassword(ctx, u); // ak má 2FA, vráti výzvu na 2. faktor; inak vytvorí reláciu
});

route('POST', '/api/auth/logout', { mfaSetup: true }, (ctx) => {
  if (ctx.session) { db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(ctx.session.idHash); audit(ctx.session.user.id, 'auth.logout'); }
  setSessionCookie(ctx.res, '', 0);
  json(ctx.res, 200, { ok: true });
});

// ---- účet občana (GDPR práva)
route('POST', '/api/account/password', async (ctx) => {
  const user = need(ctx); const b = await readJson(ctx.req);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  if (!(await sec.verifyPassword(String(b.current || ''), u.pass_hash))) throw new HttpError(400, 'Súčasné heslo nie je správne.');
  const pwErr = sec.passwordProblem(b.next, u.email); if (pwErr) throw new HttpError(400, pwErr);
  db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(await sec.hashPassword(b.next), u.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND id_hash <> ?').run(u.id, ctx.session.idHash); // odhlásiť ostatné zariadenia
  audit(u.id, 'user.password_change');
  json(ctx.res, 200, { ok: true });
});

// podmienka „patrí majiteľovi spárovanému s kontom ?“ (stĺpec owner_id), parameter = id konta
const MY_OWNERS = 'owner_id IN (SELECT owner_id FROM waste_owner_accounts WHERE user_id = ?)';

// Moje údaje: typ konta, meno, adresa v obci, firemné údaje (iba občianske kontá)
route('GET', '/api/account/profile', (ctx) => {
  const user = need(ctx, 'citizen');
  const p = db.prepare(`SELECT ${PROFILE_FIELDS.join(', ')} FROM users WHERE id = ?`).get(user.id);
  json(ctx.res, 200, { profile: { ...p }, complete: !!(p.first_name && p.last_name) });
});
route('PUT', '/api/account/profile', async (ctx) => {
  const user = need(ctx, 'citizen'); const b = await readJson(ctx.req);
  const p = readProfile(b, HttpError);
  const current = db.prepare('SELECT first_name, last_name, name_suffix, house_no FROM users WHERE id = ?').get(user.id);
  const changedIdentity = ['first_name', 'last_name', 'name_suffix', 'house_no'].some((k) => (current[k] || null) !== p[k]);
  if (p.house_no && changedIdentity && b.namesake_confirmed !== true) {
    const namesake = wasteOwners.findNamesake(p, user.id);
    if (namesake) throw Object.assign(new HttpError(409, `Na adrese Ruskov ${p.house_no} už evidujeme osobu s menom ${namesake}. Ak ste to vy, pokračujte. Ak nie, vyberte rozlíšenie st. alebo ml.`), { code: 'namesake' });
  }
  db.prepare(`UPDATE users SET name = ?, ${PROFILE_FIELDS.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(p.name, ...PROFILE_FIELDS.map((k) => p[k]), user.id);
  audit(user.id, 'user.profile_update');
  json(ctx.res, 200, { ok: true });
});

route('GET', '/api/account/export', (ctx) => { // čl. 15 a 20 GDPR – prístup a prenosnosť
  const user = need(ctx);
  const data = {
    exportedAt: new Date().toISOString(),
    controller: getSettings().municipality,
    account: db.prepare(`SELECT id, email, name, role, consent_version, consent_at, email_verified_at, mail_info, created_at, last_login_at, ${PROFILE_FIELDS.join(', ')} FROM users WHERE id = ?`).get(user.id),
    activity: db.prepare('SELECT ts, action, detail, ip FROM audit WHERE user_id = ? ORDER BY ts DESC').all(user.id),
    notifications: db.prepare('SELECT title, body, created_at, read_at FROM notifications WHERE user_id = ? ORDER BY id DESC').all(user.id),
    pushDevices: db.prepare('SELECT created_at, last_ok_at FROM push_subscriptions WHERE user_id = ?').all(user.id),
    bookings: db.prepare(`SELECT b.code, b.date, b.start_min, b.status, b.note, s.name service FROM bookings b JOIN services s ON s.id = b.service_id WHERE b.citizen_id = ? ORDER BY b.date DESC`).all(user.id),
    // odpady: majitelia nádob, s ktorými je konto spárované, a ich nádoby, platby a váženia
    wasteOwners: db.prepare(`SELECT o.id, o.owner_type, o.first_name, o.last_name, o.name_suffix, o.company_name, o.ico, o.dic, o.ic_dph, o.seat,
      o.contact_person, o.premises, o.house_no, o.street, a.linked_at FROM waste_owners o
      JOIN waste_owner_accounts a ON a.owner_id = o.id WHERE a.user_id = ? ORDER BY o.id`).all(user.id),
    wasteBins: db.prepare(`SELECT owner_id, code, size_l, chip_no FROM waste_bins WHERE ${MY_OWNERS} ORDER BY code`).all(user.id),
    wasteChipHistory: db.prepare(`SELECT h.bin_code, h.chip_no, h.reason, h.note, h.replaced_by, h.created_at FROM waste_chip_history h
      JOIN waste_bins b ON b.code = h.bin_code WHERE b.${MY_OWNERS} ORDER BY h.id`).all(user.id),
    wastePayments: db.prepare(`SELECT owner_id, year, paid_cents, updated_at FROM waste_payments WHERE ${MY_OWNERS} ORDER BY owner_id, year`).all(user.id),
    wasteWeighings: db.prepare(`SELECT w.bin_code, w.collected_on, w.waste_type, w.weight_kg FROM waste_weighings w JOIN waste_bins b ON b.code = w.bin_code WHERE b.${MY_OWNERS} ORDER BY w.collected_on DESC`).all(user.id),
    attendance: attendanceKiosk.exportFor(user.id), // dochádzka zamestnanca: záznamy z kiosku a doplnené záznamy
    absences: attendanceAbsences.exportFor(user.id), // plán neprítomností, nárok na dovolenku, názvy dokladov (nie ich obsah)
    attendanceMonths: attendanceMonths.exportFor(user.id), // mesačné výkazy, rozhodnutia o nadčasoch, preplatenia, vysvetlený chýbajúci čas
  };
  audit(user.id, 'gdpr.export');
  ctx.res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="moje-udaje-ruskov.json"', 'Cache-Control': 'no-store' });
  ctx.res.end(JSON.stringify(data, null, 2));
});

route('POST', '/api/account/delete', async (ctx) => { // čl. 17 GDPR – výmaz
  const user = need(ctx); const b = await readJson(ctx.req);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  if (!(await sec.verifyPassword(String(b.password || ''), u.pass_hash))) throw new HttpError(400, 'Heslo nie je správne.');
  if (u.role === 'admin' && db.prepare("SELECT COUNT(*) c FROM users WHERE role='admin' AND active=1").get().c <= 1) throw new HttpError(400, 'Posledný administrátor nemôže zrušiť účet.');
  // Attendance records must be kept for the retention period (Labour Code); the account is deactivated by the admin instead.
  if (db.prepare('SELECT 1 FROM att_punches WHERE user_id = ? LIMIT 1').get(u.id)) throw new HttpError(400, 'Konto má záznamy dochádzky, ktoré obec musí uchovávať po zákonom stanovenú dobu. Zrušenie konta vybaví administrátor (konto deaktivuje).');
  db.prepare("UPDATE bookings SET status = 'cancelled', cancel_reason = 'Konto zrušené' WHERE citizen_id = ? AND status = 'booked'").run(u.id);
  db.prepare("UPDATE bookings SET note = '' WHERE citizen_id = ?").run(u.id);
  db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  db.prepare("UPDATE audit SET detail = '', ip = '' WHERE user_id = ?").run(u.id); // pseudonymizácia histórie
  audit(null, 'gdpr.erasure', `user#${u.id}`);
  setSessionCookie(ctx.res, '', 0);
  json(ctx.res, 200, { ok: true });
});

// ---- administrácia
route('GET', '/api/admin/overview', (ctx) => {
  need(ctx, 'admin', 'editor');
  const b = backup.listBackups();
  json(ctx.res, 200, {
    users: db.prepare('SELECT role, COUNT(*) c FROM users GROUP BY role').all(),
    documents: db.prepare('SELECT COUNT(*) c, COALESCE(SUM(size),0) bytes FROM documents WHERE deleted_at IS NULL').get(),
    lastBackup: b[0] || null, backupCount: b.length,
    failedLogins24h: db.prepare("SELECT COUNT(*) c FROM audit WHERE action='auth.fail' AND ts > datetime('now','-1 day')").get().c,
    integrityIncidents: db.prepare("SELECT COUNT(*) c FROM audit WHERE action='integrity.violation'").get().c,
    bookingsUpcoming: db.prepare("SELECT COUNT(*) c FROM bookings WHERE status='booked' AND date >= date('now')").get().c,
  });
});

const MAGIC = { pdf: [0x25, 0x50, 0x44, 0x46], png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff], zip: [0x50, 0x4b, 0x03, 0x04] };
const ALLOWED = {
  pdf: ['application/pdf', 'pdf'], png: ['image/png', 'png'], jpg: ['image/jpeg', 'jpg'], jpeg: ['image/jpeg', 'jpg'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'zip'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'zip'],
  odt: ['application/vnd.oasis.opendocument.text', 'zip'], ods: ['application/vnd.oasis.opendocument.spreadsheet', 'zip'],
};

// Overenie nahrávaného súboru: povolená prípona + obsah zodpovedá prípone (magic bytes)
function checkUpload(filename, buf) {
  const ext = String(filename).split('.').pop().toLowerCase();
  if (!ALLOWED[ext]) throw new HttpError(400, 'Povolené formáty: PDF, DOCX, XLSX, ODT, ODS, PNG, JPG.');
  if (!buf.length) throw new HttpError(400, 'Súbor je prázdny.');
  const [mime, magicKey] = ALLOWED[ext];
  if (!MAGIC[magicKey].every((b, i) => buf[i] === b)) throw new HttpError(400, 'Obsah súboru nezodpovedá jeho prípone.');
  return { ext, mime };
}

route('POST', '/api/admin/documents', async (ctx) => {
  const user = need(ctx, 'admin', 'editor');
  const q = ctx.url.searchParams;
  const title = sec.cleanText(q.get('title'), 200); const category = q.get('category');
  const filename = sec.cleanText(q.get('filename'), 150).replace(/[\/\\]/g, '_');
  const ext = filename.split('.').pop().toLowerCase();
  if (!title) throw new HttpError(400, 'Chýba názov dokumentu.');
  if (!CATEGORIES.includes(category)) throw new HttpError(400, 'Neplatná kategória.');
  if (!ALLOWED[ext]) throw new HttpError(400, 'Povolené formáty: PDF, DOCX, XLSX, ODT, ODS, PNG, JPG.');
  const buf = await readBody(ctx.req, cfg.maxUploadMb * 1024 * 1024);
  if (!buf.length) throw new HttpError(400, 'Súbor je prázdny.');
  const [mime, magicKey] = ALLOWED[ext];
  if (!MAGIC[magicKey].every((b, i) => buf[i] === b)) throw new HttpError(400, 'Obsah súboru nezodpovedá jeho prípone.');
  const id = crypto.randomUUID(); const stored = `${id}.${ext}`;
  const sha = sec.sha256(buf);
  const dup = db.prepare('SELECT title FROM documents WHERE sha256 = ? AND deleted_at IS NULL').get(sha);
  if (dup) throw new HttpError(409, `Rovnaký súbor už je zverejnený („${dup.title}“).`);
  fs.writeFileSync(path.join(cfg.uploadsDir, stored), buf, { mode: 0o640, flag: 'wx' });
  const amount = q.get('amount') ? Number(String(q.get('amount')).replace(',', '.')) : null;
  db.prepare(`INSERT INTO documents (id,title,category,description,filename,stored_name,mime,size,sha256,visibility,amount_eur,counterparty,published_at,uploaded_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?, COALESCE(?, datetime('now')), ?)`).run(id, title, category, sec.cleanText(q.get('description'), 1000), filename, stored, mime,
    buf.length, sha, q.get('visibility') === 'citizens' ? 'citizens' : 'public', Number.isFinite(amount) ? amount : null,
    sec.cleanText(q.get('counterparty'), 200) || null, /^\d{4}-\d{2}-\d{2}$/.test(q.get('published') || '') ? q.get('published') + ' 09:00:00' : null, user.id);
  audit(user.id, 'document.upload', `${id} ${title}`);
  json(ctx.res, 201, { id, sha256: sha });
});

route('DELETE', '/api/admin/documents/:id', (ctx) => {
  const user = need(ctx, 'admin', 'editor');
  // Mäkké mazanie: súbor ostáva na disku aj v zálohách (zákonné lehoty uchovávania).
  const r = db.prepare("UPDATE documents SET deleted_at = datetime('now') WHERE id = ? AND deleted_at IS NULL").run(ctx.params.id);
  if (!r.changes) throw new HttpError(404, 'Dokument neexistuje.');
  audit(user.id, 'document.unpublish', ctx.params.id);
  json(ctx.res, 200, { ok: true });
});

route('POST', '/api/admin/news', async (ctx) => {
  const user = need(ctx, 'admin', 'editor'); const b = await readJson(ctx.req);
  const title = sec.cleanText(b.title, 200); const body = sec.cleanText(b.body, 5000);
  if (!title || !body) throw new HttpError(400, 'Vyplňte nadpis aj text.');
  const r = db.prepare('INSERT INTO news (title, body, tag, author_id) VALUES (?,?,?,?)').run(title, body, sec.cleanText(b.tag, 30) || 'Oznam', user.id);
  audit(user.id, 'news.create', title);
  json(ctx.res, 201, { id: Number(r.lastInsertRowid) });
});
route('DELETE', '/api/admin/news/:id', (ctx) => {
  const user = need(ctx, 'admin', 'editor');
  db.prepare('DELETE FROM news WHERE id = ?').run(Number(ctx.params.id)); audit(user.id, 'news.delete', ctx.params.id);
  json(ctx.res, 200, { ok: true });
});

route('GET', '/api/admin/users', (ctx) => {
  need(ctx, 'admin');
  const users = db.prepare(`SELECT id, email, name, role, title, council_access, deputy_mayor, totp_enabled, (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = users.id) passkeys,
    pass_hash = '!' AS pending_invite, active, created_at, last_login_at, consent_version FROM users ORDER BY created_at DESC`).all();
  const assigned = db.prepare('SELECT user_id, department_id, title FROM user_departments').all();
  for (const u of users) u.departments = assigned.filter((a) => a.user_id === u.id).map(({ department_id, title }) => ({ department_id, title }));
  json(ctx.res, 200, { users, departments: db.prepare('SELECT id, name FROM departments ORDER BY sort').all() });
});
route('PATCH', '/api/admin/users/:id', async (ctx) => {
  const admin = need(ctx, 'admin'); const b = await readJson(ctx.req); const id = Number(ctx.params.id);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id); if (!u) throw new HttpError(404, 'Používateľ neexistuje.');
  if (id === admin.id) throw new HttpError(400, 'Vlastnú rolu ani stav nemôžete meniť.');
  const role = b.role ?? u.role; const active = b.active === undefined ? u.active : (b.active ? 1 : 0);
  if (!ROLES.includes(role)) throw new HttpError(400, 'Neplatná rola.');
  const title = b.title === undefined ? u.title : sec.cleanText(b.title, 80) || null; // pozícia mimo oddelení (starosta, poslanec)
  const council = b.council_access === undefined ? u.council_access : (b.council_access ? 1 : 0);
  // zástupca starostu = poslanec s príznakom; pri inej role príznak zaniká
  const deputyMayor = role !== 'deputy' ? 0 : b.deputy_mayor === undefined ? u.deputy_mayor : (b.deputy_mayor ? 1 : 0);
  db.prepare('UPDATE users SET role = ?, active = ?, title = ?, council_access = ?, deputy_mayor = ? WHERE id = ?').run(role, active, title, council, deputyMayor, id);
  if (council !== u.council_access || deputyMayor !== u.deputy_mayor) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  if (!active || role !== u.role) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id); // zmena práv = nové prihlásenie
  audit(admin.id, 'user.update', `#${id} role=${role} active=${active}${deputyMayor ? ' zástupca starostu' : ''}`);
  json(ctx.res, 200, { ok: true });
});

// Oddelenia zamestnanca a pozícia pri každom z nich. Body: { departments: [{ department_id, title }] } nahradí celé priradenie.
// Odobratie oddelenia nezruší rezervácie: zamestnanca iba odoberie zo služieb toho oddelenia a vráti budúce termíny na presun.
route('PUT', '/api/admin/users/:id/departments', async (ctx) => {
  const admin = need(ctx, 'admin'); const b = await readJson(ctx.req); const id = Number(ctx.params.id);
  const u = db.prepare('SELECT id, role FROM users WHERE id = ?').get(id); if (!u) throw new HttpError(404, 'Používateľ neexistuje.');
  if (!Array.isArray(b.departments)) throw new HttpError(400, 'Chýba zoznam oddelení.');
  const all = new Map(db.prepare('SELECT id, name FROM departments').all().map((d) => [d.id, d.name]));
  const next = new Map();
  for (const d of b.departments.slice(0, 50)) {
    const deptId = Number(d?.department_id);
    if (!all.has(deptId)) throw new HttpError(400, 'Neplatné oddelenie.');
    next.set(deptId, sec.cleanText(d.title, 80) || null);
  }
  if (next.size && !['employee', 'admin'].includes(u.role)) throw new HttpError(400, 'Oddelenia môže mať iba zamestnanec alebo administrátor.');
  const before = db.prepare('SELECT department_id FROM user_departments WHERE user_id = ?').all(id).map((r) => r.department_id);
  const removed = before.filter((d) => !next.has(d));
  const toReassign = [];
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM user_departments WHERE user_id = ?').run(id);
    for (const [deptId, title] of next) db.prepare('INSERT INTO user_departments (user_id, department_id, title) VALUES (?,?,?)').run(id, deptId, title);
    for (const deptId of removed) {
      db.prepare('DELETE FROM service_staff WHERE user_id = ? AND service_id IN (SELECT id FROM services WHERE department_id = ?)').run(id, deptId);
      toReassign.push(...db.prepare(`SELECT b.id, b.code, b.date, b.start_min, s.name service, ? department FROM bookings b JOIN services s ON s.id = b.service_id
        WHERE b.employee_id = ? AND s.department_id = ? AND b.status = 'booked' AND b.date >= ? ORDER BY b.date, b.start_min`).all(all.get(deptId), id, deptId, nowLocal().date));
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  const label = [...next].map(([d, t]) => `${all.get(d)}${t ? ` (${t})` : ''}`).join(', ') || 'žiadne';
  audit(admin.id, 'user.departments', `#${id}: ${label}${removed.length ? `; odobraté: ${removed.map((d) => all.get(d)).join(', ')}` : ''}`);
  json(ctx.res, 200, { ok: true, toReassign: toReassign.map((r) => ({ ...r, start: hhmm(r.start_min) })) });
});

route('GET', '/api/admin/audit', (ctx) => {
  need(ctx, 'admin');
  json(ctx.res, 200, { audit: db.prepare(`SELECT a.ts, a.action, a.detail, a.ip, u.email FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 300`).all() });
});

route('GET', '/api/admin/backups', (ctx) => {
  need(ctx, 'admin');
  json(ctx.res, 200, { backups: backup.listBackups(), schedule: cfg.backupTime, mirror: !!cfg.backupMirrorDir, encrypted: !!cfg.backupKeyHex });
});
route('POST', '/api/admin/backups', (ctx) => {
  const admin = need(ctx, 'admin');
  const r = backup.createBackup(db, `manual (${admin.email})`);
  audit(admin.id, 'backup.create', r.id);
  json(ctx.res, 201, { id: r.id, files: r.files.length, pruned: r.pruned });
});
route('POST', '/api/admin/backups/:id/verify', (ctx) => {
  const admin = need(ctx, 'admin');
  const r = backup.verifyBackup(ctx.params.id); audit(admin.id, 'backup.verify', `${r.id} ok=${r.ok}`);
  json(ctx.res, 200, r);
});

route('POST', '/api/admin/cameras', async (ctx) => {
  const admin = need(ctx, 'admin'); const b = await readJson(ctx.req);
  const name = sec.cleanText(b.name, 80); const location = sec.cleanText(b.location, 120); const url = sec.cleanText(b.stream_url, 300);
  if (!name || !location) throw new HttpError(400, 'Vyplňte názov a umiestnenie.');
  if (url && !/^(rtsp|https?):\/\//i.test(url)) throw new HttpError(400, 'Adresa streamu musí začínať rtsp://, http:// alebo https://');
  db.prepare('INSERT INTO cameras (name, location, stream_url, is_public, counts_traffic, entry) VALUES (?,?,?,?,?,?)')
    .run(name, location, url, b.is_public ? 1 : 0, b.counts_traffic ? 1 : 0, sec.cleanText(b.entry, 60) || null);
  audit(admin.id, 'camera.create', name);
  json(ctx.res, 201, { ok: true });
});
route('DELETE', '/api/admin/cameras/:id', (ctx) => {
  const admin = need(ctx, 'admin');
  db.prepare('UPDATE cameras SET active = 0 WHERE id = ?').run(Number(ctx.params.id)); audit(admin.id, 'camera.disable', ctx.params.id);
  json(ctx.res, 200, { ok: true });
});
route('POST', '/api/admin/devices', async (ctx) => {
  const admin = need(ctx, 'admin'); const b = await readJson(ctx.req);
  const entry = sec.cleanText(b.entry, 60); if (!entry) throw new HttpError(400, 'Vyberte vstup do obce.');
  const token = 'rkd_' + sec.randomToken(32);
  db.prepare('INSERT INTO devices (name, entry, token_hash) VALUES (?,?,?)').run(sec.cleanText(b.name, 80) || entry, entry, sec.sha256(token));
  audit(admin.id, 'device.create', entry);
  json(ctx.res, 201, { token, note: 'Token sa zobrazuje iba raz. Uložte ho do konfigurácie zariadenia.' });
});

route('PUT', '/api/admin/settings', async (ctx) => {
  const admin = need(ctx, 'admin'); const b = await readJson(ctx.req);
  const allowed = ['municipality', 'address', 'phone', 'email', 'ico'];
  for (const k of allowed) if (typeof b[k] === 'string') db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(sec.cleanText(b[k], 300), k);
  if (b.office_hours && typeof b.office_hours === 'object') {
    const oh = {}; for (const d of ['1', '2', '3', '4', '5']) oh[d] = sec.cleanText(b.office_hours[d], 60);
    db.prepare("UPDATE settings SET value = ? WHERE key = 'office_hours'").run(JSON.stringify(oh));
  }
  audit(admin.id, 'settings.update');
  json(ctx.res, 200, { ok: true });
});

// ---- 2FA, passkey, pozvánky
const mfa = require('./lib/mfa')({ route, need, json, HttpError, readJson, db, audit, sec, cfg, createSession, clientIp, requiresMfa });

// ---- objednávanie na úrad (oddelenia, služby, kalendár)
const queue = require('./lib/queue')({ route, need, json, HttpError, readJson, db, audit, sec, getSettings });
require('./lib/booking')({ route, need, json, HttpError, readJson, db, audit, sec, onChange: queue.recalc, onOfficeCancel: queue.officeCancel, tabletAuth: (ctx) => attendanceKiosk.kioskOf(ctx), filesOf: (id) => serviceFiles.filesOf(id), notify: queue.notify }); // tablet na úrade = zaregistrovaný kiosk
// tlačivá na stiahnutie pri službách (nahrá oddelenie, stiahne ktokoľvek)
const serviceFiles = require('./lib/service-files')({ route, need, json, HttpError, readBody, db, audit, sec, cfg, checkUpload, clientIp, siteOrigin });

// ---- priestor Zastupiteľstvo (poslanci, starosta, úrad)
require('./lib/council')({ route, need, json, HttpError, readJson, readBody, db, audit, sec, cfg, checkUpload, notify: queue.notify, ledger, backupsDir: cfg.backupsDir });

// ---- Poslať mail občanom (bez prístupu k ich e-mailovým adresám)
require('./lib/campaigns')({ route, need, json, HttpError, readJson, db, audit, sec, cfg, mailer, notify: queue.notify, getSettings });

// ---- vážený odpad: verejné súčty, môj odpad, nahrávanie CSV, príprava na API firmy
require('./lib/waste')({ route, need, json, HttpError, readJson, readBody, db, audit, cfg });
const { feeFor } = require('./lib/waste-fees')({ route, need, json, HttpError, readJson, db, audit });
const wasteOwners = require('./lib/waste-owners')({ route, need, json, HttpError, readJson, readBody, db, audit, feeFor, sec, clientIp, notify: queue.notify });

// ---- elektronická podateľňa (podania občanov, spoločný zoznam, pridelenie oddeleniu alebo zamestnancovi)
require('./lib/filings')({ route, need, json, HttpError, readJson, readBody, db, audit, sec, cfg, checkUpload, notify: queue.notify, mailer, getSettings, siteOrigin });
require('./lib/reports')({ route, need, json, HttpError, db, audit, feeFor }); // reporty pre vedenie obce a poslancov (iba súhrnné čísla)

// ---- dochádzka zamestnancov (etapa A: pracovné kalendáre a nastavenia); vlastný nemenný register, poslanci ho nevidia
// etapa B: kiosk na úrade (QR z mobilu + PIN), doplnené záznamy so schválením, doba uchovávania 5 – 10 rokov
const attendanceLedger = require('./lib/ledger').create(db, 'attendance_ledger');
const attendance = require('./lib/attendance')({ route, need, json, HttpError, readJson, db, audit, sec, ledger: attendanceLedger });
const attendanceDepartures = require('./lib/attendance-departures')({ route, need, json, HttpError, readJson, db, audit, sec });
const attendanceKiosk = require('./lib/attendance-kiosk')({ route, need, json, HttpError, readJson, db, audit, sec, cfg, ledger: attendanceLedger, notify: queue.notify, attendance, departures: attendanceDepartures, clientIp, getSettings });
// etapa C: plán neprítomností so schvaľovaním, PN od mzdovej agendy, OČR s potvrdením od lekára, nárok na dovolenku, šifrované doklady
const attendanceAbsences = require('./lib/attendance-absences')({ route, need, json, HttpError, readJson, readBody, db, audit, sec, cfg, ledger: attendanceLedger, notify: queue.notify, attendance, checkUpload, getSettings });
attendanceKiosk.useAbsences(attendanceAbsences.kiosk); // etapa B2: osobný odchod z kiosku → záznam v pláne neprítomností
// etapa D: mesačný výkaz, nadčasy so schválením, mínus hodiny, uzávierka so zamknutím, preplatenie, CSV a tlač pre mzdy
const attendanceMonths = require('./lib/attendance-months')({ route, need, json, HttpError, readJson, db, audit, sec, ledger: attendanceLedger, notify: queue.notify, attendance, getSettings });

// ---- kontakty na zamestnancov s fotkou a oddelenia úradu (spravuje admin)
require('./lib/departments')({ route, need, json, HttpError, readJson, db, audit, sec });
require('./lib/contacts')({ route, need, json, HttpError, readJson, readBody, db, audit, sec, cfg });

// ---- podnety občanov (aj bez prihlásenia) → priestor Zastupiteľstvo
require('./lib/podnety')({ route, need, json, HttpError, readJson, readBody, db, audit, sec, cfg, ledger, notify: queue.notify, clientIp });

// ---------------------------------------------------------------- statické súbory
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8' };
const PAGES = { '/': 'index.html', '/prihlasenie': 'prihlasenie.html', '/ucet': 'ucet.html', '/admin': 'admin.html', '/ochrana-udajov': 'ochrana-udajov.html', '/objednat': 'objednat.html', '/zabezpecenie': 'zabezpecenie.html', '/aktivacia': 'aktivacia.html', '/zastupitelstvo': 'zastupitelstvo.html', '/podnet': 'podnet.html', '/overenie': 'overenie.html', '/odhlasit': 'odhlasit.html', '/odpady': 'odpady.html', '/kontakty': 'kontakty.html', '/podanie': 'podanie.html', '/kiosk': 'kiosk.html', '/tablet': 'tablet.html', '/tlaciva': 'tlaciva.html', '/napiste': 'napiste.html' };
function serveStatic(req, res, pathname) {
  const rel = PAGES[pathname] || pathname.slice(1);
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(PUBLIC_DIR, '404.html')));
  }
  const ext = path.extname(file);
  // HTML, skripty a štýly: prehliadač sa vždy spýta, či sa súbor zmenil (304 = bez prenosu), aby po aktualizácii webu
  // nepoužíval starú verziu. Obrázky sa menia zriedka, tie si môže hodinu pamätať.
  const noCache = ['.html', '.js', '.css', '.webmanifest', '.csv'].includes(ext);
  const modified = fs.statSync(file).mtime; modified.setMilliseconds(0);
  const since = Date.parse(req.headers['if-modified-since'] || '');
  if (since && modified.getTime() <= since) { res.writeHead(304, { 'Cache-Control': noCache ? 'no-cache' : 'public, max-age=3600' }); return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': noCache ? 'no-cache' : 'public, max-age=3600', 'Last-Modified': modified.toUTCString() });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

// ---------------------------------------------------------------- server
// Celá požiadavka (aj s telom) musí doraziť do 2 minút; nahrávanie príloh (route s opts.longUpload) do 10 minút.
const REQUEST_TIMEOUT_MS = 120_000;
const UPLOAD_TIMEOUT_MS = 600_000;
const armBodyTimer = (req, ms) => setTimeout(() => { if (!req.complete) req.destroy(); }, ms).unref();
const server = http.createServer(async (req, res) => {
  let bodyTimer = armBodyTimer(req, REQUEST_TIMEOUT_MS);
  res.on('close', () => clearTimeout(bodyTimer));
  sec.securityHeaders(res, cfg);
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (!url.pathname.startsWith('/api/')) {
      if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError(405, 'Metóda nie je povolená.');
      // the attendance kiosk (also inside the office tablet page) reads QR codes with the camera; every other page keeps it off
      if (url.pathname === '/kiosk' || url.pathname === '/tablet') res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
      return serveStatic(req, res, url.pathname);
    }
    if (!apiLimiter.hit(clientIp(req)).allowed) throw new HttpError(429, 'Príliš veľa požiadaviek.');
    const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
    if (!r) throw new HttpError(404, 'Neznáma adresa API.');
    if (r.opts.longUpload) { clearTimeout(bodyTimer); bodyTimer = armBodyTimer(req, UPLOAD_TIMEOUT_MS); }
    const m = url.pathname.match(r.re);
    const ctx = { req, res, url, opts: r.opts, session: loadSession(req), params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) };

    if (!['GET', 'HEAD'].includes(req.method)) {
      // Ochrana proti CSRF: (1) kontrola Origin, (2) token viazaný na reláciu, (3) SameSite=Strict cookie.
      const origin = req.headers.origin;
      const expected = cfg.publicOrigin || `http://${req.headers.host}`;
      if (origin && origin !== expected) throw new HttpError(403, 'Neplatný pôvod požiadavky.');
      if (r.opts.csrf !== false && ctx.session && req.headers['x-csrf-token'] !== ctx.session.csrf) throw new HttpError(403, 'Neplatný bezpečnostný token. Obnovte stránku.');
    }
    await r.handler(ctx);
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(e);
    if (res.headersSent) return res.end();
    json(res, status, { error: status >= 500 && !e.status ? 'Interná chyba servera.' : e.message, ...(e.code && e.status ? { code: e.code } : {}) });
  }
});
server.requestTimeout = UPLOAD_TIMEOUT_MS; // tvrdý strop Node.js; bežné požiadavky stráži REQUEST_TIMEOUT_MS vyššie
server.headersTimeout = 20_000;

// ---------------------------------------------------------------- štart
async function bootstrap() {
  if (cfg.seedDemo) {
    seedDemo();
    const demo = await seedBookingDemo(sec.hashPassword);
    if (demo) console.log(`  Ukážkoví zamestnanci (heslo ${demo.password}):\n    ${demo.emails.join('\n    ')}\n`);
    const waste = await seedWasteDemo(sec.hashPassword);
    if (waste) console.log(`  Ukážkové váženia odpadu: ${waste.rows} záznamov. Ukážkový občan: ${waste.email} (heslo ${waste.password})\n`);
    if (seedWasteFeesDemo()) console.log('  Ukážkové ceny za odpad, veľkosti nádob a zaplatené preddavky sú doplnené.\n');
    const chips = seedWasteChipsDemo();
    if (chips) console.log(`  Ukážkové čísla čipov doplnené k ${chips} nádobám.\n`);
    if (seedContactsDemo()) console.log('  Ukážkové kontakty na zamestnancov sú doplnené (bez fotiek).\n');
  }
  if (!db.prepare("SELECT 1 FROM users WHERE role = 'admin'").get()) {
    const email = process.env.ADMIN_EMAIL || 'admin@ruskov.local';
    const pw = process.env.ADMIN_PASSWORD || sec.randomToken(12);
    db.prepare("INSERT INTO users (email, name, pass_hash, role, consent_version, consent_at, email_verified_at) VALUES (?,?,?,'admin',?, datetime('now'), datetime('now'))")
      .run(email, 'Administrátor', await sec.hashPassword(pw), cfg.consentVersion);
    console.log('\n  ┌─ Vytvorený prvý administrátor ───────────────────────');
    console.log(`  │ e-mail: ${email}`);
    console.log(`  │ heslo:  ${pw}${process.env.ADMIN_PASSWORD ? ' (z .env)' : '   ← zobrazí sa iba teraz, zmeňte ho po prihlásení'}`);
    console.log('  └──────────────────────────────────────────────────────\n');
  }
  const imported = ledger.importExisting();
  if (imported) console.log(`  Register Zastupiteľstva: zapísaných ${imported} existujúcich záznamov.`);
  backup.scheduleDaily(db, cfg.backupTime, (a, d) => audit(null, a, d));
  mailer.start();
  deleteUnverifiedAccounts(); setInterval(deleteUnverifiedAccounts, 3600e3).unref();
  // denná kontrola celistvosti registra; pri nezhode upozorní starostu a administrátorov
  const verifyLedger = () => {
    const r = ledger.verify(cfg.backupsDir);
    if (!r.ok) {
      console.error('[register] NEZHODA:', r.problems.join(' | '));
      audit(null, 'ledger.mismatch', r.problems.slice(0, 5).join(' | '));
      for (const m of db.prepare("SELECT id FROM users WHERE role IN ('admin','mayor') AND active = 1").all())
        queue.notify(m.id, null, 'Register Zastupiteľstva: zistená nezhoda', r.problems[0], { url: '/zastupitelstvo#zaznamy', topic: 'ledger' }).catch(() => {});
    }
  };
  verifyLedger(); setInterval(verifyLedger, 6 * 3600e3).unref();
  if (!backup.listBackups().length) { try { backup.createBackup(db, 'initial'); } catch (e) { console.error('Prvá záloha zlyhala:', e.message); } }
  server.listen(cfg.port, cfg.host, () => console.log(`  Obec Ruskov beží na http://localhost:${cfg.port}  (zálohy denne o ${cfg.backupTime})`));
}
const shutdown = () => { server.close(); db.close(); process.exit(0); };
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
bootstrap();
