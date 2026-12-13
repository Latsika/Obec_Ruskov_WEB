'use strict';
/*
 * Sending e-mails without external libraries: a minimal SMTP client and a queue in the database.
 * - SMTP_HOST is not set (e.g. localhost): messages are written as .eml files to data/outbox.
 * - SMTP_HOST is set: messages are sent over TLS (port 465) or STARTTLS (port 587); never in plain text,
 *   except to a server on this machine (127.0.0.1), which tests use.
 * Plain text only (no HTML) – simpler and safer.
 */
const net = require('node:net');
const tls = require('node:tls');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_ATTEMPTS = 5;
const RETRY_DELAYS_MIN = [1, 5, 15, 60]; // wait before attempts 2, 3, 4, 5
const PURGE_AFTER_DAYS = 7; // GDPR: addresses of sent and failed messages are kept only briefly
const ADDRESS_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]{1,190}\.[a-z]{2,24}$/i;
const LOCAL_HOSTS = ['127.0.0.1', '::1', 'localhost'];

class SmtpError extends Error {
  constructor(message, { code = 0, permanent = false } = {}) { super(message); this.code = code; this.permanent = permanent; }
}

// ---------------------------------------------------------------- message building
function assertAddress(addr, what) {
  if (typeof addr !== 'string' || !ADDRESS_RE.test(addr)) throw new SmtpError(`Neplatná e-mailová adresa (${what}).`, { permanent: true });
}
function assertNoLineBreak(value, what) {
  if (/[\r\n]/.test(value)) throw new SmtpError(`${what} nesmie obsahovať zalomenie riadka.`, { permanent: true });
}

// "Obec Ruskov <podatelna@ruskov.sk>" or "podatelna@ruskov.sk"
function parseMailbox(value) {
  const m = String(value || '').trim().match(/^(.*?)\s*<([^<>]+)>$/);
  const mailbox = m ? { name: m[1].replace(/^"|"$/g, '').trim(), address: m[2].trim() } : { name: '', address: String(value || '').trim() };
  assertNoLineBreak(mailbox.name, 'Meno odosielateľa');
  assertAddress(mailbox.address, 'odosielateľ');
  return mailbox;
}

