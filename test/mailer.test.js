'use strict';
// Unit tests for lib/mailer.js: message building, header injection protection,
// SMTP dialogue against a local fake server, and the queue in outbox mode.
const assert = require('node:assert');
const net = require('node:net');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
process.removeAllListeners('warning');
const { DatabaseSync } = require('node:sqlite');
const { buildMessage, smtpSend, encodeHeaderText, createMailer, SmtpError } = require('../lib/mailer');

const decodeWords = (s) => s.replace(/=\?UTF-8\?B\?([^?]+)\?=(\r\n )?/g, (_, b) => Buffer.from(b, 'base64').toString('utf8'));
const header = (data, name) => (data.split('\r\n\r\n')[0].match(new RegExp(`^${name}: (.*(?:\\r\\n .*)*)`, 'm')) || [])[1];
const body = (data) => Buffer.from(data.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8');

// Fake SMTP server; `rcptCode` lets a test simulate a rejected recipient.
function fakeSmtp({ rcptCode = 250 } = {}) {
  const log = { commands: [], data: '' };
  const server = net.createServer((sock) => {
    let buf = ''; let inData = false;
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') { inData = false; sock.write('250 queued\r\n'); } else log.data += line + '\r\n';
          continue;
        }
        log.commands.push(line);
        const cmd = line.split(' ')[0].toUpperCase();
        if (cmd === 'EHLO') sock.write('250-fake\r\n250-AUTH LOGIN PLAIN\r\n250 8BITMIME\r\n');
        else if (cmd === 'AUTH') sock.write('235 ok\r\n');
        else if (cmd === 'MAIL') sock.write('250 ok\r\n');
        else if (cmd === 'RCPT') sock.write(`${rcptCode} ${rcptCode === 250 ? 'ok' : 'no such user'}\r\n`);
        else if (cmd === 'DATA') { inData = true; sock.write('354 go\r\n'); }
        else if (cmd === 'QUIT') { sock.end('221 bye\r\n'); }
        else sock.write('502 unknown\r\n');
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, log, port: server.address().port })));
}

(async () => {
  // 1) message building: Slovak subject is encoded and decodes back, body is base64 UTF-8
  const text = 'Dobrý deň,\nkliknite na odkaz.\n.bodka na začiatku riadku';
  const m = buildMessage({ from: 'Obec Ruskov <no-reply@ruskov.sk>', to: 'obcan@test.sk', subject: 'Overenie e-mailovej adresy – Ruskov', text });
  assert.strictEqual(decodeWords(header(m.data, 'Subject')), 'Overenie e-mailovej adresy – Ruskov');
  assert.strictEqual(header(m.data, 'To'), 'obcan@test.sk');
  assert.strictEqual(body(m.data), text.replace(/\n/g, '\r\n'));
  assert.deepStrictEqual(m.envelope, { from: 'no-reply@ruskov.sk', to: 'obcan@test.sk' });
  assert.ok(m.data.split('\r\n').every((l) => l.length <= 78), 'riadky správy majú najviac 78 znakov');
  // long non-ASCII subject: every encoded word is valid UTF-8 (no character split)
  const long = 'Žiadosť o vyjadrenie obce k stavbe – ďalšie doplnenie údajov č. 2026/1234 ľščťžýáíé';
  assert.strictEqual(decodeWords(encodeHeaderText(long)), long);

  // 2) header injection is rejected
  assert.throws(() => buildMessage({ from: 'a@ruskov.sk', to: 'obcan@test.sk\r\nBcc: x@y.sk', subject: 's', text: '' }), SmtpError);
  assert.throws(() => buildMessage({ from: 'a@ruskov.sk', to: 'obcan@test.sk', subject: 'ahoj\r\nBcc: x@y.sk', text: '' }), SmtpError);
  assert.throws(() => buildMessage({ from: 'Zlé\nmeno <a@ruskov.sk>', to: 'obcan@test.sk', subject: 's', text: '' }), SmtpError);

  // 3) full SMTP dialogue with authentication
  const ok = await fakeSmtp();
  await smtpSend({ host: '127.0.0.1', port: ok.port, secure: 'none', user: 'obec', pass: 'tajne' }, m);
  const auth = ok.log.commands.find((c) => c.startsWith('AUTH PLAIN '));
  assert.strictEqual(Buffer.from(auth.slice(11), 'base64').toString(), '\0obec\0tajne');
  assert.ok(ok.log.commands.includes('MAIL FROM:<no-reply@ruskov.sk>'));
  assert.ok(ok.log.commands.includes('RCPT TO:<obcan@test.sk>'));
  assert.strictEqual(body(ok.log.data), text.replace(/\n/g, '\r\n'), 'server dostal nezmenený text');
  ok.server.close();

  // 4) rejected recipient = permanent error (no retry)
  const bad = await fakeSmtp({ rcptCode: 550 });
  await assert.rejects(smtpSend({ host: '127.0.0.1', port: bad.port, secure: 'none' }, m), (e) => e.permanent && e.code === 550);
  bad.server.close();

  // 5) unencrypted SMTP to a remote host is refused before connecting
  await assert.rejects(smtpSend({ host: 'smtp.example.com', port: 25, secure: 'none' }, m), (e) => e.permanent && /Nešifrované/.test(e.message));

  // 6) queue in outbox mode: message lands in data/outbox, row is marked sent
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruskov-mail-'));
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE mail_queue (id INTEGER PRIMARY KEY, to_addr TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0, next_try_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), sent_at TEXT, campaign_id INTEGER)`);
  const quiet = { log() {}, warn() {}, error() {} };
  const cfg = { smtp: { host: '' }, mailFrom: 'Obec Ruskov <no-reply@ruskov.sk>', mailReplyTo: '', mailRatePerMin: 2, outboxDir: dir, root: dir };
  const mailer = createMailer({ db, cfg, log: quiet });
  for (const to of ['a@test.sk', 'b@test.sk', 'c@test.sk']) mailer.enqueue(to, 'Test', 'Text');
  await mailer.processQueue();
  const counts = Object.fromEntries(db.prepare('SELECT status, COUNT(*) c FROM mail_queue GROUP BY status').all().map((r) => [r.status, r.c]));
  assert.deepStrictEqual(counts, { sent: 2, queued: 1 }, 'limit za minútu: 2 odoslané, 1 čaká');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.eml'));
  assert.strictEqual(files.length, 2);
  assert.strictEqual(header(fs.readFileSync(path.join(dir, files[0]), 'utf8'), 'To'), 'a@test.sk');
  assert.throws(() => mailer.enqueue('nie-je-adresa', 'Test', 'Text'), SmtpError);
  mailer.stop();
  fs.rmSync(dir, { recursive: true, force: true });

  console.log('✓ E-maily: OK (správa, ochrana hlavičiek, SMTP dialóg, odmietnutý príjemca, zákaz nešifrovaného spojenia, fronta a outbox)');
})().catch((e) => { console.error(e); process.exit(1); });
