'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
process.removeAllListeners('warning'); // node:sqlite je v Node 22 „experimental“ – potlačíme hlásenie
const { DatabaseSync } = require('node:sqlite');
const cfg = require('./config');

fs.mkdirSync(cfg.uploadsDir, { recursive: true, mode: 0o750 });
const db = new DatabaseSync(cfg.dbPath);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA secure_delete = ON; -- vymazané osobné údaje sa prepíšu nulami (GDPR)
`);

// ---------- Migrácie (verzionované, idempotentné) ----------
const MIGRATIONS = [
  `CREATE TABLE users (
     id INTEGER PRIMARY KEY,
     email TEXT NOT NULL UNIQUE COLLATE NOCASE,
     name TEXT NOT NULL,
     pass_hash TEXT NOT NULL,
     role TEXT NOT NULL DEFAULT 'citizen' CHECK (role IN ('admin','editor','citizen')),
     active INTEGER NOT NULL DEFAULT 1,
     consent_version TEXT, consent_at TEXT,
     failed_logins INTEGER NOT NULL DEFAULT 0, locked_until TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now')), last_login_at TEXT
   );
   CREATE TABLE sessions (
     id_hash TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     csrf TEXT NOT NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     expires_at TEXT NOT NULL
   );
   CREATE TABLE documents (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
     filename TEXT NOT NULL, stored_name TEXT NOT NULL UNIQUE, mime TEXT NOT NULL,
     size INTEGER NOT NULL, sha256 TEXT NOT NULL,
     visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','citizens')),
     amount_eur REAL, counterparty TEXT,
     published_at TEXT NOT NULL, uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
   );
   CREATE INDEX idx_docs_cat ON documents(category, published_at);
   CREATE TABLE news (
     id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, tag TEXT NOT NULL DEFAULT 'Oznam',
     published_at TEXT NOT NULL DEFAULT (datetime('now')), author_id INTEGER REFERENCES users(id) ON DELETE SET NULL
   );
   CREATE TABLE cameras (
     id INTEGER PRIMARY KEY, name TEXT NOT NULL, location TEXT NOT NULL, stream_url TEXT NOT NULL DEFAULT '',
     is_public INTEGER NOT NULL DEFAULT 1, counts_traffic INTEGER NOT NULL DEFAULT 0, entry TEXT, active INTEGER NOT NULL DEFAULT 1
   );
   CREATE TABLE devices (
     id INTEGER PRIMARY KEY, name TEXT NOT NULL, entry TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
     created_at TEXT NOT NULL DEFAULT (datetime('now')), last_seen_at TEXT
   );
   CREATE TABLE traffic (
     entry TEXT NOT NULL, hour TEXT NOT NULL, -- 'YYYY-MM-DD HH'
     cars INTEGER NOT NULL DEFAULT 0, trucks INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (entry, hour)
   );
   CREATE TABLE audit (
     id INTEGER PRIMARY KEY, ts TEXT NOT NULL DEFAULT (datetime('now')),
     user_id INTEGER, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT ''
   );
   CREATE INDEX idx_audit_ts ON audit(ts);
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  // v2: oddelenia, rola „employee“, služby, pracovný čas, rezervácie
  `CREATE TABLE departments (
     id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '', agenda TEXT NOT NULL DEFAULT '[]',
     location TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
     icon TEXT NOT NULL DEFAULT 'doc', doc_category TEXT, sort INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE users_new (
     id INTEGER PRIMARY KEY,
     email TEXT NOT NULL UNIQUE COLLATE NOCASE,
     name TEXT NOT NULL,
     pass_hash TEXT NOT NULL,
     role TEXT NOT NULL DEFAULT 'citizen' CHECK (role IN ('admin','editor','employee','citizen')),
     department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
     title TEXT,
     active INTEGER NOT NULL DEFAULT 1,
     consent_version TEXT, consent_at TEXT,
     failed_logins INTEGER NOT NULL DEFAULT 0, locked_until TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now')), last_login_at TEXT
   );
   INSERT INTO users_new (id,email,name,pass_hash,role,active,consent_version,consent_at,failed_logins,locked_until,created_at,last_login_at)
     SELECT id,email,name,pass_hash,role,active,consent_version,consent_at,failed_logins,locked_until,created_at,last_login_at FROM users;
   DROP TABLE users;
   ALTER TABLE users_new RENAME TO users;
   CREATE TABLE services (
     id INTEGER PRIMARY KEY,
     department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
     name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', requirements TEXT NOT NULL DEFAULT '',
     duration_min INTEGER NOT NULL CHECK (duration_min BETWEEN 5 AND 240),
     buffer_min INTEGER NOT NULL DEFAULT 0 CHECK (buffer_min BETWEEN 0 AND 60),
     price_note TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1,
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE service_staff (
     service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     PRIMARY KEY (service_id, user_id)
   );
   CREATE TABLE work_hours (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     weekday INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
     start_min INTEGER NOT NULL, end_min INTEGER NOT NULL, CHECK (end_min > start_min)
   );
   CREATE TABLE time_off (
     id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     date TEXT NOT NULL, reason TEXT NOT NULL DEFAULT ''
   );
   CREATE TABLE closures (date TEXT PRIMARY KEY, reason TEXT NOT NULL DEFAULT '');
   CREATE TABLE bookings (
     id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE,
     service_id INTEGER NOT NULL REFERENCES services(id),
     employee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
     citizen_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
     guest_name TEXT, guest_phone TEXT,
     date TEXT NOT NULL, start_min INTEGER NOT NULL, end_min INTEGER NOT NULL, busy_until INTEGER NOT NULL,
     status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','done','cancelled','no_show')),
     note TEXT NOT NULL DEFAULT '', cancel_reason TEXT,
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX idx_book_emp ON bookings(employee_id, date, status);
   CREATE INDEX idx_book_cit ON bookings(citizen_id, date);`,
  // v3: reálny príchod/odchod, odhad meškania, push odbery, notifikácie
  `ALTER TABLE bookings ADD COLUMN arrived_min INTEGER;
   ALTER TABLE bookings ADD COLUMN left_min INTEGER;
   ALTER TABLE bookings ADD COLUMN est_start_min INTEGER;
   ALTER TABLE bookings ADD COLUMN notified_delay INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE push_subscriptions (
     id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now')), last_ok_at TEXT
   );
   CREATE TABLE notifications (
     id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     booking_id INTEGER REFERENCES bookings(id) ON DELETE CASCADE,
     title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL DEFAULT '/ucet#terminy',
     created_at TEXT NOT NULL DEFAULT (datetime('now')), read_at TEXT, pushed INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX idx_notif_user ON notifications(user_id, created_at);`,
  // v4: počet kusov pri službách, role starosta/poslanec, 2FA (TOTP, passkey), pozvánky, priestor zastupiteľstva
  `CREATE TABLE users_new (
     id INTEGER PRIMARY KEY,
     email TEXT NOT NULL UNIQUE COLLATE NOCASE,
     name TEXT NOT NULL,
     pass_hash TEXT NOT NULL,
     role TEXT NOT NULL DEFAULT 'citizen' CHECK (role IN ('admin','editor','employee','mayor','deputy','citizen')),
     department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
     title TEXT,
     council_access INTEGER NOT NULL DEFAULT 0,
     totp_secret TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0, totp_last_step INTEGER NOT NULL DEFAULT -1,
     active INTEGER NOT NULL DEFAULT 1,
     consent_version TEXT, consent_at TEXT,
     failed_logins INTEGER NOT NULL DEFAULT 0, locked_until TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now')), last_login_at TEXT
   );
   INSERT INTO users_new (id,email,name,pass_hash,role,department_id,title,active,consent_version,consent_at,failed_logins,locked_until,created_at,last_login_at)
     SELECT id,email,name,pass_hash,role,department_id,title,active,consent_version,consent_at,failed_logins,locked_until,created_at,last_login_at FROM users;
   DROP TABLE users;
   ALTER TABLE users_new RENAME TO users;
   ALTER TABLE sessions ADD COLUMN mfa_ok INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE services ADD COLUMN qty_enabled INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE services ADD COLUMN qty_label TEXT NOT NULL DEFAULT '';
   ALTER TABLE services ADD COLUMN per_unit_min INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE services ADD COLUMN max_qty INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE bookings ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1;
   CREATE TABLE passkeys (
     id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     public_key TEXT NOT NULL, alg INTEGER NOT NULL, sign_count INTEGER NOT NULL DEFAULT 0,
     name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), last_used_at TEXT
   );
   CREATE TABLE recovery_codes (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, code_hash TEXT NOT NULL, used_at TEXT);
   CREATE TABLE invites (
     token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     expires_at TEXT NOT NULL, used_at TEXT, created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
   );
   CREATE TABLE council_files (
     id TEXT PRIMARY KEY, filename TEXT NOT NULL, stored_name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
     sha256 TEXT NOT NULL, uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE council_threads (
     id INTEGER PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'Všeobecné',
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     last_activity TEXT NOT NULL DEFAULT (datetime('now')), pinned INTEGER NOT NULL DEFAULT 0, closed INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE council_messages (
     id INTEGER PRIMARY KEY, thread_id INTEGER NOT NULL REFERENCES council_threads(id) ON DELETE CASCADE,
     user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, body TEXT NOT NULL,
     file_id TEXT REFERENCES council_files(id), created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
   );
   CREATE INDEX idx_cmsg ON council_messages(thread_id, id);
   CREATE TABLE council_reads (thread_id INTEGER NOT NULL REFERENCES council_threads(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     last_read_id INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (thread_id, user_id));
   CREATE TABLE meetings (
     id INTEGER PRIMARY KEY, title TEXT NOT NULL, starts_at TEXT NOT NULL, place TEXT NOT NULL DEFAULT '',
     agenda TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','done','cancelled')),
     thread_id INTEGER REFERENCES council_threads(id) ON DELETE SET NULL,
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE meeting_rsvp (meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     answer TEXT NOT NULL CHECK (answer IN ('yes','no','excused')), note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (meeting_id, user_id));`,
  // v5: nemenný register záznamov Zastupiteľstva, podnety občanov, body programu zasadnutí, poistky proti mazaniu
  `CREATE TABLE council_ledger (
     seq INTEGER PRIMARY KEY, ts TEXT NOT NULL, actor_id INTEGER, actor_name TEXT NOT NULL,
     action TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT NOT NULL, summary TEXT NOT NULL,
     data_hash TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL UNIQUE
   );
   CREATE INDEX idx_ledger_entity ON council_ledger(entity, entity_id);
   CREATE TRIGGER ledger_no_update BEFORE UPDATE ON council_ledger BEGIN SELECT RAISE(ABORT, 'Register záznamov je nemenný.'); END;
   CREATE TRIGGER ledger_no_delete BEFORE DELETE ON council_ledger BEGIN SELECT RAISE(ABORT, 'Register záznamov je nemenný.'); END;
   CREATE TABLE podnety (
     id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, key_hash TEXT NOT NULL,
     category TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, location TEXT NOT NULL DEFAULT '',
     file_id TEXT REFERENCES council_files(id),
     contact_name TEXT, contact_email TEXT, contact_phone TEXT, citizen_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
     status TEXT NOT NULL DEFAULT 'prijaty' CHECK (status IN ('prijaty','v_rieseni','na_zastupitelstvo','vybaveny','odlozeny')),
     status_reason TEXT NOT NULL DEFAULT '', public_reply TEXT NOT NULL DEFAULT '', hidden INTEGER NOT NULL DEFAULT 0,
     thread_id INTEGER REFERENCES council_threads(id), created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT
   );
   CREATE TABLE meeting_items (
     id INTEGER PRIMARY KEY, meeting_id INTEGER NOT NULL REFERENCES meetings(id), seq INTEGER NOT NULL,
     title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
     proposer_id INTEGER REFERENCES users(id) ON DELETE SET NULL, proposer_name TEXT NOT NULL,
     source TEXT NOT NULL DEFAULT 'member' CHECK (source IN ('member','podnet')), podnet_id INTEGER REFERENCES podnety(id),
     status TEXT NOT NULL DEFAULT 'navrhnuty' CHECK (status IN ('navrhnuty','zaradeny','prerokovany','presunuty','stiahnuty')),
     status_reason TEXT NOT NULL DEFAULT '', resolution TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   -- poistky: obsah sa nedá zmazať ani prepísať ani priamym SQL príkazom (iba zmena stavu)
   CREATE TRIGGER podnety_no_delete BEFORE DELETE ON podnety BEGIN SELECT RAISE(ABORT, 'Podnet sa nedá zmazať.'); END;
   CREATE TRIGGER podnety_no_edit BEFORE UPDATE ON podnety WHEN NEW.subject IS NOT OLD.subject OR NEW.body IS NOT OLD.body OR NEW.category IS NOT OLD.category
     OR NEW.location IS NOT OLD.location OR NEW.created_at IS NOT OLD.created_at OR NEW.code IS NOT OLD.code OR NEW.file_id IS NOT OLD.file_id
     BEGIN SELECT RAISE(ABORT, 'Text podnetu sa nedá meniť.'); END;
   CREATE TRIGGER items_no_delete BEFORE DELETE ON meeting_items BEGIN SELECT RAISE(ABORT, 'Bod programu sa nedá zmazať – iba stiahnuť s odôvodnením.'); END;
   CREATE TRIGGER items_no_edit BEFORE UPDATE ON meeting_items WHEN NEW.title IS NOT OLD.title OR NEW.description IS NOT OLD.description
     OR NEW.meeting_id IS NOT OLD.meeting_id OR NEW.created_at IS NOT OLD.created_at OR NEW.proposer_name IS NOT OLD.proposer_name
     BEGIN SELECT RAISE(ABORT, 'Text bodu programu sa nedá meniť.'); END;
   CREATE TRIGGER cmsg_no_delete BEFORE DELETE ON council_messages BEGIN SELECT RAISE(ABORT, 'Správa sa nedá zmazať – iba stiahnuť.'); END;
   CREATE TRIGGER cmsg_no_edit BEFORE UPDATE ON council_messages WHEN NEW.body IS NOT OLD.body OR NEW.thread_id IS NOT OLD.thread_id
     OR NEW.created_at IS NOT OLD.created_at OR NEW.file_id IS NOT OLD.file_id
     BEGIN SELECT RAISE(ABORT, 'Text správy sa nedá meniť.'); END;
   CREATE TRIGGER cthread_no_delete BEFORE DELETE ON council_threads BEGIN SELECT RAISE(ABORT, 'Téma sa nedá zmazať.'); END;
   CREATE TRIGGER meetings_no_delete BEFORE DELETE ON meetings BEGIN SELECT RAISE(ABORT, 'Zasadnutie sa nedá zmazať.'); END;
   CREATE TRIGGER cfiles_no_delete BEFORE DELETE ON council_files BEGIN SELECT RAISE(ABORT, 'Príloha sa nedá zmazať.'); END;`,
  // v6: fronta odchádzajúcich e-mailov (lib/mailer.js)
  `CREATE TABLE mail_queue (
     id INTEGER PRIMARY KEY, to_addr TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed')),
     attempts INTEGER NOT NULL DEFAULT 0, next_try_at TEXT NOT NULL DEFAULT (datetime('now')), last_error TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now')), sent_at TEXT
   );
   CREATE INDEX idx_mail_queue ON mail_queue(status, next_try_at);`,
  // v7: overenie e-mailovej adresy pri registrácii; existujúce kontá sa považujú za overené
  `ALTER TABLE users ADD COLUMN email_verified_at TEXT;
   UPDATE users SET email_verified_at = datetime('now');
   CREATE TABLE email_tokens (
     token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     expires_at TEXT NOT NULL, used_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX idx_email_tokens_user ON email_tokens(user_id);`,
  // v8: viac oddelení na jedného zamestnanca, pozícia pri každom oddelení. Stĺpec users.department_id ostáva
  // prázdny (SQLite ho kvôli cudziemu kľúču nevie odstrániť), users.title ostáva pre ľudí bez oddelenia.
  `CREATE TABLE user_departments (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
     title TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (user_id, department_id)
   );
   CREATE INDEX idx_user_departments_dept ON user_departments(department_id);
   INSERT INTO user_departments (user_id, department_id, title) SELECT id, department_id, title FROM users WHERE department_id IS NOT NULL;
   UPDATE users SET department_id = NULL, title = NULL WHERE department_id IS NOT NULL;`,
  // v9: Poslať mail občanom – rozosielky, adresáti ako čísla kont (nie e-maily), odber informácií z úradu (predvolene zapnutý)
  `ALTER TABLE users ADD COLUMN mail_info INTEGER NOT NULL DEFAULT 1;
   CREATE TABLE mail_campaigns (
     id INTEGER PRIMARY KEY, subject TEXT NOT NULL, body TEXT NOT NULL, document_id TEXT,
     sender_id INTEGER REFERENCES users(id) ON DELETE SET NULL, sender_name TEXT NOT NULL,
     recipients INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE mail_campaign_recipients (
     campaign_id INTEGER NOT NULL REFERENCES mail_campaigns(id) ON DELETE CASCADE, user_id INTEGER NOT NULL,
     PRIMARY KEY (campaign_id, user_id)
   );
   ALTER TABLE mail_queue ADD COLUMN campaign_id INTEGER;`,
  // v10: vážený odpad. Firma váži nádoby (nie ľudí): občan vidí váženia nádob, ktoré mu priradil admin.
  // Zástupca starostu je poslanec s príznakom deputy_mayor (smie nahrávať údaje o odpadoch).
  `ALTER TABLE users ADD COLUMN deputy_mayor INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE waste_bins (
     code TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX idx_wbin_user ON waste_bins(user_id);
   CREATE TABLE waste_imports (
     id INTEGER PRIMARY KEY, source TEXT NOT NULL, filename TEXT,
     rows_new INTEGER NOT NULL DEFAULT 0, rows_updated INTEGER NOT NULL DEFAULT 0, rows_rejected INTEGER NOT NULL DEFAULT 0,
     user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE waste_weighings (
     bin_code TEXT NOT NULL REFERENCES waste_bins(code), collected_on TEXT NOT NULL, waste_type TEXT NOT NULL,
     weight_kg REAL NOT NULL CHECK (weight_kg > 0), import_id INTEGER REFERENCES waste_imports(id),
     PRIMARY KEY (bin_code, collected_on, waste_type)
   );
   CREATE INDEX idx_wweigh_date ON waste_weighings(collected_on, waste_type);`,
  // v11: poplatky za odpad. Veľkosť nádoby, ceny na rok (v desaťtisícinách eura, aby sa dala zadať aj cena za kg
  // s presnosťou na desatinu centu) a zaplatená suma občana za rok (v centoch).
  `ALTER TABLE waste_bins ADD COLUMN size_l INTEGER CHECK (size_l IN (110, 120, 240, 1100));
   CREATE TABLE waste_prices (
     year INTEGER NOT NULL, item TEXT NOT NULL, price_e4 INTEGER NOT NULL CHECK (price_e4 >= 0),
     updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (year, item)
   );
   CREATE TABLE waste_payments (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, year INTEGER NOT NULL,
     paid_cents INTEGER NOT NULL CHECK (paid_cents >= 0),
     updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (user_id, year)
   );`,
  // v12: číslo čipu nádoby (čip je na nádobe; jedno číslo patrí najviac jednej nádobe).
  `ALTER TABLE waste_bins ADD COLUMN chip_no TEXT;
   CREATE UNIQUE INDEX idx_wbin_chip ON waste_bins(chip_no);`,
  // v13: história čipov nádoby. Vymenený čip je natrvalo zablokovaný (UNIQUE): nedá sa priradiť žiadnej nádobe.
  `CREATE TABLE waste_chip_history (
     id INTEGER PRIMARY KEY, bin_code TEXT NOT NULL REFERENCES waste_bins(code), chip_no TEXT NOT NULL UNIQUE,
     reason TEXT NOT NULL CHECK (reason IN ('lost', 'damaged', 'other')), note TEXT, replaced_by TEXT NOT NULL,
     user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX idx_wchip_bin ON waste_chip_history(bin_code);`,
  // v14: majitelia nádob. Úrad eviduje majiteľa (meno, priezvisko, st./ml., číslo domu, ulica) bez ohľadu na konto;
  // nádoby a platby patria majiteľovi, kontá sa k nemu párujú (aj viac kont jednej domácnosti).
  // Z každého konta, ktoré malo nádobu alebo platbu, vznikne majiteľ spárovaný s týmto kontom (meno sa delí pri
  // prvej medzere, číslo domu ostáva prázdne na doplnenie). Stĺpec waste_bins.user_id je odteraz nepoužívaný –
  // SQLite ho nevie zmazať, lebo je cudzí kľúč.
  `CREATE TABLE waste_owners (
     id INTEGER PRIMARY KEY, first_name TEXT NOT NULL, last_name TEXT NOT NULL,
     name_suffix TEXT CHECK (name_suffix IN ('st.', 'ml.')), house_no TEXT, street TEXT,
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT, tmp_user INTEGER
   );
   INSERT INTO waste_owners (first_name, last_name, tmp_user)
     SELECT CASE WHEN instr(trim(name), ' ') > 0 THEN substr(trim(name), 1, instr(trim(name), ' ') - 1) ELSE trim(name) END,
            CASE WHEN instr(trim(name), ' ') > 0 THEN trim(substr(trim(name), instr(trim(name), ' ') + 1)) ELSE '' END, id
     FROM users WHERE id IN (SELECT user_id FROM waste_bins WHERE user_id IS NOT NULL UNION SELECT user_id FROM waste_payments);
   CREATE TABLE waste_owner_accounts (
     owner_id INTEGER NOT NULL REFERENCES waste_owners(id) ON DELETE CASCADE,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     linked_by INTEGER REFERENCES users(id) ON DELETE SET NULL, linked_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (owner_id, user_id)
   );
   CREATE INDEX idx_wowner_acc_user ON waste_owner_accounts(user_id);
   INSERT INTO waste_owner_accounts (owner_id, user_id) SELECT id, tmp_user FROM waste_owners;
   ALTER TABLE waste_bins ADD COLUMN owner_id INTEGER REFERENCES waste_owners(id);
   UPDATE waste_bins SET owner_id = (SELECT o.id FROM waste_owners o WHERE o.tmp_user = waste_bins.user_id), user_id = NULL
     WHERE user_id IS NOT NULL;
   CREATE INDEX idx_wbin_owner ON waste_bins(owner_id);
   CREATE TABLE waste_payments_new (
     owner_id INTEGER NOT NULL REFERENCES waste_owners(id), year INTEGER NOT NULL,
     paid_cents INTEGER NOT NULL CHECK (paid_cents >= 0),
     updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (owner_id, year)
   );
   INSERT INTO waste_payments_new (owner_id, year, paid_cents, updated_by, updated_at)
     SELECT o.id, p.year, p.paid_cents, p.updated_by, p.updated_at FROM waste_payments p JOIN waste_owners o ON o.tmp_user = p.user_id;
   DROP TABLE waste_payments;
   ALTER TABLE waste_payments_new RENAME TO waste_payments;
   ALTER TABLE waste_owners DROP COLUMN tmp_user;
   CREATE INDEX idx_wowner_house ON waste_owners(house_no);`,
  // v15: typ platiteľa – občan, podnikateľ (fyzická osoba) alebo firma (právnická osoba). Firma nemá meno a priezvisko,
  // preto sa tabuľka majiteľov prestavia (SQLite nevie zrušiť NOT NULL). Každá prevádzka je samostatný záznam.
  // Cenník dostane kategóriu platiteľa; kategória podnikateľov bez vlastných cien (waste_price_own) používa ceny občanov.
  `CREATE TABLE waste_owners_new (
     id INTEGER PRIMARY KEY,
     owner_type TEXT NOT NULL DEFAULT 'person' CHECK (owner_type IN ('person', 'business_fo', 'business_po')),
     first_name TEXT, last_name TEXT, name_suffix TEXT CHECK (name_suffix IN ('st.', 'ml.')),
     company_name TEXT, ico TEXT, dic TEXT, ic_dph TEXT, seat TEXT, contact_person TEXT, premises TEXT,
     house_no TEXT, street TEXT,
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT
   );
   INSERT INTO waste_owners_new (id, first_name, last_name, name_suffix, house_no, street, created_by, created_at, updated_at)
     SELECT id, first_name, last_name, name_suffix, house_no, street, created_by, created_at, updated_at FROM waste_owners;
   DROP TABLE waste_owners;
   ALTER TABLE waste_owners_new RENAME TO waste_owners;
   CREATE INDEX idx_wowner_house ON waste_owners(house_no);
   CREATE INDEX idx_wowner_ico ON waste_owners(ico);
   CREATE TABLE waste_prices_new (
     year INTEGER NOT NULL, category TEXT NOT NULL DEFAULT 'person' CHECK (category IN ('person', 'business_fo', 'business_po')),
     item TEXT NOT NULL, price_e4 INTEGER NOT NULL CHECK (price_e4 >= 0),
     updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (year, category, item)
   );
   INSERT INTO waste_prices_new (year, item, price_e4, updated_by, updated_at) SELECT year, item, price_e4, updated_by, updated_at FROM waste_prices;
   DROP TABLE waste_prices;
   ALTER TABLE waste_prices_new RENAME TO waste_prices;
   CREATE TABLE waste_price_own (
     year INTEGER NOT NULL, category TEXT NOT NULL CHECK (category IN ('business_fo', 'business_po')),
     updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (year, category)
   );`,
  // v16: párovacie kódy. Úrad vytvorí kód pre platiteľa; kód platí 365 dní pre celú domácnosť alebo firmu.
  // Pri podnikateľovi a firme (ico vyplnené) kód spáruje všetky prevádzky s rovnakým IČO. Ukladá sa iba odtlačok.
  `CREATE TABLE waste_pair_codes (
     id INTEGER PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE,
     owner_id INTEGER NOT NULL REFERENCES waste_owners(id) ON DELETE CASCADE, ico TEXT,
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     expires_at TEXT NOT NULL, revoked_at TEXT
   );
   CREATE INDEX idx_wpair_owner ON waste_pair_codes(owner_id);
   CREATE INDEX idx_wpair_ico ON waste_pair_codes(ico);`,
  // v17: údaje konta – typ (občan, podnikateľ – FO, firma – PO), meno a priezvisko zvlášť, nepovinná adresa v obci,
  // firemné údaje a odtlačok párovacieho kódu zadaného pri registrácii (spáruje sa po potvrdení e-mailu).
  `ALTER TABLE users ADD COLUMN account_type TEXT NOT NULL DEFAULT 'person' CHECK (account_type IN ('person', 'business_fo', 'business_po'));
   ALTER TABLE users ADD COLUMN first_name TEXT;
   ALTER TABLE users ADD COLUMN last_name TEXT;
   ALTER TABLE users ADD COLUMN name_suffix TEXT CHECK (name_suffix IN ('st.', 'ml.'));
   ALTER TABLE users ADD COLUMN house_no TEXT;
   ALTER TABLE users ADD COLUMN street TEXT;
   ALTER TABLE users ADD COLUMN company_name TEXT;
   ALTER TABLE users ADD COLUMN ico TEXT;
   ALTER TABLE users ADD COLUMN dic TEXT;
   ALTER TABLE users ADD COLUMN ic_dph TEXT;
   ALTER TABLE users ADD COLUMN seat TEXT;
   ALTER TABLE users ADD COLUMN pending_pair_hash TEXT;
   CREATE INDEX idx_users_house ON users(house_no);
   CREATE INDEX idx_users_ico ON users(ico);`,
  // v18: verejné kontakty na zamestnancov (samostatné od prihlasovacích kont, spravuje iba admin);
  // fotka sa zverejní iba so zaznamenaným súhlasom zamestnanca (kedy a kto súhlas zaznamenal).
  `CREATE TABLE staff_contacts (
     id INTEGER PRIMARY KEY,
     degree TEXT NOT NULL DEFAULT '', first_name TEXT NOT NULL, last_name TEXT NOT NULL, position TEXT NOT NULL,
     phone TEXT NOT NULL DEFAULT '', mobile TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
     sort INTEGER NOT NULL DEFAULT 0, visible INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
     photo_name TEXT, photo_mime TEXT, photo_sha256 TEXT,
     photo_consent_at TEXT, photo_consent_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE staff_contact_departments (
     contact_id INTEGER NOT NULL REFERENCES staff_contacts(id) ON DELETE CASCADE,
     department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
     PRIMARY KEY (contact_id, department_id)
   );
   CREATE INDEX idx_scd_dept ON staff_contact_departments(department_id);`,
  // v19: oddelenia spravuje admin. on_home = záložka v sekcii Úrad a pri objednávaní, visible = zobrazené na webe.
  // Nové oddelenia podľa obecruskov.sk/kontakt sa doplnia iba do existujúcej databázy (novú naplní zoznam DEPARTMENTS nižšie).
  `ALTER TABLE departments ADD COLUMN on_home INTEGER NOT NULL DEFAULT 1 CHECK (on_home IN (0, 1));
   ALTER TABLE departments ADD COLUMN visible INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1));
   INSERT OR IGNORE INTO departments (slug, name, description, agenda, icon, sort, on_home) SELECT 'vedenie-obce', 'Vedenie obce', 'Starosta, zástupca starostu a hlavný kontrolór obce.', '["Stretnutie so starostom","Sťažnosti a petície","Kontrolná činnosť obce"]', 'users', 0, 0 WHERE EXISTS (SELECT 1 FROM departments);
   INSERT OR IGNORE INTO departments (slug, name, description, agenda, icon, sort, on_home) SELECT 'socialna-starostlivost', 'Sociálna starostlivosť', 'Opatrovateľská služba a sociálna agenda obce.', '["Opatrovateľská služba","Sociálna pomoc a poradenstvo"]', 'user', 4, 0 WHERE EXISTS (SELECT 1 FROM departments);
   INSERT OR IGNORE INTO departments (slug, name, description, agenda, icon, sort, on_home) SELECT 'skolska-jedalen', 'Školská jedáleň', 'Stravovanie detí, žiakov a dôchodcov.', '["Prihlásenie a odhlásenie stravy","Platby za stravu"]', 'grid', 5, 0 WHERE EXISTS (SELECT 1 FROM departments);
   INSERT OR IGNORE INTO departments (slug, name, description, agenda, icon, sort, on_home) SELECT 'prevadzka-udrzba', 'Prevádzka a údržba obce', 'Údržba obce, verejné priestranstvá, športový areál, aktivačné práce a dom smútku.', '["Údržba verejných priestranstiev","Športový areál","Dom smútku"]', 'wrench', 6, 0 WHERE EXISTS (SELECT 1 FROM departments);`,
  // v20: elektronická podateľňa. Podanie bez oddelenia (department_id NULL) je v spoločnom zozname.
  // Meno a e-mail podávateľa sú súčasťou podania (úradná evidencia ostane aj po zrušení konta).
  // Obsah podania a história sa nedajú zmazať ani prepísať; meniť sa dá iba oddelenie, pridelenie, stav a lehota.
  `CREATE TABLE filings (
     id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE,
     citizen_id INTEGER REFERENCES users(id) ON DELETE SET NULL, citizen_name TEXT NOT NULL, citizen_email TEXT NOT NULL,
     department_id INTEGER REFERENCES departments(id), assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
     subject TEXT NOT NULL, body TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'prijate' CHECK (status IN ('prijate','pridelene','vybavuje_sa','caka_na_obcana','vybavene','odlozene')),
     due_date TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX idx_filings_citizen ON filings(citizen_id);
   CREATE INDEX idx_filings_department ON filings(department_id, status);
   CREATE INDEX idx_filings_assignee ON filings(assignee_id, status);
   CREATE TABLE filing_events (
     id INTEGER PRIMARY KEY, filing_id INTEGER NOT NULL REFERENCES filings(id),
     actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL, actor_name TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('created','taken','assigned','moved','status','reply','citizen_reply','note')),
     visible_to_citizen INTEGER NOT NULL DEFAULT 0 CHECK (visible_to_citizen IN (0, 1)),
     text TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX idx_filing_events ON filing_events(filing_id);
   CREATE TRIGGER filings_no_delete BEFORE DELETE ON filings BEGIN SELECT RAISE(ABORT, 'Podanie sa nedá zmazať.'); END;
   CREATE TRIGGER filings_no_rewrite BEFORE UPDATE OF code, citizen_name, citizen_email, subject, body, created_at ON filings
     BEGIN SELECT RAISE(ABORT, 'Obsah podania sa nedá prepísať.'); END;
   CREATE TRIGGER filing_events_no_delete BEFORE DELETE ON filing_events BEGIN SELECT RAISE(ABORT, 'História podania sa nedá zmazať.'); END;
   CREATE TRIGGER filing_events_no_rewrite BEFORE UPDATE OF filing_id, actor_name, kind, visible_to_citizen, text, detail, created_at ON filing_events
     BEGIN SELECT RAISE(ABORT, 'História podania sa nedá prepísať.'); END;`,
  // v21: prílohy podaní a odtlačok obsahu pre potvrdenie o prijatí. Nahratá, ešte neodoslaná príloha má filing_id NULL
  // (po 24 hodinách sa zmaže); po odoslaní je súčasťou podania a nedá sa zmazať, prepísať ani presunúť.
  `ALTER TABLE filings ADD COLUMN content_sha256 TEXT;
   CREATE TRIGGER filings_no_rehash BEFORE UPDATE OF content_sha256 ON filings WHEN OLD.content_sha256 IS NOT NULL
     BEGIN SELECT RAISE(ABORT, 'Obsah podania sa nedá prepísať.'); END;
   CREATE TABLE filing_files (
     id TEXT PRIMARY KEY, filing_id INTEGER REFERENCES filings(id), event_id INTEGER REFERENCES filing_events(id),
     filename TEXT NOT NULL, stored_name TEXT NOT NULL UNIQUE, mime TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
     uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX idx_filing_files_filing ON filing_files(filing_id);
   CREATE INDEX idx_filing_files_pending ON filing_files(uploaded_by, filing_id);
   CREATE TRIGGER filing_files_no_delete BEFORE DELETE ON filing_files WHEN OLD.filing_id IS NOT NULL
     BEGIN SELECT RAISE(ABORT, 'Príloha podania sa nedá zmazať.'); END;
   CREATE TRIGGER filing_files_no_rewrite BEFORE UPDATE OF filename, stored_name, mime, size, sha256, created_at ON filing_files
     BEGIN SELECT RAISE(ABORT, 'Príloha podania sa nedá prepísať.'); END;
   CREATE TRIGGER filing_files_no_move BEFORE UPDATE OF filing_id, event_id ON filing_files WHEN OLD.filing_id IS NOT NULL
     BEGIN SELECT RAISE(ABORT, 'Príloha podania sa nedá presunúť.'); END;`,
  // v22: podateľňa etapa C – kedy bolo podanie uzavreté (prehľad, export) a pre ktorú lehotu už odišla pripomienka
  //      (pri zmene lehoty sa pripomienka pošle znova).
  `ALTER TABLE filings ADD COLUMN closed_at TEXT;
   ALTER TABLE filings ADD COLUMN reminder_sent_for TEXT;
   ALTER TABLE filings ADD COLUMN overdue_sent_for TEXT;
   UPDATE filings SET closed_at = COALESCE((SELECT MAX(created_at) FROM filing_events e WHERE e.filing_id = filings.id AND e.kind = 'status'), updated_at)
     WHERE status IN ('vybavene','odlozene');`,
  // v23: dochádzka, etapa A – pracovné kalendáre a nastavenia. Časy sú v minútach od polnoci.
  // Rozvrh (att_schedules) s user_id NULL je predvolený kalendár; vlastný rozvrh zamestnanca ho prekryje.
  // Každá verzia rozvrhu, úväzku a sadzby platí od dátumu, staršie sa neprepisujú. days = JSON {"1":{start,end,lunch_start,lunch_end}}.
  // Poverenia (schvaľovanie, mzdy) prideľuje starosta; zápisy idú do samostatného nemenného registra dochádzky
  // (register Zastupiteľstva vidia poslanci, údaje o zamestnancoch doň nepatria).
  `CREATE TABLE att_schedules (
     id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
     valid_from TEXT NOT NULL, days TEXT NOT NULL,
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE UNIQUE INDEX idx_att_schedules ON att_schedules(COALESCE(user_id, 0), valid_from);
   CREATE TABLE att_terms (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, valid_from TEXT NOT NULL,
     weekly_minutes INTEGER NOT NULL CHECK (weekly_minutes BETWEEN 60 AND 3600),
     meal TEXT NOT NULL CHECK (meal IN ('listky','prispevok')),
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (user_id, valid_from)
   );
   CREATE TABLE att_day_exceptions (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, date TEXT NOT NULL,
     start_min INTEGER, end_min INTEGER, lunch_start INTEGER, lunch_end INTEGER,
     reason TEXT NOT NULL,
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (user_id, date)
   );
   CREATE TABLE att_holidays (date TEXT PRIMARY KEY, name TEXT NOT NULL);
   CREATE TABLE att_time_kinds (
     id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, sort INTEGER NOT NULL DEFAULT 0,
     active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
   );
   CREATE TABLE att_meal_rates (
     valid_from TEXT PRIMARY KEY, ticket_cents INTEGER NOT NULL CHECK (ticket_cents >= 0), allowance_cents INTEGER NOT NULL CHECK (allowance_cents >= 0),
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE att_delegates (
     id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     department_id INTEGER NOT NULL REFERENCES departments(id),
     scope TEXT NOT NULL CHECK (scope IN ('approve','payroll')),
     granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL, granted_at TEXT NOT NULL DEFAULT (datetime('now')),
     UNIQUE (user_id, scope)
   );
   CREATE TABLE attendance_ledger (
     seq INTEGER PRIMARY KEY, ts TEXT NOT NULL, actor_id INTEGER, actor_name TEXT NOT NULL,
     action TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT NOT NULL, summary TEXT NOT NULL,
     data_hash TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL UNIQUE
   );
   CREATE TRIGGER att_ledger_no_update BEFORE UPDATE ON attendance_ledger BEGIN SELECT RAISE(ABORT, 'Register dochádzky je nemenný.'); END;
   CREATE TRIGGER att_ledger_no_delete BEFORE DELETE ON attendance_ledger BEGIN SELECT RAISE(ABORT, 'Register dochádzky je nemenný.'); END;
   INSERT INTO att_schedules (user_id, valid_from, days) VALUES (NULL, '2026-01-01',
     '{"1":{"start":450,"end":960,"lunch_start":690,"lunch_end":720},"2":{"start":450,"end":960,"lunch_start":690,"lunch_end":720},"3":{"start":450,"end":1080,"lunch_start":690,"lunch_end":720},"4":{"start":450,"end":960,"lunch_start":690,"lunch_end":720},"5":{"start":450,"end":780,"lunch_start":690,"lunch_end":720}}');
   INSERT INTO att_time_kinds (name, sort) VALUES ('Prítomnosť', 1), ('Dovolenka', 2), ('PN', 3), ('OČR', 4), ('Doktor', 5), ('Sprevádzanie k lekárovi', 6),
     ('Nadčas (schválený)', 7), ('Čerpanie NV', 8), ('Preplatený nadčas', 9), ('Služobná cesta', 10), ('Prekážka v práci (úrad, súd)', 11), ('Neplatené voľno', 12), ('Sviatok', 13);
   -- dni pracovného pokoja podľa zákona č. 241/1993 Z. z. (§ 1, § 2; v roku 2026 podľa § 4b nie sú 8. máj a 15. september)
   INSERT INTO att_holidays (date, name) VALUES
     ('2026-01-01', 'Deň vzniku Slovenskej republiky'), ('2026-01-06', 'Zjavenie Pána'), ('2026-04-03', 'Veľký piatok'), ('2026-04-06', 'Veľkonočný pondelok'),
     ('2026-05-01', 'Sviatok práce'), ('2026-07-05', 'Sviatok svätého Cyrila a Metoda'), ('2026-08-29', 'Výročie SNP'), ('2026-11-01', 'Sviatok Všetkých svätých'),
     ('2026-12-24', 'Štedrý deň'), ('2026-12-25', 'Prvý sviatok vianočný'), ('2026-12-26', 'Druhý sviatok vianočný'),
     ('2027-01-01', 'Deň vzniku Slovenskej republiky'), ('2027-01-06', 'Zjavenie Pána'), ('2027-03-26', 'Veľký piatok'), ('2027-03-29', 'Veľkonočný pondelok'),
     ('2027-05-01', 'Sviatok práce'), ('2027-05-08', 'Deň víťazstva nad fašizmom'), ('2027-07-05', 'Sviatok svätého Cyrila a Metoda'), ('2027-08-29', 'Výročie SNP'),
     ('2027-09-15', 'Sedembolestná Panna Mária'), ('2027-11-01', 'Sviatok Všetkých svätých'),
     ('2027-12-24', 'Štedrý deň'), ('2027-12-25', 'Prvý sviatok vianočný'), ('2027-12-26', 'Druhý sviatok vianočný');`,
  // v24: dochádzka, etapa B – kiosk na úrade. Kiosk má tajný kľúč zariadenia (ukladá sa iba odtlačok), zamestnanec
  // PIN (scrypt) a kľúč pre QR kód, ktorý sa mení každých 30 s. Záznamy (att_punches) sa nedajú zmeniť; zmazať ich
  // dovolí databáza až po uplynutí najkratšej doby uchovávania (5 rokov od konca roka). Oprava = nový záznam s dôvodom.
  `CREATE TABLE att_kiosks (
     id INTEGER PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT UNIQUE, pair_hash TEXT, pair_expires_at TEXT,
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     paired_at TEXT, last_seen_at TEXT, blocked_at TEXT
   );
   CREATE TABLE att_keys (
     user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
     qr_secret TEXT NOT NULL, pin_hash TEXT, pin_failed INTEGER NOT NULL DEFAULT 0, pin_locked_until TEXT,
     card_hash TEXT, card_issued_at TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE att_qr_used (user_id INTEGER NOT NULL, step INTEGER NOT NULL, PRIMARY KEY (user_id, step));
   CREATE TABLE att_corrections (
     id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     kind TEXT NOT NULL CHECK (kind IN ('in','out','trip_out','trip_in')), date TEXT NOT NULL, minute INTEGER NOT NULL CHECK (minute BETWEEN 0 AND 1439),
     reason TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('requested','pending','approved','rejected')),
     requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL, entered_by INTEGER REFERENCES users(id) ON DELETE SET NULL, entered_at TEXT,
     decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL, decided_at TEXT, decision_note TEXT NOT NULL DEFAULT '',
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX idx_att_corrections ON att_corrections(status, user_id);
   CREATE TABLE att_punches (
     id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
     kind TEXT NOT NULL CHECK (kind IN ('in','out','trip_out','trip_in')), date TEXT NOT NULL, minute INTEGER NOT NULL CHECK (minute BETWEEN 0 AND 1439),
     source TEXT NOT NULL CHECK (source IN ('kiosk','correction')), method TEXT CHECK (method IN ('qr','card')),
     kiosk_id INTEGER REFERENCES att_kiosks(id), correction_id INTEGER REFERENCES att_corrections(id),
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX idx_att_punches ON att_punches(user_id, date);
   CREATE TRIGGER att_punches_no_update BEFORE UPDATE ON att_punches BEGIN SELECT RAISE(ABORT, 'Záznam dochádzky sa nedá zmeniť.'); END;
   CREATE TRIGGER att_punches_no_delete BEFORE DELETE ON att_punches
     WHEN CAST(substr(OLD.date, 1, 4) AS INTEGER) + 5 >= CAST(strftime('%Y', 'now') AS INTEGER)
     BEGIN SELECT RAISE(ABORT, 'Záznam dochádzky sa nedá zmazať pred uplynutím doby uchovávania.'); END;
   INSERT OR IGNORE INTO settings (key, value) VALUES ('att_retention_years', '5');`,
  // v25: tlačivá na stiahnutie pri službe na objednanie (nahrá zamestnanec oddelenia, stiahne ktokoľvek). Odstránené tlačivo sa iba skryje.
  `CREATE TABLE service_files (
     id TEXT PRIMARY KEY, service_id INTEGER NOT NULL REFERENCES services(id),
     title TEXT NOT NULL, filename TEXT NOT NULL, stored_name TEXT NOT NULL UNIQUE, mime TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
     uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), deleted_at TEXT
   );
   CREATE INDEX idx_service_files ON service_files(service_id, deleted_at);`,
  // v26: dochádzka, etapa C – plán neprítomností. Druh času dostane pravidlo: approve = žiadosť schvaľuje starosta,
  // zástupca alebo poverená osoba; report = zamestnanec iba oznámi (s dokladom); payroll = zapisuje ekonómka (PN, OČR);
  // none = nie je neprítomnosť. Jednotka: half = dni alebo poldni, hours = hodiny od – do v jeden deň, day = celé dni.
  // Doterajšia neprítomnosť z objednávania (time_off) sa prenesie ako schválená a time_off sa ďalej nepoužíva.
  // Doklady od lekára sú v uploads/att-docs šifrované (AES-256-GCM); v databáze je iba odtlačok obsahu.
  `ALTER TABLE att_time_kinds ADD COLUMN rule TEXT NOT NULL DEFAULT 'approve' CHECK (rule IN ('approve','report','payroll','none'));
   ALTER TABLE att_time_kinds ADD COLUMN unit TEXT NOT NULL DEFAULT 'day' CHECK (unit IN ('day','half','hours'));
   ALTER TABLE att_time_kinds ADD COLUMN needs_doc INTEGER NOT NULL DEFAULT 0 CHECK (needs_doc IN (0, 1));
   ALTER TABLE att_time_kinds ADD COLUMN vacation INTEGER NOT NULL DEFAULT 0 CHECK (vacation IN (0, 1));
   UPDATE att_time_kinds SET rule = 'none' WHERE name IN ('Prítomnosť', 'Nadčas (schválený)', 'Preplatený nadčas', 'Sviatok');
   UPDATE att_time_kinds SET unit = 'half', vacation = 1 WHERE name = 'Dovolenka';
   UPDATE att_time_kinds SET rule = 'payroll' WHERE name IN ('PN', 'OČR');
   UPDATE att_time_kinds SET rule = 'report', unit = 'hours', needs_doc = 1 WHERE name IN ('Doktor', 'Sprevádzanie k lekárovi', 'Prekážka v práci (úrad, súd)');
   INSERT OR IGNORE INTO att_time_kinds (name, sort, rule) VALUES ('Práca z domu', 14, 'approve'), ('Iná neprítomnosť', 15, 'approve');
   CREATE TABLE att_absences (
     id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
     kind_id INTEGER NOT NULL REFERENCES att_time_kinds(id),
     date_from TEXT NOT NULL, date_to TEXT NOT NULL,
     part TEXT NOT NULL DEFAULT 'day' CHECK (part IN ('day','am','pm','hours')),
     start_min INTEGER, end_min INTEGER,
     days REAL NOT NULL DEFAULT 0,
     note TEXT NOT NULL DEFAULT '', epn TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL CHECK (status IN ('requested','approved','rejected','withdrawn','cancel_requested','cancelled','reported','informative')),
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL, decided_at TEXT, decision_note TEXT NOT NULL DEFAULT '',
     CHECK (date_to >= date_from)
   );
   CREATE INDEX idx_att_absences ON att_absences(user_id, date_from, date_to);
   CREATE INDEX idx_att_absences_status ON att_absences(status);
   CREATE TABLE att_absence_docs (
     id TEXT PRIMARY KEY, absence_id INTEGER NOT NULL REFERENCES att_absences(id),
     filename TEXT NOT NULL, stored_name TEXT NOT NULL UNIQUE, mime TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
     uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE att_vacation (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, year INTEGER NOT NULL,
     entitled_days REAL NOT NULL CHECK (entitled_days BETWEEN 0 AND 60), carried_days REAL NOT NULL DEFAULT 0 CHECK (carried_days BETWEEN 0 AND 60),
     set_by INTEGER REFERENCES users(id) ON DELETE SET NULL, set_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (user_id, year)
   );
   INSERT INTO att_absences (user_id, kind_id, date_from, date_to, part, days, note, status, created_by, decided_at, decision_note)
     SELECT t.user_id,
       (SELECT id FROM att_time_kinds WHERE name = CASE WHEN lower(t.reason) LIKE '%dovol%' THEN 'Dovolenka' ELSE 'Iná neprítomnosť' END),
       t.date, t.date, 'day', 1, t.reason, 'approved', t.user_id, datetime('now'), 'Prenesené z neprítomnosti v objednávaní'
     FROM time_off t;`,
  // v27: dochádzka, etapa D – mesačný výkaz, nadčasy a uzávierka. Systémové druhy času dostanú kód (názov môže admin
  // premenovať): present, overtime, paid_overtime, holiday, nv. work = neprítomnosť sa počíta ako práca (služobná cesta,
  // práca z domu); no_meal = celodenná neprítomnosť bez nároku na stravné (služobná cesta – cestovné náhrady);
  // uses_overtime = čerpá zostatok nadčasov (náhradné voľno). Rozhodnutie o nadčase sa viaže na deň a na čas, ktorý
  // vtedy systém vypočítal (candidate_min); ak sa čas dňa neskôr zmení, rozhodnutie treba zopakovať.
  `ALTER TABLE att_time_kinds ADD COLUMN code TEXT;
   ALTER TABLE att_time_kinds ADD COLUMN work INTEGER NOT NULL DEFAULT 0 CHECK (work IN (0, 1));
   ALTER TABLE att_time_kinds ADD COLUMN no_meal INTEGER NOT NULL DEFAULT 0 CHECK (no_meal IN (0, 1));
   ALTER TABLE att_time_kinds ADD COLUMN uses_overtime INTEGER NOT NULL DEFAULT 0 CHECK (uses_overtime IN (0, 1));
   CREATE UNIQUE INDEX idx_att_time_kinds_code ON att_time_kinds(code) WHERE code IS NOT NULL;
   UPDATE att_time_kinds SET code = 'present' WHERE name = 'Prítomnosť';
   UPDATE att_time_kinds SET code = 'overtime' WHERE name = 'Nadčas (schválený)';
   UPDATE att_time_kinds SET code = 'paid_overtime' WHERE name = 'Preplatený nadčas';
   UPDATE att_time_kinds SET code = 'holiday' WHERE name = 'Sviatok';
   UPDATE att_time_kinds SET code = 'nv', uses_overtime = 1 WHERE name = 'Čerpanie NV';
   UPDATE att_time_kinds SET work = 1, no_meal = 1 WHERE name = 'Služobná cesta';
   UPDATE att_time_kinds SET work = 1 WHERE name = 'Práca z domu';
   CREATE TABLE att_months (
     user_id INTEGER NOT NULL REFERENCES users(id), month TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','confirmed','approved')),
     confirmed_at TEXT, approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL, approved_at TEXT,
     snapshot TEXT, snapshot_hash TEXT, note TEXT NOT NULL DEFAULT '',
     PRIMARY KEY (user_id, month)
   );
   CREATE TABLE att_overtime (
     user_id INTEGER NOT NULL REFERENCES users(id), date TEXT NOT NULL,
     candidate_min INTEGER NOT NULL CHECK (candidate_min >= 0), approved_min INTEGER NOT NULL CHECK (approved_min >= 0),
     note TEXT NOT NULL DEFAULT '', decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL, decided_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (user_id, date), CHECK (approved_min <= candidate_min)
   );
   CREATE TABLE att_overtime_payouts (
     id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), month TEXT NOT NULL,
     minutes INTEGER NOT NULL CHECK (minutes > 0), note TEXT NOT NULL DEFAULT '',
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX idx_att_payouts ON att_overtime_payouts(user_id, month);
   -- dni pred začiatkom evidencie sa do výkazu nepočítajú (admin ho môže zmeniť); predvolene 1. deň nasledujúceho mesiaca
   INSERT OR IGNORE INTO settings (key, value) VALUES ('att_start_date', date('now', 'start of month', '+1 month'));
   CREATE TABLE att_shortfalls (
     user_id INTEGER NOT NULL REFERENCES users(id), date TEXT NOT NULL, note TEXT NOT NULL,
     created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (user_id, date)
   );`,
  // v28: mesiac môže za neprítomného zamestnanca (PN, OČR…) potvrdiť starosta, zástupca alebo mzdová agenda s dôvodom.
  `ALTER TABLE att_months ADD COLUMN confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
   ALTER TABLE att_months ADD COLUMN confirm_note TEXT NOT NULL DEFAULT '';`,
  // v29: dochádzka, etapa B2 (rozhodnutia PO z 31. 12. 2026). Osobný odchod z kiosku = odchod s dôvodom
  // (doctor = lekár, ocr = OČR, other = iný); z neho vznikne záznam v pláne neprítomností (absence_id) do konca
  // pracovného času, pri návrate sa koniec skráti. Záznam z kiosku bez siete má offline = 1; att_kiosk_offline drží
  // výsledok každej odoslanej položky (opakované odoslanie nič nezdvojí). OČR už nie je mzdová agenda a nemá číslo
  // ePN: zamestnanec ho oznámi s potvrdením od lekára, v dňoch alebo hodinách (hours_ok). Nový druh „Osobný odchod
  // (určiť druh)“ čaká, kým zamestnanec vyberie náhradné voľno, neplatené voľno alebo prekážku v práci.
  `ALTER TABLE att_punches ADD COLUMN reason TEXT CHECK (reason IN ('doctor','ocr','other'));
   ALTER TABLE att_punches ADD COLUMN offline INTEGER NOT NULL DEFAULT 0 CHECK (offline IN (0, 1));
   ALTER TABLE att_punches ADD COLUMN absence_id INTEGER REFERENCES att_absences(id);
   CREATE TABLE att_kiosk_offline (
     ref TEXT PRIMARY KEY, kiosk_id INTEGER NOT NULL REFERENCES att_kiosks(id), user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
     status TEXT NOT NULL CHECK (status IN ('accepted','rejected')), message TEXT NOT NULL DEFAULT '',
     punched_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   ALTER TABLE att_time_kinds ADD COLUMN hours_ok INTEGER NOT NULL DEFAULT 0 CHECK (hours_ok IN (0, 1));
   UPDATE att_time_kinds SET code = 'doctor' WHERE name = 'Doktor' AND code IS NULL;
   UPDATE att_time_kinds SET code = 'unpaid' WHERE name = 'Neplatené voľno' AND code IS NULL;
   UPDATE att_time_kinds SET code = 'obstacle' WHERE name = 'Prekážka v práci (úrad, súd)' AND code IS NULL;
   UPDATE att_time_kinds SET code = 'ocr', rule = 'report', unit = 'day', hours_ok = 1, needs_doc = 1 WHERE name = 'OČR' AND code IS NULL;
   INSERT OR IGNORE INTO att_time_kinds (name, sort) VALUES ('Osobný odchod (určiť druh)', 16);
   UPDATE att_time_kinds SET code = 'personal', rule = 'approve', unit = 'hours' WHERE name = 'Osobný odchod (určiť druh)' AND code IS NULL;`,
  // v30: druhy odchodov na kiosku spravuje admin (rozhodnutie PO z 2. 1. 2027), s kódom mzdového systému; kód majú aj
  // druhy času. att_punches.reason je kľúč z att_departures; pevný zoznam dôvodov sa nedá uvoľniť inak ako prestavbou
  // tabuľky (záznamy sa skopírujú bez zmeny, zákaz zmeny a zmazania sa vytvorí znova).
  `CREATE TABLE att_departures (
     key TEXT PRIMARY KEY, event TEXT NOT NULL CHECK (event IN ('out','trip_out','personal')), name TEXT NOT NULL UNIQUE COLLATE NOCASE,
     kind_id INTEGER REFERENCES att_time_kinds(id), pay_code TEXT NOT NULL DEFAULT '',
     sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
   );
   INSERT INTO att_departures (key, event, name, kind_id, sort) VALUES
     ('out', 'out', 'Odchod', NULL, 1),
     ('trip_out', 'trip_out', 'Služobný odchod', (SELECT id FROM att_time_kinds WHERE work = 1 AND no_meal = 1 ORDER BY sort LIMIT 1), 2),
     ('doctor', 'personal', 'Odchod – lekár', (SELECT id FROM att_time_kinds WHERE code = 'doctor'), 3),
     ('ocr', 'personal', 'Odchod – OČR', (SELECT id FROM att_time_kinds WHERE code = 'ocr'), 4),
     ('other', 'personal', 'Iný osobný odchod', (SELECT id FROM att_time_kinds WHERE code = 'personal'), 5);
   ALTER TABLE att_time_kinds ADD COLUMN pay_code TEXT NOT NULL DEFAULT '';
   DROP TRIGGER att_punches_no_update;
   DROP TRIGGER att_punches_no_delete;
   CREATE TABLE att_punches_new (
     id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
     kind TEXT NOT NULL CHECK (kind IN ('in','out','trip_out','trip_in')), date TEXT NOT NULL, minute INTEGER NOT NULL CHECK (minute BETWEEN 0 AND 1439),
     source TEXT NOT NULL CHECK (source IN ('kiosk','correction')), method TEXT CHECK (method IN ('qr','card')),
     kiosk_id INTEGER REFERENCES att_kiosks(id), correction_id INTEGER REFERENCES att_corrections(id),
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     reason TEXT REFERENCES att_departures(key), offline INTEGER NOT NULL DEFAULT 0 CHECK (offline IN (0, 1)), absence_id INTEGER REFERENCES att_absences(id)
   );
   INSERT INTO att_punches_new (id, user_id, kind, date, minute, source, method, kiosk_id, correction_id, created_at, reason, offline, absence_id)
     SELECT id, user_id, kind, date, minute, source, method, kiosk_id, correction_id, created_at, reason, offline, absence_id FROM att_punches;
   DROP TABLE att_punches;
   ALTER TABLE att_punches_new RENAME TO att_punches;
   CREATE INDEX idx_att_punches ON att_punches(user_id, date);
   CREATE TRIGGER att_punches_no_update BEFORE UPDATE ON att_punches BEGIN SELECT RAISE(ABORT, 'Záznam dochádzky sa nedá zmeniť.'); END;
   CREATE TRIGGER att_punches_no_delete BEFORE DELETE ON att_punches
     WHEN CAST(substr(OLD.date, 1, 4) AS INTEGER) + 5 >= CAST(strftime('%Y', 'now') AS INTEGER)
     BEGIN SELECT RAISE(ABORT, 'Záznam dochádzky sa nedá zmazať pred uplynutím doby uchovávania.'); END;`,
];