// RFC 2047: non-ASCII header text as base64 encoded-words, never splitting a character between words
function encodeHeaderText(text) {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const words = []; let chunk = '';
  for (const ch of text) {
    if (Buffer.byteLength(chunk + ch) > 45) { words.push(chunk); chunk = ''; }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString('base64')}?=`).join('\r\n ');
}
const formatMailbox = ({ name, address }) => (name ? `${encodeHeaderText(name.replace(/["\\]/g, ''))} <${address}>` : address);
const rfc2822Date = (d) => d.toUTCString().replace('GMT', '+0000');

/** Builds a complete plain-text message (headers + base64 body) with CRLF line endings. */
function buildMessage({ from, to, replyTo, subject, text, date = new Date() }) {
  const sender = parseMailbox(from);
  assertAddress(to, 'príjemca');
  assertNoLineBreak(subject, 'Predmet');
  const reply = replyTo ? parseMailbox(replyTo) : null;
  const domain = sender.address.split('@')[1];
  const body = Buffer.from(String(text).replace(/\r?\n/g, '\r\n')).toString('base64').replace(/.{1,76}/g, '$&\r\n');
  const headers = [
    `From: ${formatMailbox(sender)}`,
    `To: ${to}`,
    reply && `Reply-To: ${formatMailbox(reply)}`,
    `Subject: ${encodeHeaderText(subject)}`,
    `Date: ${rfc2822Date(date)}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    'Auto-Submitted: auto-generated',
  ].filter(Boolean);
  return { envelope: { from: sender.address, to }, data: headers.join('\r\n') + '\r\n\r\n' + body };
}

// ---------------------------------------------------------------- SMTP client
class SmtpConnection {
  constructor(socket, timeoutMs) { this.timeoutMs = timeoutMs; this.replies = []; this.waiters = []; this.error = null; this.attach(socket); }

  attach(socket) {
    this.socket = socket; this.buffer = ''; this.lines = [];
    socket.on('data', (d) => { this.buffer += d.toString('utf8'); this.parse(); });
    socket.on('error', (e) => this.fail(new SmtpError(`SMTP: ${e.message}`)));
    socket.on('close', () => this.fail(new SmtpError('SMTP server ukončil spojenie.')));
    socket.setTimeout(this.timeoutMs, () => { this.fail(new SmtpError('SMTP server neodpovedal včas.')); socket.destroy(); });
  }

  detach() {
    for (const ev of ['data', 'error', 'close', 'timeout']) this.socket.removeAllListeners(ev);
    this.socket.setTimeout(0);
    return this.socket;
  }

  parse() {
    let i;
    while ((i = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, i).replace(/\r$/, ''); this.buffer = this.buffer.slice(i + 1);
      this.lines.push(line.slice(4));
      if (line[3] !== '-') { this.replies.push({ code: Number(line.slice(0, 3)) || 0, lines: this.lines }); this.lines = []; }
    }
    this.flush();
  }

  flush() {
    while (this.waiters.length && (this.replies.length || this.error)) {
      const w = this.waiters.shift();
      if (this.replies.length) w.resolve(this.replies.shift()); else w.reject(this.error);
    }
  }

  fail(err) { if (!this.error) this.error = err; this.flush(); }

  read() { return new Promise((resolve, reject) => { this.waiters.push({ resolve, reject }); this.flush(); }); }

  async expect(codes, step) {
    const r = await this.read();
    if (!codes.includes(r.code)) {
      throw new SmtpError(`SMTP ${step}: ${r.code} ${r.lines.join(' ').slice(0, 200)}`, { code: r.code, permanent: r.code >= 500 });
    }
    return r;
  }

  async command(line, codes, step = line.split(' ')[0]) { this.socket.write(line + '\r\n'); return this.expect(codes, step); }
}

function connect(opts) {
  return new Promise((resolve, reject) => {
    const socket = opts.secure === 'tls'
      ? tls.connect({ host: opts.host, port: opts.port, servername: opts.host, minVersion: 'TLSv1.2' })
      : net.connect({ host: opts.host, port: opts.port });
    const ready = opts.secure === 'tls' ? 'secureConnect' : 'connect';
    const onError = (e) => reject(new SmtpError(`SMTP pripojenie zlyhalo: ${e.message}`));
    socket.once('error', onError);
    socket.once(ready, () => { socket.removeListener('error', onError); resolve(socket); });
    socket.setTimeout(opts.timeoutMs, () => socket.destroy(new Error('vypršal čas pripojenia')));
  });
}

function upgradeToTls(conn, host) {
  return new Promise((resolve, reject) => {
    const plain = conn.detach();
    const secure = tls.connect({ socket: plain, servername: host, minVersion: 'TLSv1.2' });
    secure.once('error', (e) => reject(new SmtpError(`STARTTLS zlyhalo: ${e.message}`)));
    secure.once('secureConnect', () => { secure.removeAllListeners('error'); conn.attach(secure); resolve(); });
  });
}

/**
 * Sends one message. opts: { host, port, secure: 'tls'|'starttls'|'none', user, pass, heloName, timeoutMs }.
 * Throws SmtpError; err.permanent = true means retrying will not help (5xx reply, bad address).
 */
async function smtpSend(opts, { envelope, data }) {
  const o = { timeoutMs: 30_000, heloName: 'localhost', ...opts };
  if (!['tls', 'starttls', 'none'].includes(o.secure)) throw new SmtpError(`Neznámy režim SMTP_SECURE: ${o.secure}`, { permanent: true });
  if (o.secure === 'none' && !LOCAL_HOSTS.includes(o.host)) {
    throw new SmtpError('Nešifrované SMTP je povolené iba na tomto počítači. Použite SMTP_SECURE=tls alebo starttls.', { permanent: true });
  }
  const conn = new SmtpConnection(await connect(o), o.timeoutMs);
  try {
    await conn.expect([220], 'pozdrav');
    let ehlo = await conn.command(`EHLO ${o.heloName}`, [250]);
    if (o.secure === 'starttls') {
      if (!ehlo.lines.some((l) => /^STARTTLS\b/i.test(l))) throw new SmtpError('SMTP server nepodporuje STARTTLS.', { permanent: true });
      await conn.command('STARTTLS', [220]);
      await upgradeToTls(conn, o.host);
      ehlo = await conn.command(`EHLO ${o.heloName}`, [250]);
    }
    if (o.user) {
      const auth = (ehlo.lines.find((l) => /^AUTH\b/i.test(l)) || '').toUpperCase().split(/\s+/);
      if (auth.includes('PLAIN')) {
        await conn.command('AUTH PLAIN ' + Buffer.from(`\0${o.user}\0${o.pass}`).toString('base64'), [235], 'AUTH');
      } else if (auth.includes('LOGIN')) {
        await conn.command('AUTH LOGIN', [334], 'AUTH');
        await conn.command(Buffer.from(o.user).toString('base64'), [334], 'AUTH');
        await conn.command(Buffer.from(o.pass).toString('base64'), [235], 'AUTH');
      } else {
        throw new SmtpError('SMTP server neponúka prihlásenie PLAIN ani LOGIN.', { permanent: true });
      }
    }
    await conn.command(`MAIL FROM:<${envelope.from}>`, [250], 'MAIL FROM');
    await conn.command(`RCPT TO:<${envelope.to}>`, [250, 251], 'RCPT TO');
    await conn.command('DATA', [354]);
    const stuffed = data.replace(/(^|\r\n)\./g, '$1..'); // dot-stuffing (RFC 5321, 4.5.2)
    conn.socket.write(stuffed.endsWith('\r\n') ? stuffed : stuffed + '\r\n');
    await conn.command('.', [250], 'odoslanie');
    await conn.command('QUIT', [221]).catch(() => {});
  } finally {
    conn.socket.destroy();
  }
}

// ---------------------------------------------------------------- queue
/**
 * createMailer({ db, cfg, replyTo }) → { enqueue(to, subject, text, { campaignId }), processQueue(), start(), stop() }
 * cfg: smtp { host, port, secure, user, pass }, mailFrom, mailReplyTo, mailRatePerMin, outboxDir, heloName
 * replyTo: optional function returning the Reply-To address (default cfg.mailReplyTo)
 */
function createMailer({ db, cfg, log = console, replyTo = () => cfg.mailReplyTo }) {
  let running = false; let timer = null; let purgeTimer = null;
  const sentAt = []; // timestamps of the last minute (rate limit)

  function enqueue(to, subject, text, { campaignId = null } = {}) {
    const addr = String(to || '').trim().toLowerCase();
    assertAddress(addr, 'príjemca');
    assertNoLineBreak(String(subject), 'Predmet');
    const r = db.prepare('INSERT INTO mail_queue (to_addr, subject, body, campaign_id) VALUES (?,?,?,?)').run(addr, String(subject).slice(0, 200), String(text), campaignId);
    setImmediate(() => processQueue().catch((e) => log.error('[e-mail]', e.message)));
    return Number(r.lastInsertRowid);
  }

  function writeToOutbox(id, message) {
    fs.mkdirSync(cfg.outboxDir, { recursive: true, mode: 0o750 });
    const file = path.join(cfg.outboxDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${id}.eml`);
    fs.writeFileSync(file, message.data, { mode: 0o640 });
    log.log(`  E-mail pre ${message.envelope.to} uložený do ${path.relative(cfg.root || process.cwd(), file)}`);
  }

  async function deliver(row) {
    const message = buildMessage({ from: cfg.mailFrom, to: row.to_addr, replyTo: replyTo() || undefined, subject: row.subject, text: row.body });
    if (!cfg.smtp.host) return writeToOutbox(row.id, message);
    await smtpSend({ ...cfg.smtp, heloName: cfg.heloName }, message);
  }

  async function processQueue() {
    if (running) return;
    running = true;
    try {
      for (;;) {
        const now = Date.now();
        while (sentAt.length && now - sentAt[0] > 60_000) sentAt.shift();
        if (sentAt.length >= cfg.mailRatePerMin) break;
        const row = db.prepare("SELECT * FROM mail_queue WHERE status = 'queued' AND next_try_at <= datetime('now') ORDER BY id LIMIT 1").get();
        if (!row) break;
        db.prepare("UPDATE mail_queue SET status = 'sending', attempts = attempts + 1 WHERE id = ?").run(row.id);
        sentAt.push(now);
        try {
          await deliver(row);
          db.prepare("UPDATE mail_queue SET status = 'sent', sent_at = datetime('now'), last_error = NULL WHERE id = ?").run(row.id);
          if (row.campaign_id) db.prepare('UPDATE mail_campaigns SET sent = sent + 1 WHERE id = ?').run(row.campaign_id);
        } catch (e) {
          const attempts = row.attempts + 1;
          const final = e.permanent || attempts >= MAX_ATTEMPTS;
          const delay = RETRY_DELAYS_MIN[Math.min(attempts - 1, RETRY_DELAYS_MIN.length - 1)];
          db.prepare("UPDATE mail_queue SET status = ?, last_error = ?, next_try_at = datetime('now', ?) WHERE id = ?")
            .run(final ? 'failed' : 'queued', String(e.message).slice(0, 300), `+${delay} minutes`, row.id);
          if (final && row.campaign_id) db.prepare('UPDATE mail_campaigns SET failed = failed + 1 WHERE id = ?').run(row.campaign_id);
          log.error(`[e-mail] #${row.id} ${final ? 'neodoslaný' : `pokus ${attempts} zlyhal`}: ${e.message}`);
        }
      }
    } finally {
      running = false;
    }
  }

  function purge() {
    db.prepare(`DELETE FROM mail_queue WHERE status IN ('sent','failed') AND created_at < datetime('now', ?)`).run(`-${PURGE_AFTER_DAYS} days`);
  }

  function start() {
    db.prepare("UPDATE mail_queue SET status = 'queued' WHERE status = 'sending'").run(); // after a crash mid-send
    if (!cfg.smtp.host && cfg.prod) log.warn('  [e-mail] SMTP_HOST nie je nastavený – e-maily sa iba ukladajú do data/outbox.');
    const tick = () => processQueue().catch((e) => log.error('[e-mail]', e.message));
    timer = setInterval(tick, 10_000); timer.unref();
    purge(); purgeTimer = setInterval(purge, 24 * 3600e3); purgeTimer.unref();
    tick();
  }

  function stop() { clearInterval(timer); clearInterval(purgeTimer); }

  return { enqueue, processQueue, start, stop };
}

module.exports = { createMailer, buildMessage, smtpSend, encodeHeaderText, parseMailbox, SmtpError };
