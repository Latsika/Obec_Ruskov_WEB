'use strict';
/*
 * Dvojfaktorové overenie (2FA) a pozvánky.
 *  - Povinné pre: administrátor, starosta, poslanec a každý s prístupom do priestoru Zastupiteľstvo.
 *  - Metódy: (a) aplikácia s 6-miestnymi kódmi (TOTP), (b) passkey – odtlačok prsta / Face ID / Windows Hello.
 *  - Passkey s overením používateľa nahrádza heslo aj druhý faktor (je odolný voči phishingu).
 *  - 10 záložných jednorazových kódov pre prípad straty telefónu.
 *  - Poslanci dostanú od obce aktivačný odkaz (platný 72 h): nastavia si heslo a hneď aj 2FA.
 */
const crypto = require('node:crypto');
const totp = require('./totp');
const qr = require('./qr');
const wa = require('./webauthn');

module.exports = function register(d) {
  const { route, need, json, HttpError, readJson, db, audit, sec, cfg, createSession, clientIp, requiresMfa } = d;
  const q = (sql) => db.prepare(sql);
  const pending = new Map();    // prihlásenie čakajúce na 2. faktor: hash(token) → { userId, exp, tries }
  const challenges = new Map(); // WebAuthn výzvy: id → { challenge, userId, purpose, exp }
  const mfaLimiter = sec.createLimiter({ windowMs: 15 * 60e3, max: 20 });
  setInterval(() => { const n = Date.now(); for (const m of [pending, challenges]) for (const [k, v] of m) if (v.exp < n) m.delete(k); }, 60e3).unref();

  const origin = (req) => cfg.publicOrigin || `http://${req.headers.host}`;
  const rpId = (req) => new URL(origin(req)).hostname;
  // odkazy, ktoré odchádzajú z webu (pozvánky), sa skladajú iba z nastavenej adresy – nikdy z hlavičky Host
  const siteOrigin = () => cfg.publicOrigin || `http://localhost:${cfg.port}`;
  const passkeyCount = (uid) => q('SELECT COUNT(*) c FROM passkeys WHERE user_id = ?').get(uid).c;
  const hasMfa = (u) => !!u.totp_enabled || passkeyCount(u.id) > 0;
  const userRow = (id) => q('SELECT * FROM users WHERE id = ?').get(id);
  const markSessionOk = (ctx) => { if (ctx.session) q('UPDATE sessions SET mfa_ok = 1 WHERE id_hash = ?').run(ctx.session.idHash); };

  function newRecoveryCodes(uid) {
    q('DELETE FROM recovery_codes WHERE user_id = ?').run(uid);
    const codes = Array.from({ length: 10 }, () => { const s = totp.base32(crypto.randomBytes(5)).toLowerCase(); return `${s.slice(0, 4)}-${s.slice(4, 8)}`; });
    for (const c of codes) q('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?,?)').run(uid, sec.sha256(c));
    return codes;
  }
  const ensureRecovery = (uid) => (q('SELECT COUNT(*) c FROM recovery_codes WHERE user_id = ? AND used_at IS NULL').get(uid).c ? null : newRecoveryCodes(uid));
  function useRecovery(uid, code) {
    const c = String(code || '').trim().toLowerCase();
    if (!/^[a-z2-7]{4}-[a-z2-7]{4}$/.test(c)) return false;
    const r = q('UPDATE recovery_codes SET used_at = datetime(\'now\') WHERE user_id = ? AND code_hash = ? AND used_at IS NULL').run(uid, sec.sha256(c));
    return r.changes === 1;
  }
  function checkTotp(u, code) {
    if (!u.totp_enabled || !u.totp_secret) return false;
    const s = totp.verify(u.totp_secret, String(code || '').replace(/\s/g, ''), u.totp_last_step);
    if (s === null) return false;
    q('UPDATE users SET totp_last_step = ? WHERE id = ?').run(s, u.id);
    return true;
  }
  function newChallenge(purpose, userId) {
    const id = sec.randomToken(16); const challenge = wa.b64u(crypto.randomBytes(32));
    challenges.set(id, { challenge, userId, purpose, exp: Date.now() + 5 * 60e3 });
    return { id, challenge };
  }
  function takeChallenge(id, purpose) {
    const c = challenges.get(String(id || '')); challenges.delete(String(id || ''));
    if (!c || c.purpose !== purpose || c.exp < Date.now()) throw new HttpError(400, 'Overenie vypršalo. Skúste to znova.');
    return c;
  }
  const userHandle = (uid) => wa.b64u(sec.sha256(`ruskov-user-${uid}`).slice(0, 32)); // nevyzrádza interné ID
  function finishLogin(ctx, u, method) {
    q("UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = datetime('now') WHERE id = ?").run(u.id);
    createSession(ctx.res, u.id, true);
    audit(u.id, 'auth.login', `2FA: ${method}`, sec.anonymizeIp(clientIp(ctx.req)));
    json(ctx.res, 200, { ok: true, role: u.role });
  }
  function takePending(token) {
    const key = sec.sha256(String(token || '')); const p = pending.get(key);
    if (!p || p.exp < Date.now()) { pending.delete(key); throw new HttpError(401, 'Prihlásenie vypršalo. Zadajte znova e-mail a heslo.'); }
    if (++p.tries > 5) { pending.delete(key); throw new HttpError(429, 'Príliš veľa pokusov. Prihláste sa znova.'); }
    return { key, p };
  }

  // ---------- volané z /api/auth/login po overení hesla
  function afterPassword(ctx, u) {
    if (hasMfa(u)) {
      const token = sec.randomToken(24);
      pending.set(sec.sha256(token), { userId: u.id, exp: Date.now() + 5 * 60e3, tries: 0 });
      return json(ctx.res, 200, { mfa: true, token, methods: { totp: !!u.totp_enabled, passkey: passkeyCount(u.id) > 0 } });
    }
    q("UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = datetime('now') WHERE id = ?").run(u.id);
    createSession(ctx.res, u.id, false);
    audit(u.id, 'auth.login', requiresMfa(u) ? 'čaká na nastavenie 2FA' : '', sec.anonymizeIp(clientIp(ctx.req)));
    return json(ctx.res, 200, { ok: true, role: u.role, setup2fa: requiresMfa(u) });
  }

  // ---------- 2. krok prihlásenia
  route('POST', '/api/auth/mfa/totp', { csrf: false }, async (ctx) => {
    if (!mfaLimiter.hit(clientIp(ctx.req)).allowed) throw new HttpError(429, 'Príliš veľa pokusov.');
    const b = await readJson(ctx.req); const { key, p } = takePending(b.token);
    const u = userRow(p.userId);
    if (!u?.active) throw new HttpError(401, 'Účet nie je aktívny.');
    const code = String(b.code || '').trim();
    const ok = /-/.test(code) ? useRecovery(u.id, code) : checkTotp(u, code);
    if (!ok) { audit(u.id, 'auth.mfa_fail', '', sec.anonymizeIp(clientIp(ctx.req))); throw new HttpError(401, 'Kód nie je správny alebo už bol použitý.'); }
    pending.delete(key);
    finishLogin(ctx, u, /-/.test(code) ? 'záložný kód' : 'aplikácia');
  });
  route('POST', '/api/auth/mfa/passkey/options', { csrf: false }, async (ctx) => {
    const b = await readJson(ctx.req); const { p } = takePending(b.token); p.tries--;
    const c = newChallenge('login2', p.userId);
    json(ctx.res, 200, { challengeId: c.id, publicKey: { challenge: c.challenge, rpId: rpId(ctx.req), userVerification: 'required', timeout: 60000,
      allowCredentials: q('SELECT id FROM passkeys WHERE user_id = ?').all(p.userId).map((r) => ({ type: 'public-key', id: r.id })) } });
  });
  route('POST', '/api/auth/mfa/passkey/verify', { csrf: false }, async (ctx) => {
    const b = await readJson(ctx.req); const { key, p } = takePending(b.token);
    const c = takeChallenge(b.challengeId, 'login2');
    if (c.userId !== p.userId) throw new HttpError(400, 'Neplatná výzva.');
    const pk = q('SELECT * FROM passkeys WHERE id = ? AND user_id = ?').get(String(b.credential?.id || ''), p.userId);
    if (!pk) throw new HttpError(401, 'Tento kľúč nepatrí k účtu.');
    try { const r = wa.verifyAssertion(b.credential, pk, { challenge: c.challenge, origin: origin(ctx.req), rpId: rpId(ctx.req) });
      q("UPDATE passkeys SET sign_count = ?, last_used_at = datetime('now') WHERE id = ?").run(r.signCount, pk.id); }
    catch (e) { throw new HttpError(401, e.message); }
    pending.delete(key);
    finishLogin(ctx, userRow(p.userId), `passkey ${pk.name}`);
  });

  // ---------- prihlásenie iba odtlačkom (bez hesla)
  route('POST', '/api/auth/passkey/options', { csrf: false }, (ctx) => {
    if (!mfaLimiter.hit(clientIp(ctx.req)).allowed) throw new HttpError(429, 'Príliš veľa pokusov.');
    const c = newChallenge('login', null);
    json(ctx.res, 200, { challengeId: c.id, publicKey: { challenge: c.challenge, rpId: rpId(ctx.req), userVerification: 'required', timeout: 60000, allowCredentials: [] } });
  });
  route('POST', '/api/auth/passkey/verify', { csrf: false }, async (ctx) => {
    const b = await readJson(ctx.req); const c = takeChallenge(b.challengeId, 'login');
    const pk = q('SELECT * FROM passkeys WHERE id = ?').get(String(b.credential?.id || ''));
    if (!pk) throw new HttpError(401, 'Tento kľúč nie je u nás registrovaný. Prihláste sa heslom.');
    if (b.credential?.response?.userHandle && b.credential.response.userHandle !== userHandle(pk.user_id)) throw new HttpError(401, 'Kľúč nepatrí k účtu.');
    try { const r = wa.verifyAssertion(b.credential, pk, { challenge: c.challenge, origin: origin(ctx.req), rpId: rpId(ctx.req) });
      q("UPDATE passkeys SET sign_count = ?, last_used_at = datetime('now') WHERE id = ?").run(r.signCount, pk.id); }
    catch (e) { throw new HttpError(401, e.message); }
    const u = userRow(pk.user_id);
    if (!u?.active) throw new HttpError(401, 'Účet nie je aktívny.');
    finishLogin(ctx, u, `passkey ${pk.name}`);
  });

  // ---------- správa 2FA (dostupné aj v obmedzenej relácii, aby si ho používateľ mohol nastaviť)
  const S = { mfaSetup: true };
  route('GET', '/api/mfa/status', S, (ctx) => {
    const me = need(ctx); const u = userRow(me.id);
    json(ctx.res, 200, { required: requiresMfa(u), restricted: !!ctx.session.restricted, totp: !!u.totp_enabled,
      passkeys: q('SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at').all(u.id),
      recoveryLeft: q('SELECT COUNT(*) c FROM recovery_codes WHERE user_id = ? AND used_at IS NULL').get(u.id).c });
  });
  route('POST', '/api/mfa/totp/setup', S, (ctx) => {
    const me = need(ctx); const u = userRow(me.id);
    if (u.totp_enabled) throw new HttpError(400, 'Aplikácia je už nastavená.');
    const secret = totp.generateSecret(); const uri = totp.uri(secret, u.email);
    q('UPDATE users SET totp_secret = ? WHERE id = ?').run(secret, u.id);
    json(ctx.res, 200, { secret: secret.match(/.{1,4}/g).join(' '), uri, qrSvg: qr.toSvg(uri, { scale: 5 }) });
  });
  route('POST', '/api/mfa/totp/enable', S, async (ctx) => {
    const me = need(ctx); const b = await readJson(ctx.req); const u = userRow(me.id);
    if (!u.totp_secret) throw new HttpError(400, 'Najprv naskenujte QR kód.');
    const s = totp.verify(u.totp_secret, String(b.code || '').replace(/\s/g, ''), -1);
    if (s === null) throw new HttpError(400, 'Kód nesedí. Skontrolujte čas v telefóne a zadajte aktuálny kód.');
    q('UPDATE users SET totp_enabled = 1, totp_last_step = ? WHERE id = ?').run(s, u.id);
    markSessionOk(ctx); audit(u.id, 'mfa.totp_enable');
    json(ctx.res, 200, { ok: true, recoveryCodes: ensureRecovery(u.id) });
  });
  route('POST', '/api/mfa/totp/disable', async (ctx) => {
    const me = need(ctx); const b = await readJson(ctx.req); const u = userRow(me.id);
    if (!(await sec.verifyPassword(String(b.password || ''), u.pass_hash))) throw new HttpError(400, 'Heslo nie je správne.');
    if (requiresMfa(u) && passkeyCount(u.id) === 0) throw new HttpError(400, 'Pre vašu rolu je 2FA povinné. Najprv si pridajte odtlačok/passkey.');
    q('UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?').run(u.id); audit(u.id, 'mfa.totp_disable');
    json(ctx.res, 200, { ok: true });
  });
  route('POST', '/api/mfa/passkey/register/options', S, (ctx) => {
    const me = need(ctx); const u = userRow(me.id);
    const c = newChallenge('register', u.id);
    json(ctx.res, 200, { challengeId: c.id, publicKey: {
      challenge: c.challenge, rp: { name: 'Obec Ruskov', id: rpId(ctx.req) },
      user: { id: userHandle(u.id), name: u.email, displayName: u.name },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none', timeout: 120000,
      excludeCredentials: q('SELECT id FROM passkeys WHERE user_id = ?').all(u.id).map((r) => ({ type: 'public-key', id: r.id })) } });
  });
  route('POST', '/api/mfa/passkey/register/verify', S, async (ctx) => {
    const me = need(ctx); const b = await readJson(ctx.req); const c = takeChallenge(b.challengeId, 'register');
    if (c.userId !== me.id) throw new HttpError(400, 'Neplatná výzva.');
    let r; try { r = wa.verifyRegistration(b.credential, { challenge: c.challenge, origin: origin(ctx.req), rpId: rpId(ctx.req) }); }
    catch (e) { throw new HttpError(400, e.message); }
    if (q('SELECT 1 FROM passkeys WHERE id = ?').get(r.id)) throw new HttpError(409, 'Toto zariadenie je už pridané.');
    q('INSERT INTO passkeys (id, user_id, public_key, alg, sign_count, name) VALUES (?,?,?,?,?,?)').run(r.id, me.id, r.publicKey, r.alg, r.signCount, sec.cleanText(b.name, 60) || 'Zariadenie');
    markSessionOk(ctx); audit(me.id, 'mfa.passkey_add', sec.cleanText(b.name, 60));
    json(ctx.res, 201, { ok: true, recoveryCodes: ensureRecovery(me.id) });
  });
  route('DELETE', '/api/mfa/passkey/:id', (ctx) => {
    const me = need(ctx); const u = userRow(me.id);
    if (requiresMfa(u) && !u.totp_enabled && passkeyCount(u.id) <= 1) throw new HttpError(400, 'Toto je váš posledný spôsob 2FA. Najprv si nastavte iný.');
    q('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(ctx.params.id, u.id); audit(u.id, 'mfa.passkey_remove');
    json(ctx.res, 200, { ok: true });
  });
  route('POST', '/api/mfa/recovery', async (ctx) => {
    const me = need(ctx); const b = await readJson(ctx.req); const u = userRow(me.id);
    if (!(await sec.verifyPassword(String(b.password || ''), u.pass_hash))) throw new HttpError(400, 'Heslo nie je správne.');
    audit(u.id, 'mfa.recovery_regenerate');
    json(ctx.res, 200, { recoveryCodes: newRecoveryCodes(u.id) });
  });

  // ---------- pozvánky (aktivácia účtu poslanca/zamestnanca)
  route('POST', '/api/admin/invites', async (ctx) => {
    const admin = need(ctx, 'admin'); const b = await readJson(ctx.req);
    const email = sec.cleanText(b.email, 254).toLowerCase(); const name = sec.cleanText(b.name, 120);
    const role = ['deputy', 'mayor', 'employee', 'editor', 'admin'].includes(b.role) ? b.role : 'deputy';
    if (!sec.EMAIL_RE.test(email)) throw new HttpError(400, 'Neplatný e-mail.');
    let u = q('SELECT * FROM users WHERE email = ?').get(email);
    if (!u) {
      if (name.length < 2) throw new HttpError(400, 'Zadajte meno.');
      const dept = ['employee', 'admin'].includes(role) && b.department_id ? Number(b.department_id) : null;
      if (dept && !q('SELECT 1 FROM departments WHERE id = ?').get(dept)) throw new HttpError(400, 'Neplatné oddelenie.');
      const title = sec.cleanText(b.title, 80) || null;
      // pozícia patrí k oddeleniu; bez oddelenia (starosta, poslanec) ostáva pri používateľovi
      const r = q("INSERT INTO users (email, name, pass_hash, role, title, council_access) VALUES (?,?,'!',?,?,?)")
        .run(email, name, role, dept ? null : title, b.council_access ? 1 : 0);
      u = userRow(Number(r.lastInsertRowid));
      if (dept) q('INSERT INTO user_departments (user_id, department_id, title) VALUES (?,?,?)').run(u.id, dept, title);
    }
    const token = sec.randomToken(32);
    q('DELETE FROM invites WHERE user_id = ? AND used_at IS NULL').run(u.id);
    q("INSERT INTO invites (token_hash, user_id, expires_at, created_by) VALUES (?,?, datetime('now','+72 hours'), ?)").run(sec.sha256(token), u.id, admin.id);
    audit(admin.id, 'invite.create', `${email} (${role})`);
    // token je vo fragmente (#) – neodosiela sa na server v hlavičkách ani sa neukladá do logov či Referer
    json(ctx.res, 201, { link: `${siteOrigin()}/aktivacia#${token}`, expires: '72 hodín', user: { id: u.id, email: u.email, name: u.name } });
  });
  const inviteFor = (token) => {
    const i = q("SELECT i.*, u.email, u.name, u.role FROM invites i JOIN users u ON u.id = i.user_id WHERE i.token_hash = ? AND i.used_at IS NULL AND i.expires_at > datetime('now')").get(sec.sha256(String(token || '')));
    if (!i) throw new HttpError(400, 'Odkaz je neplatný alebo vypršal. Požiadajte obecný úrad o nový.');
    return i;
  };
  route('POST', '/api/invite/info', { csrf: false }, async (ctx) => {
    const i = inviteFor((await readJson(ctx.req)).token);
    json(ctx.res, 200, { email: i.email, name: i.name, role: i.role });
  });
  route('POST', '/api/invite/accept', { csrf: false }, async (ctx) => {
    if (!mfaLimiter.hit(clientIp(ctx.req)).allowed) throw new HttpError(429, 'Príliš veľa pokusov.');
    const b = await readJson(ctx.req); const i = inviteFor(b.token);
    const err = sec.passwordProblem(b.password, i.email); if (err) throw new HttpError(400, err);
    if (b.consent !== true) throw new HttpError(400, 'Potvrďte oboznámenie so spracúvaním údajov.');
    q('UPDATE invites SET used_at = datetime(\'now\') WHERE token_hash = ?').run(i.token_hash);
    // aktivačný odkaz prišiel na túto adresu, takže ju zároveň overuje
    q("UPDATE users SET pass_hash = ?, active = 1, consent_version = ?, consent_at = datetime('now'), email_verified_at = COALESCE(email_verified_at, datetime('now')) WHERE id = ?").run(await sec.hashPassword(b.password), cfg.consentVersion, i.user_id);
    q('DELETE FROM sessions WHERE user_id = ?').run(i.user_id);
    createSession(ctx.res, i.user_id, false);
    audit(i.user_id, 'invite.accept');
    json(ctx.res, 200, { ok: true, setup2fa: requiresMfa(userRow(i.user_id)) });
  });
  route('POST', '/api/admin/users/:id/reset-mfa', (ctx) => {
    const admin = need(ctx, 'admin'); const id = Number(ctx.params.id);
    if (id === admin.id) throw new HttpError(400, 'Vlastné 2FA si spravujte v Zabezpečení.');
    q('DELETE FROM passkeys WHERE user_id = ?').run(id); q('DELETE FROM recovery_codes WHERE user_id = ?').run(id);
    q('UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?').run(id); q('DELETE FROM sessions WHERE user_id = ?').run(id);
    audit(admin.id, 'mfa.reset', `user#${id}`);
    json(ctx.res, 200, { ok: true });
  });

  return { afterPassword, hasMfa };
};