db.exec('CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL)');
db.exec('PRAGMA foreign_keys = OFF'); // nutné pri prestavbe tabuliek (nedá sa meniť vo vnútri transakcie)
const current = db.prepare('SELECT MAX(v) AS v FROM schema_version').get().v || 0;
for (let i = current; i < MIGRATIONS.length; i++) {
  db.exec('BEGIN');
  try { db.exec(MIGRATIONS[i]); db.prepare('INSERT INTO schema_version (v) VALUES (?)').run(i + 1); db.exec('COMMIT'); }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
db.exec('PRAGMA foreign_keys = ON');
const fkErr = db.prepare('PRAGMA foreign_key_check').all();
if (fkErr.length) console.warn('[db] Porušené cudzie kľúče:', fkErr);

function audit(userId, action, detail = '', ip = '') {
  db.prepare('INSERT INTO audit (user_id, action, detail, ip) VALUES (?,?,?,?)').run(userId ?? null, action, String(detail).slice(0, 1000), ip);
}

const DEFAULT_SETTINGS = {
  municipality: 'Obec Ruskov',
  address: '[doplniť adresu obecného úradu]',
  phone: '[doplniť telefón]',
  email: '[doplniť e-mail]',
  ico: '[doplniť IČO]',
  office_hours: JSON.stringify({ 1: '7:30 – 15:30', 2: '7:30 – 15:30', 3: '7:30 – 17:00', 4: 'nestránkový deň', 5: '7:30 – 13:00' }),
  traffic_entries: JSON.stringify(['Vstup Západ', 'Vstup Východ', 'Vstup Juh']),
};
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?,?)').run(k, v);

