'use strict';
/*
 * Poslať mail občanom bez prístupu k ich e-mailovým adresám.
 * - Posiela zamestnanec, redaktor, starosta alebo admin. Odosielateľ vidí iba mená a počet adresátov, nikdy e-maily.
 * - Každý adresát dostane samostatný e-mail cez frontu (lib/mailer.js); kópia sa uloží do jeho upozornení (+ push).
 * - Adresáti sú registrovaní občania s overeným e-mailom a zapnutým odberom „informácie z úradu“ (users.mail_info).
 * - Každý e-mail má odkaz na odhlásenie jedným klikom (podpísaný token, bez prihlásenia).
 * - Audit: kto, kedy, predmet, počet; adresáti sa ukladajú ako čísla kont.
 */
const crypto = require('node:crypto');

const SENDER_ROLES = ['employee', 'editor', 'mayor', 'admin'];
const LIST_LIMIT = 200; // koľko mien sa zobrazí vo výbere (počet je vždy celkový)

module.exports = function register({ route, need, json, HttpError, readJson, db, audit, sec, cfg, mailer, notify, getSettings }) {
  const q = (sql) => db.prepare(sql);

  // ------------------------------------------------------------ odhlásenie jedným klikom
  // Token = číslo konta + HMAC; tajomstvo je v DB (a teda aj v zálohách), vytvorí sa pri prvom štarte.
  q("INSERT OR IGNORE INTO settings (key, value) VALUES ('unsubscribe_secret', ?)").run(crypto.randomBytes(32).toString('hex'));
  const secret = () => q("SELECT value FROM settings WHERE key = 'unsubscribe_secret'").get().value;
  const sign = (userId) => crypto.createHmac('sha256', secret()).update(`mail_info:${userId}`).digest('base64url').slice(0, 32);
  const unsubscribeToken = (userId) => `${userId}.${sign(userId)}`;
  function userFromToken(token) {
    const m = /^(\d{1,10})\.([\w-]{32})$/.exec(String(token || ''));
    if (!m) return null;
    const expected = Buffer.from(sign(Number(m[1]))); const given = Buffer.from(m[2]);
    return expected.length === given.length && crypto.timingSafeEqual(expected, given) ? Number(m[1]) : null;
  }
  const siteOrigin = () => cfg.publicOrigin || `http://localhost:${cfg.port}`;

  // ------------------------------------------------------------ výber adresátov
  // Adresát je každé aktívne konto s overenou adresou a zapnutým odberom – občan, zamestnanec, poslanec, starosta aj admin
  // (obec komunikuje so všetkými bez ohľadu na funkciu; odosielateľ si môže poslať správu aj sám sebe).
  const ELIGIBLE = `u.active = 1 AND u.email_verified_at IS NOT NULL AND u.mail_info = 1 AND u.pass_hash <> '!'`;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  function filterSql(f = {}) {
    const where = [ELIGIBLE]; const args = [];
    const name = sec.cleanText(f.q, 100);
    if (name) { where.push('u.name LIKE ?'); args.push(`%${name}%`); }
    if (Number(f.service)) {
      where.push(`EXISTS (SELECT 1 FROM bookings b WHERE b.citizen_id = u.id AND b.service_id = ?
        ${DATE_RE.test(f.from || '') ? 'AND b.date >= ?' : ''} ${DATE_RE.test(f.to || '') ? 'AND b.date <= ?' : ''})`);
      args.push(Number(f.service));
      if (DATE_RE.test(f.from || '')) args.push(f.from);
      if (DATE_RE.test(f.to || '')) args.push(f.to);
    }
    return { where: where.join(' AND '), args };
  }
  // vráti iba čísla kont a mená – e-mail sa z databázy pre odosielateľa nikdy nečíta
  function recipients(f) {
    const { where, args } = filterSql(f);
    return q(`SELECT u.id, u.name FROM users u WHERE ${where} ORDER BY u.name`).all(...args);
  }
  function readFilter(src) {
    return { q: src.q ?? src.get?.('q'), service: src.service ?? src.get?.('service'), from: src.from ?? src.get?.('from'), to: src.to ?? src.get?.('to') };
  }

  // ------------------------------------------------------------ text e-mailu
  function readMessage(b) {
    const subject = sec.cleanText(b.subject, 150).replace(/[\r\n]+/g, ' ');
    const body = sec.cleanText(b.body, 10000).replace(/\r\n/g, '\n');
    if (subject.length < 3) throw new HttpError(400, 'Zadajte predmet správy.');
    if (body.length < 3) throw new HttpError(400, 'Zadajte text správy.');
    let doc = null;
    if (b.document_id) {
      doc = q('SELECT id, title FROM documents WHERE id = ? AND deleted_at IS NULL').get(String(b.document_id));
      if (!doc) throw new HttpError(400, 'Vybraný dokument neexistuje.');
    }
    return { subject, body, doc };
  }
  function composeText({ body, doc }, userId) {
    const town = getSettings().municipality;
    const parts = [body];
    if (doc) parts.push('', `Dokument: ${doc.title}`, `${siteOrigin()}/api/documents/${doc.id}/download`);
    parts.push('', '—', `${town}, obecný úrad`, 'Na tento e-mail môžete odpovedať, odpoveď príde na obecný úrad.');
    if (userId) parts.push(`Informácie z úradu e-mailom si vypnete tu: ${siteOrigin()}/odhlasit#${unsubscribeToken(userId)}`);
    return parts.join('\n');
  }

  // ------------------------------------------------------------ API pre odosielateľa
  route('GET', '/api/mail/meta', (ctx) => {
    const user = need(ctx, ...SENDER_ROLES);
    const campaigns = q(`SELECT id, subject, sender_name, recipients, sent, failed, created_at FROM mail_campaigns
      ${user.role === 'admin' ? '' : 'WHERE sender_id = ?'} ORDER BY id DESC LIMIT 50`).all(...(user.role === 'admin' ? [] : [user.id]));
    json(ctx.res, 200, {
      services: q('SELECT s.id, s.name, d.name department FROM services s JOIN departments d ON d.id = s.department_id ORDER BY d.sort, s.name').all(),
      documents: q('SELECT id, title, category FROM documents WHERE deleted_at IS NULL ORDER BY published_at DESC LIMIT 200').all(),
      campaigns: campaigns.map((c) => ({ ...c, waiting: Math.max(0, c.recipients - c.sent - c.failed) })),
    });
  });

  route('GET', '/api/mail/recipients', (ctx) => {
    need(ctx, ...SENDER_ROLES);
    const all = recipients(readFilter(ctx.url.searchParams));
    json(ctx.res, 200, { total: all.length, people: all.slice(0, LIST_LIMIT), limit: LIST_LIMIT });
  });

  route('POST', '/api/mail/test', async (ctx) => {
    const user = need(ctx, ...SENDER_ROLES); const msg = readMessage(await readJson(ctx.req));
    mailer.enqueue(user.email, `[SKÚŠKA] ${msg.subject}`, composeText(msg, null) + '\n(Skúšobná správa – občanom sa neposlala.)');
    audit(user.id, 'mail.test', msg.subject);
    json(ctx.res, 200, { ok: true });
  });

  // Body: { subject, body, document_id?, all: true, filter } alebo { …, user_ids: [...] }
  route('POST', '/api/mail/send', async (ctx) => {
    const user = need(ctx, ...SENDER_ROLES); const b = await readJson(ctx.req); const msg = readMessage(b);
    // adresátov vždy znova vyberie server: aj pri zoznamu z prehliadača prejdú iba oprávnení (s odberom, overení)
    let ids;
    if (b.all === true) ids = recipients(readFilter(b.filter || {})).map((r) => r.id);
    else {
      const wanted = new Set((Array.isArray(b.user_ids) ? b.user_ids : []).slice(0, 20000).map(Number));
      ids = recipients({}).map((r) => r.id).filter((id) => wanted.has(id));
    }
    if (!ids.length) throw new HttpError(400, 'Nie sú vybraní žiadni adresáti.');
    const sender = q('SELECT name FROM users WHERE id = ?').get(user.id).name;
    const emailOf = q('SELECT email FROM users WHERE id = ?');
    let campaignId;
    db.exec('BEGIN');
    try {
      campaignId = Number(q('INSERT INTO mail_campaigns (subject, body, document_id, sender_id, sender_name, recipients) VALUES (?,?,?,?,?,?)')
        .run(msg.subject, msg.body, msg.doc?.id || null, user.id, sender, ids.length).lastInsertRowid);
      const rec = q('INSERT INTO mail_campaign_recipients (campaign_id, user_id) VALUES (?,?)');
      for (const id of ids) {
        rec.run(campaignId, id);
        mailer.enqueue(emailOf.get(id).email, msg.subject, composeText(msg, id), { campaignId });
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(user.id, 'mail.send', `#${campaignId} „${msg.subject}“ → ${ids.length} adresátov`);
    // kópia do upozornení v konte (+ push) – postupne na pozadí, aby odpoveď nečakala na tisíce push správ
    (async () => {
      const preview = msg.body.length > 300 ? msg.body.slice(0, 297) + '…' : msg.body;
      for (const id of ids) await notify(id, null, msg.subject, preview, { url: '/ucet#upozornenia', topic: `mail-${campaignId}` }).catch(() => {});
    })();
    json(ctx.res, 201, { id: campaignId, recipients: ids.length });
  });

  // ------------------------------------------------------------ občan: odber a odhlásenie
  route('GET', '/api/account/mail-preferences', (ctx) => {
    const user = need(ctx);
    json(ctx.res, 200, { mail_info: !!q('SELECT mail_info FROM users WHERE id = ?').get(user.id).mail_info });
  });
  route('PUT', '/api/account/mail-preferences', async (ctx) => {
    const user = need(ctx); const on = (await readJson(ctx.req)).mail_info === true;
    q('UPDATE users SET mail_info = ? WHERE id = ?').run(on ? 1 : 0, user.id);
    audit(user.id, on ? 'mail.subscribe' : 'mail.unsubscribe');
    json(ctx.res, 200, { ok: true, mail_info: on });
  });
  route('POST', '/api/mail/unsubscribe', { csrf: false }, async (ctx) => {
    const id = userFromToken((await readJson(ctx.req)).token);
    if (!id) throw new HttpError(400, 'Odkaz na odhlásenie je neplatný. Odber si môžete vypnúť aj v Môj účet.');
    const r = q('UPDATE users SET mail_info = 0 WHERE id = ?').run(id);
    if (r.changes) audit(id, 'mail.unsubscribe', 'odkaz v e-maile');
    json(ctx.res, 200, { ok: true });
  });

  return { unsubscribeToken };
};