function getSettings() {
  const out = {};
  for (const r of db.prepare('SELECT key, value FROM settings').all()) out[r.key] = r.value;
  return out;
}

// ---------- Ukážkové dáta (len pri prázdnej databáze) ----------
function demoPdf(title, lines) {
  const ascii = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[()\\]/g, '');
  const text = [`BT /F1 20 Tf 60 760 Td (${ascii(title)}) Tj ET`,
    ...lines.map((l, i) => `BT /F1 11 Tf 60 ${720 - i * 18} Td (${ascii(l)}) Tj ET`)].join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out);
}

function seedDemo() {
  if (db.prepare('SELECT COUNT(*) c FROM documents').get().c > 0) return;
  const docs = [
    ['Návrh rozpočtu obce na rok 2027', 'Rozpočet', 'Návrh rozpočtu zverejnený na pripomienkovanie.', '2026-11-20'],
    ['Záverečný účet obce za rok 2025', 'Rozpočet', 'Schválený záverečný účet vrátane audítorskej správy.', '2026-06-15'],
    ['VZN č. 3/2026 o miestnych daniach', 'VZN', 'Sadzby dane z nehnuteľností, za psa a za užívanie verejného priestranstva.', '2026-11-28'],
    ['VZN č. 2/2026 o nakladaní s odpadmi', 'VZN', 'Pravidlá triedeného zberu a zberného dvora.', '2026-09-10'],
    ['Zmluva o dielo – rekonštrukcia chodníka', 'Zmluvy', 'Zhotoviteľ vybraný vo verejnom obstarávaní.', '2026-10-02', 48900, 'Stavebná firma s.r.o. (ukážka)'],
    ['Zmluva o dodávke elektriny 2027', 'Zmluvy', 'Rámcová zmluva na verejné osvetlenie a budovy obce.', '2026-11-05', 21350, 'Energie a.s. (ukážka)'],
    ['Faktúra – údržba verejnej zelene 11/2026', 'Faktúry', '', '2026-11-30', 1240.5, 'Zelená údržba s.r.o. (ukážka)'],
    ['Faktúra – zimná údržba ciest', 'Faktúry', '', '2026-11-18', 860, 'Cestár s.r.o. (ukážka)'],
    ['Objednávka – kancelárske potreby', 'Objednávky', '', '2026-11-12', 312.4, 'Kancel s.r.o. (ukážka)'],
    ['Zápisnica zo zasadnutia OZ 11/2026', 'Zápisnice', 'Zápisnica a uznesenia obecného zastupiteľstva.', '2026-11-26'],
    ['Oznámenie o prerušení dodávky vody', 'Úradná tabuľa', 'Plánovaná odstávka v časti obce.', '2026-12-01'],
    ['Výzva na predkladanie žiadostí o dotácie 2027', 'Úradná tabuľa', 'Dotácie pre miestne spolky a kluby.', '2026-11-22'],
    ['Žiadosť o vydanie súpisného čísla', 'Tlačivá', 'Formulár na stiahnutie.', '2026-01-15'],
    ['Priznanie k dani za psa', 'Tlačivá', 'Formulár na stiahnutie.', '2026-01-15'],
    ['Interná smernica o ochrane osobných údajov', 'Tlačivá', 'Dostupné iba prihláseným občanom.', '2026-05-25', null, null, 'citizens'],
  ];
  const ins = db.prepare(`INSERT INTO documents (id,title,category,description,filename,stored_name,mime,size,sha256,visibility,amount_eur,counterparty,published_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const [title, cat, desc, date, amount = null, cp = null, vis = 'public'] of docs) {
    const buf = demoPdf(title, ['UKAZKOVY DOKUMENT - Obec Ruskov', `Kategoria: ${cat}`, `Zverejnene: ${date}`, desc || '']);
    const id = crypto.randomUUID(); const stored = `${id}.pdf`;
    fs.writeFileSync(path.join(cfg.uploadsDir, stored), buf, { mode: 0o640 });
    const fname = title.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '.pdf';
    ins.run(id, title, cat, desc, fname, stored, 'application/pdf', buf.length, crypto.createHash('sha256').update(buf).digest('hex'), vis, amount, cp, `${date} 09:00:00`);
  }
  const news = [
    ['Zimná údržba miestnych komunikácií', 'Harmonogram odhŕňania snehu a kontakt na dispečing zimnej údržby nájdete na úradnej tabuli.', 'Oznam'],
    ['Spúšťame nový web a občianske konto', 'Po registrácii môžete sledovať dokumenty, dostávať upozornenia a v budúcnosti podávať žiadosti online.', 'Digitalizácia'],
    ['Pilotné meranie dopravy na vstupoch do obce', 'Kamery na vstupoch počítajú vozidlá anonymne – bez ukladania evidenčných čísel či tvárí.', 'Doprava'],
  ];
  news.forEach(([t, b, tag], i) => db.prepare("INSERT INTO news (title, body, tag, published_at) VALUES (?,?,?, datetime('now', ?))").run(t, b, tag, `-${i * 4} days`));
  const cams = [['Námestie', 'Centrum obce', 1, 0, null], ['Vstup Západ', 'Hlavná cesta – západ', 1, 1, 'Vstup Západ'],
    ['Vstup Východ', 'Hlavná cesta – východ', 1, 1, 'Vstup Východ'], ['Vstup Juh', 'Miestna komunikácia – juh', 0, 1, 'Vstup Juh']];
  for (const c of cams) db.prepare('INSERT INTO cameras (name, location, is_public, counts_traffic, entry) VALUES (?,?,?,?,?)').run(...c);
  // 30 dní hodinových súčtov s realistickým denným profilom
  const insT = db.prepare('INSERT OR REPLACE INTO traffic (entry, hour, cars, trucks) VALUES (?,?,?,?)');
  const profile = [2, 1, 1, 1, 2, 6, 14, 22, 18, 12, 11, 12, 13, 12, 14, 18, 22, 20, 14, 10, 7, 5, 3, 2];
  const base = { 'Vstup Západ': 1.0, 'Vstup Východ': 0.75, 'Vstup Juh': 0.3 };
  db.exec('BEGIN');
  for (let d = 30; d >= 0; d--) {
    const day = new Date(Date.now() - d * 864e5);
    const weekend = [0, 6].includes(day.getDay()) ? 0.65 : 1;
    for (let h = 0; h < 24; h++) {
      if (d === 0 && h > new Date().getHours()) break;
      const key = `${day.toISOString().slice(0, 10)} ${String(h).padStart(2, '0')}`;
      for (const [e, f] of Object.entries(base)) {
        const cars = Math.round(profile[h] * 9 * f * weekend * (0.85 + Math.random() * 0.3));
        insT.run(e, key, cars, Math.round(cars * (0.06 + Math.random() * 0.05)));
      }
    }
  }
  db.exec('COMMIT');
}


// ---------- Oddelenia úradu (štruktúra – vytvorí sa vždy, admin ich môže upraviť v DB) ----------
const DEPARTMENTS = [
  { slug: 'vedenie-obce', name: 'Vedenie obce', icon: 'users', doc_category: null, sort: 0, on_home: 0,
    description: 'Starosta, zástupca starostu a hlavný kontrolór obce.', agenda: ['Stretnutie so starostom', 'Sťažnosti a petície', 'Kontrolná činnosť obce'] },
  { slug: 'matrika', name: 'Matrika a evidencia obyvateľov', icon: 'book', doc_category: 'Tlačivá', sort: 1,
    description: 'Matričné udalosti, matričné doklady, osvedčovanie podpisov a listín a evidencia trvalého pobytu.',
    agenda: ['Osvedčenie podpisu a listiny (legalizácia, vidimácia)', 'Duplikáty rodných, sobášnych a úmrtných listov', 'Uzavretie manželstva', 'Prihlásenie a odhlásenie trvalého pobytu', 'Potvrdenie o pobyte'] },
  { slug: 'stavebny-urad', name: 'Stavebný úrad a územný rozvoj', icon: 'home', doc_category: 'Úradná tabuľa', sort: 2,
    description: 'Konzultácie stavebných zámerov, súpisné čísla, vyjadrenia obce k stavbám a územný plán. Žiadosti podľa Stavebného zákona (č. 25/2025 Z. z.) sa podávajú elektronicky cez Portál výstavby – s podkladmi vám radi pomôžeme.',
    agenda: ['Konzultácia stavebného zámeru pred podaním žiadosti', 'Pridelenie súpisného a orientačného čísla', 'Vyjadrenie obce k stavbe a napojeniu na siete', 'Nahliadnutie do územného plánu obce', 'Povolenie výrubu drevín'] },
  { slug: 'dane-majetok', name: 'Správa daní a majetku', icon: 'coin', doc_category: 'VZN', sort: 3,
    description: 'Miestne dane a poplatok za komunálny odpad, platby, úľavy, prenájom a správa obecného majetku.',
    agenda: ['Daň z nehnuteľností – priznanie, čiastkové priznanie', 'Daň za psa a za užívanie verejného priestranstva', 'Poplatok za komunálny odpad, úľavy a zmeny', 'Platby v hotovosti a kartou', 'Prenájom sály, priestorov a pozemkov obce'] },
  { slug: 'socialna-starostlivost', name: 'Sociálna starostlivosť', icon: 'user', doc_category: null, sort: 4, on_home: 0,
    description: 'Opatrovateľská služba a sociálna agenda obce.', agenda: ['Opatrovateľská služba', 'Sociálna pomoc a poradenstvo'] },
  { slug: 'skolska-jedalen', name: 'Školská jedáleň', icon: 'grid', doc_category: null, sort: 5, on_home: 0,
    description: 'Stravovanie detí, žiakov a dôchodcov.', agenda: ['Prihlásenie a odhlásenie stravy', 'Platby za stravu'] },
  { slug: 'prevadzka-udrzba', name: 'Prevádzka a údržba obce', icon: 'wrench', doc_category: null, sort: 6, on_home: 0,
    description: 'Údržba obce, verejné priestranstvá, športový areál, aktivačné práce a dom smútku.', agenda: ['Údržba verejných priestranstiev', 'Športový areál', 'Dom smútku'] },
];
// Iba do prázdnej databázy: oddelenia potom spravuje admin a zmazané oddelenie sa pri reštarte nesmie vrátiť.
if (!db.prepare('SELECT 1 FROM departments LIMIT 1').get()) {
  for (const d of DEPARTMENTS) {
    db.prepare('INSERT OR IGNORE INTO departments (slug, name, description, agenda, icon, doc_category, sort, on_home) VALUES (?,?,?,?,?,?,?,?)')
      .run(d.slug, d.name, d.description, JSON.stringify(d.agenda), d.icon, d.doc_category, d.sort, d.on_home ?? 1);
  }
}

// Ukážkoví zamestnanci + služby (iba pri SEED_DEMO a ak ešte žiadne služby nie sú)
async function seedBookingDemo(hashPassword) {
  if (db.prepare('SELECT COUNT(*) c FROM services').get().c > 0) return null;
  const dep = (slug) => db.prepare('SELECT id FROM departments WHERE slug = ?').get(slug).id;
  const pw = 'Zamestnanec-2026!';
  const hash = await hashPassword(pw);
  // [e-mail, meno, [[oddelenie, pozícia], …], pracovný čas]; Tomáš Varga pracuje na dvoch oddeleniach
  const staff = [
    ['matrika@ruskov.local', 'Jana Nováková (ukážka)', [['matrika', 'matrikárka']], [[1, 450, 900], [2, 450, 900], [3, 450, 1020], [5, 450, 780]]],
    ['stavebny@ruskov.local', 'Ing. Peter Horváth (ukážka)', [['stavebny-urad', 'referent stavebného úradu']], [[1, 480, 900], [3, 480, 1020], [5, 480, 720]]],
    ['dane@ruskov.local', 'Mária Kováčová (ukážka)', [['dane-majetok', 'referentka daní a poplatkov']], [[1, 450, 900], [2, 450, 900], [3, 450, 1020], [5, 450, 780]]],
    ['majetok@ruskov.local', 'Tomáš Varga (ukážka)', [['dane-majetok', 'správa majetku obce'], ['stavebny-urad', 'referent pre územný plán']], [[2, 480, 900], [3, 480, 1020]]],
  ];
  const ids = {};
  for (const [email, name, depts, hours] of staff) {
    const r = db.prepare("INSERT OR IGNORE INTO users (email, name, pass_hash, role, consent_version, consent_at, email_verified_at) VALUES (?,?,?,'employee',?, datetime('now'), datetime('now'))")
      .run(email, name, hash, cfg.consentVersion);
    const id = r.changes ? Number(r.lastInsertRowid) : db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;
    ids[email] = id;
    for (const [slug, title] of depts) db.prepare('INSERT OR IGNORE INTO user_departments (user_id, department_id, title) VALUES (?,?,?)').run(id, dep(slug), title);
    db.prepare('DELETE FROM work_hours WHERE user_id = ?').run(id);
    for (const [wd, s, e] of hours) db.prepare('INSERT INTO work_hours (user_id, weekday, start_min, end_min) VALUES (?,?,?,?)').run(id, wd, s, e);
  }
  const services = [
    ['matrika', 'Osvedčenie podpisu (legalizácia)', 10, 0, 'Platný doklad totožnosti. Listinu podpíšete až pred zamestnancom.', 'Správny poplatok za každý podpis', ['matrika@ruskov.local'], ['počet podpisov', 5, 20]],
    ['matrika', 'Osvedčenie listiny (vidimácia)', 15, 5, 'Originál listiny a jej kópia.', 'Správny poplatok za každú stranu', ['matrika@ruskov.local'], ['počet strán A4', 7, 30]],
    ['matrika', 'Prihlásenie na trvalý pobyt', 20, 5, 'Občiansky preukaz, doklad o vlastníctve alebo súhlas vlastníka nehnuteľnosti.', 'Správny poplatok', ['matrika@ruskov.local']],
    ['matrika', 'Duplikát matričného dokladu', 15, 0, 'Doklad totožnosti; pri inej osobe aj splnomocnenie.', 'Správny poplatok', ['matrika@ruskov.local']],
    ['matrika', 'Konzultácia k uzavretiu manželstva', 45, 15, 'Doklady oboch snúbencov (OP, rodné listy).', '', ['matrika@ruskov.local']],
    ['stavebny-urad', 'Konzultácia stavebného zámeru', 30, 10, 'Situácia, projekt alebo náčrt zámeru, list vlastníctva.', 'Bezplatne', ['stavebny@ruskov.local']],
    ['stavebny-urad', 'Pridelenie súpisného čísla', 15, 5, 'Vyplnená žiadosť, geometrický plán, kolaudačné osvedčenie.', '', ['stavebny@ruskov.local']],
    ['stavebny-urad', 'Vyjadrenie obce k stavbe', 20, 5, 'Projektová dokumentácia alebo jej časť.', '', ['stavebny@ruskov.local']],
    ['stavebny-urad', 'Nahliadnutie do územného plánu', 30, 0, 'Číslo parcely, o ktorú máte záujem.', 'Bezplatne', ['stavebny@ruskov.local', 'majetok@ruskov.local']],
    ['dane-majetok', 'Pomoc s priznaním k dani z nehnuteľností', 20, 5, 'List vlastníctva, údaje o výmere a účele stavby.', 'Bezplatne', ['dane@ruskov.local']],
    ['dane-majetok', 'Platba dane alebo poplatku', 10, 0, 'Rozhodnutie alebo variabilný symbol.', 'Hotovosť alebo karta', ['dane@ruskov.local', 'majetok@ruskov.local']],
    ['dane-majetok', 'Poplatok za odpad – zmena, úľava', 15, 0, 'Doklady preukazujúce nárok na úľavu (napr. potvrdenie o štúdiu).', '', ['dane@ruskov.local']],
    ['dane-majetok', 'Prenájom sály alebo priestorov obce', 20, 0, 'Termín akcie a predpokladaný počet ľudí.', 'Podľa cenníka obce', ['majetok@ruskov.local']],
    ['dane-majetok', 'Záber verejného priestranstva', 20, 5, 'Situácia záberu, časový rozsah.', 'Daň za užívanie verejného priestranstva', ['majetok@ruskov.local']],
  ];
  for (const [slug, name, dur, buf, req, price, who, qty] of services) {
    const r = db.prepare('INSERT INTO services (department_id, name, duration_min, buffer_min, requirements, price_note, qty_enabled, qty_label, per_unit_min, max_qty) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(dep(slug), name, dur, buf, req, price, qty ? 1 : 0, qty?.[0] || '', qty?.[1] || 0, qty?.[2] || 1);
    for (const e of who) db.prepare('INSERT INTO service_staff (service_id, user_id) VALUES (?,?)').run(Number(r.lastInsertRowid), ids[e]);
  }
  for (const [date, reason] of [['2026-12-24', 'Štedrý deň'], ['2026-12-25', 'Prvý sviatok vianočný'], ['2026-12-26', 'Druhý sviatok vianočný'], ['2027-01-01', 'Deň vzniku SR'], ['2027-01-06', 'Zjavenie Pána']])
    db.prepare('INSERT OR IGNORE INTO closures (date, reason) VALUES (?,?)').run(date, reason);
  for (const [email, name, role, title] of [['starosta@ruskov.local', 'Ján Starostlivý (ukážka)', 'mayor', 'starosta obce'],
    ['poslanec1@ruskov.local', 'Eva Poslancová (ukážka)', 'deputy', 'poslankyňa OZ'], ['poslanec2@ruskov.local', 'Martin Zastupiteľ (ukážka)', 'deputy', 'poslanec OZ']]) {
    db.prepare("INSERT OR IGNORE INTO users (email, name, pass_hash, role, title, consent_version, consent_at, email_verified_at) VALUES (?,?,?,?,?,?, datetime('now'), datetime('now'))").run(email, name, hash, role, title, cfg.consentVersion);
    ids[email] = db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;
  }
  return { password: pw, emails: Object.keys(ids) };
}

// Ukážkové váženia odpadu (iba pri SEED_DEMO a ak ešte žiadne nie sú): 140 nádob od 1. 1. 2025 po dnešok,
// deterministický generátor, aby čísla vyšli pri každej inštalácii rovnako. Nádoba RU-0042 patrí ukážkovému občanovi.
async function seedWasteDemo(hashPassword) {
  if (db.prepare('SELECT COUNT(*) c FROM waste_weighings').get().c > 0) return null;
  const pw = 'Obcan-2026!'; const email = 'obcan@ruskov.local';
  db.prepare("INSERT OR IGNORE INTO users (email, name, pass_hash, role, consent_version, consent_at, email_verified_at) VALUES (?,?,?,'citizen',?, datetime('now'), datetime('now'))")
    .run(email, 'Ján Ukážkový (ukážka)', await hashPassword(pw), cfg.consentVersion);
  const citizenId = db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;
  let seed = 20260101; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const codes = Array.from({ length: 140 }, (_, i) => `RU-${String(i + 1).padStart(4, '0')}`);
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = iso(new Date());
  // [druh, prvý zber, krok v dňoch, podiel nádob, min kg, max kg, iba mesiace]
  const plan = [
    ['komunalny', '2025-01-07', 14, 0.92, 9, 38],
    ['bio', '2025-04-03', 7, 0.6, 4, 21, [4, 5, 6, 7, 8, 9, 10, 11]],
    ['plast', '2025-01-15', 28, 0.85, 2, 9],
    ['papier', '2025-01-22', 28, 0.8, 2, 8],
    ['sklo', '2025-02-12', 84, 0.7, 4, 14],
  ];
  db.exec('BEGIN');
  try {
    const imp = Number(db.prepare("INSERT INTO waste_imports (source, filename) VALUES ('demo', 'ukážkové údaje')").run().lastInsertRowid);
    const ownerId = demoOwnerId(citizenId);
    const bin = db.prepare('INSERT OR IGNORE INTO waste_bins (code, owner_id) VALUES (?,?)');
    for (const c of codes) bin.run(c, c === 'RU-0042' ? ownerId : null);
    const ins = db.prepare('INSERT OR IGNORE INTO waste_weighings (bin_code, collected_on, waste_type, weight_kg, import_id) VALUES (?,?,?,?,?)');
    let rows = 0;
    for (const [type, start, step, share, min, max, months] of plan) {
      for (let d = new Date(start + 'T12:00:00'); iso(d) <= today; d.setDate(d.getDate() + step)) {
        if (months && !months.includes(d.getMonth() + 1)) continue;
        const winter = [12, 1, 2].includes(d.getMonth() + 1) && type === 'komunalny' ? 1.25 : 1; // v zime viac popola
        for (const c of codes) {
          if (c !== 'RU-0042' && rnd() > share) continue;
          ins.run(c, iso(d), type, Math.round((min + rnd() * (max - min)) * winter * 10) / 10, imp); rows++;
        }
      }
    }
    db.prepare('UPDATE waste_imports SET rows_new = ? WHERE id = ?').run(rows, imp);
    db.exec('COMMIT');
    return { email, password: pw, rows };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Ukážkové ceny, veľkosti nádob a zaplatené sumy (iba pri SEED_DEMO a ak ešte žiadne ceny nie sú).
// Samostatne od vážení, aby sa doplnili aj do databázy, ktorá už ukážkové váženia má.
function seedWasteFeesDemo() {
  if (db.prepare('SELECT COUNT(*) c FROM waste_prices').get().c > 0) return false;
  const years = db.prepare("SELECT DISTINCT CAST(substr(collected_on, 1, 4) AS INTEGER) y FROM waste_weighings").all().map((r) => r.y);
  if (!years.length) return false;
  const e4 = (eur) => Math.round(eur * 10000);
  const prices = { handling_110: 1.1, handling_120: 1.2, handling_240: 2.0, handling_1100: 8.5, chip: 3.0, per_kg: 0.03 };
  db.exec('BEGIN');
  try {
    const p = db.prepare('INSERT INTO waste_prices (year, item, price_e4) VALUES (?,?,?)');
    for (const y of years) for (const [item, eur] of Object.entries(prices)) p.run(y, item, e4(y < 2026 ? eur * 0.95 : eur));
    // veľkosti: väčšina 120 L, časť 240 L, každá dvadsiata 1100 L (bytovky)
    const bins = db.prepare('SELECT code FROM waste_bins WHERE size_l IS NULL ORDER BY code').all();
    const size = db.prepare('UPDATE waste_bins SET size_l = ? WHERE code = ?');
    bins.forEach((b, i) => size.run(i % 20 === 19 ? 1100 : i % 3 === 2 ? 240 : 120, b.code));
    // ukážkový občan má dve nádoby a za tento rok zaplatený preddavok
    const cit = db.prepare("SELECT id FROM users WHERE email = 'obcan@ruskov.local'").get();
    if (cit) {
      db.prepare('UPDATE waste_bins SET size_l = 120 WHERE code = ?').run('RU-0042');
      const ownerId = demoOwnerId(cit.id);
      db.prepare('UPDATE waste_bins SET owner_id = ?, size_l = 240 WHERE code = ? AND owner_id IS NULL').run(ownerId, 'RU-0043');
      const pay = db.prepare('INSERT OR IGNORE INTO waste_payments (owner_id, year, paid_cents) VALUES (?,?,?)');
      for (const y of years) pay.run(ownerId, y, y === Math.max(...years) ? 9000 : 15000);
    }
    db.exec('COMMIT');
    return true;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Ukážkový majiteľ nádob (Ruskov 42) spárovaný s ukážkovým občanom; vytvorí sa iba raz.
function demoOwnerId(citizenId) {
  const linked = db.prepare('SELECT owner_id FROM waste_owner_accounts WHERE user_id = ?').get(citizenId);
  if (linked) return linked.owner_id;
  const id = Number(db.prepare("INSERT INTO waste_owners (first_name, last_name, house_no, street) VALUES ('Ján', 'Ukážkový', '42', 'Hlavná')").run().lastInsertRowid);
  db.prepare('INSERT INTO waste_owner_accounts (owner_id, user_id) VALUES (?,?)').run(id, citizenId);
  return id;
}

// Ukážkové čísla čipov DEMO-0001 … pre ukážkové nádoby (iba pri SEED_DEMO, doplní iba chýbajúce).
function seedWasteChipsDemo() {
  const bins = db.prepare("SELECT code FROM waste_bins WHERE chip_no IS NULL AND code GLOB 'RU-[0-9][0-9][0-9][0-9]'").all();
  const set = db.prepare('UPDATE OR IGNORE waste_bins SET chip_no = ? WHERE code = ?');
  db.exec('BEGIN');
  try { for (const b of bins) set.run(`DEMO-${b.code.slice(3)}`, b.code); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  return bins.length;
}

// Ukážkové kontakty na zamestnancov (vymyslené mená, bez fotiek; iba pri SEED_DEMO a iba ak ešte žiadne kontakty nie sú).
function seedContactsDemo() {
  if (db.prepare('SELECT 1 FROM staff_contacts LIMIT 1').get()) return 0;
  const dep = (slug) => db.prepare('SELECT id FROM departments WHERE slug = ?').get(slug)?.id;
  const contacts = [
    ['', 'Jana', 'Nováková (ukážka)', 'matrikárka', '+421 55 000 00 01', '', 'matrika@ruskov.local', ['matrika'], 1],
    ['Ing.', 'Peter', 'Horváth (ukážka)', 'referent stavebného úradu', '+421 55 000 00 02', '', 'stavebny@ruskov.local', ['stavebny-urad'], 2],
    ['', 'Mária', 'Kováčová (ukážka)', 'referentka daní a poplatkov', '+421 55 000 00 03', '', 'dane@ruskov.local', ['dane-majetok'], 3],
    ['', 'Tomáš', 'Varga (ukážka)', 'správa majetku obce', '+421 55 000 00 04', '+421 900 000 004', 'majetok@ruskov.local', ['dane-majetok', 'stavebny-urad'], 4],
  ];
  const ins = db.prepare('INSERT INTO staff_contacts (degree, first_name, last_name, position, phone, mobile, email, sort) VALUES (?,?,?,?,?,?,?,?)');
  const link = db.prepare('INSERT OR IGNORE INTO staff_contact_departments (contact_id, department_id) VALUES (?,?)');
  db.exec('BEGIN');
  try {
    for (const [degree, first, last, position, phone, mobile, email, depts, sort] of contacts) {
      const id = Number(ins.run(degree, first, last, position, phone, mobile, email, sort).lastInsertRowid);
      for (const slug of depts) if (dep(slug)) link.run(id, dep(slug));
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return contacts.length;
}

module.exports = { db, audit, getSettings, seedDemo, seedBookingDemo, seedWasteDemo, seedWasteFeesDemo, seedWasteChipsDemo, seedContactsDemo };
