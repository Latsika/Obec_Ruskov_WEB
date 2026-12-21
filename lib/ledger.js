'use strict';
/*
 * Nemenný register záznamov Zastupiteľstva (append-only, reťazec hashov).
 *
 * Každý záznam obsahuje SHA-256 predchádzajúceho záznamu. Kto by zmazal alebo prepísal čo i len jeden
 * záznam, rozbije všetky nasledujúce – overenie to okamžite ukáže.
 *  - Databázové triggery zakazujú UPDATE a DELETE registra aj mazanie podnetov, bodov programu a správ.
 *  - Pri vzniku obsahu sa do registra uloží odtlačok jeho textu; overenie porovná odtlačok s aktuálnym textom.
 *  - „Kotvy“: posledný hash sa ukladá do každej zálohy (12 mesiacov dozadu) a zverejňuje sa na stránke podnetov.
 *    Prepísanie celej histórie (vrátane triggerov) priamo v databáze by nesedelo s kotvami v zálohách.
 * Osobné údaje do registra nepatria: obsahuje iba odtlačky, mená konajúcich funkcionárov a stručný popis.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const GENESIS = '0'.repeat(64);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// Odtlačky obsahu – rovnaký vzorec pri zápise aj pri overovaní
const contentHash = {
  message: (r) => sha(`${r.thread_id}|${r.body}|${r.file_id || ''}|${r.created_at}`),
  podnet: (r) => sha(`${r.code}|${r.category}|${r.subject}|${r.body}|${r.location}|${r.file_id || ''}|${r.created_at}`),
  item: (r) => sha(`${r.meeting_id}|${r.title}|${r.description}|${r.proposer_name}|${r.created_at}`),
  thread: (r) => sha(`${r.title}|${r.category}|${r.created_at}`),
  meeting: (r) => sha(`${r.title}|${r.starts_at}|${r.place}|${r.agenda}|${r.created_at}`),
  state: (status, reason = '') => sha(`${status}|${reason}`),
};

function entryHash(e) {
  return sha([e.prev_hash, e.seq, e.ts, e.actor_id ?? '', e.actor_name, e.action, e.entity, e.entity_id, e.summary, e.data_hash].join('|'));
}

/**
 * The same append-only hash chain can run over another table with identical columns and triggers
 * (e.g. attendance_ledger, which council members must not see). Content checks in verify() are council-specific.
 */
function create(db, table = 'council_ledger') {
  if (!/^[a-z_]+$/.test(table)) throw new Error('Invalid ledger table name.');
  const head = () => db.prepare(`SELECT seq, hash, ts FROM ${table} ORDER BY seq DESC LIMIT 1`).get() || { seq: 0, hash: GENESIS, ts: null };

  /** Zapíše záznam. Volania sú synchrónne – medzi čítaním posledného hashu a zápisom nič iné nebeží. */
  function append({ actor, action, entity, entityId, summary, dataHash }) {
    const h = head();
    const e = {
      seq: h.seq + 1, ts: new Date().toISOString(), actor_id: actor?.id ?? null,
      actor_name: actor?.name || 'systém', action, entity, entity_id: String(entityId),
      summary: String(summary).slice(0, 300), data_hash: dataHash || sha(''), prev_hash: h.hash,
    };
    e.hash = entryHash(e);
    db.prepare(`INSERT INTO ${table} (seq, ts, actor_id, actor_name, action, entity, entity_id, summary, data_hash, prev_hash, hash)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(e.seq, e.ts, e.actor_id, e.actor_name, e.action, e.entity, e.entity_id, e.summary, e.data_hash, e.prev_hash, e.hash);
    return e;
  }

  /** Prvé spustenie po aktualizácii: existujúci obsah Zastupiteľstva sa zapíše do registra (import). */
  function importExisting() {
    if (head().seq > 0) return 0;
    let n = 0;
    for (const t of db.prepare('SELECT * FROM council_threads ORDER BY id').all()) { append({ action: 'import.thread', entity: 'thread', entityId: t.id, summary: `Import témy: ${t.title}`, dataHash: contentHash.thread(t) }); n++; }
    for (const m of db.prepare('SELECT * FROM council_messages ORDER BY id').all()) { append({ action: 'import.message', entity: 'message', entityId: m.id, summary: `Import správy v téme #${m.thread_id}`, dataHash: contentHash.message(m) }); n++; }
    for (const m of db.prepare('SELECT * FROM meetings ORDER BY id').all()) { append({ action: 'import.meeting', entity: 'meeting', entityId: m.id, summary: `Import zasadnutia: ${m.title} ${m.starts_at}`, dataHash: contentHash.meeting(m) }); n++; }
    return n;
  }

  /**
   * Overenie: (1) reťazec hashov, (2) súvislé poradie, (3) obsah vs. odtlačky, (4) žiadny obsah mimo registra,
   * (5) aktuálny stav = posledný zapísaný stav, (6) zhoda s kotvami v zálohách.
   */
  /** Chain only: continuous order, each entry linked to the previous one, no entry changed. */
  function verifyChain() {
    const problems = [];
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY seq`).all();
    let prev = GENESIS;
    rows.forEach((e, i) => {
      if (e.seq !== i + 1) problems.push(`Chýba záznam č. ${i + 1} (poradie preskakuje na ${e.seq}).`);
      if (e.prev_hash !== prev) problems.push(`Záznam č. ${e.seq} nenadväzuje na predchádzajúci.`);
      if (entryHash(e) !== e.hash) problems.push(`Záznam č. ${e.seq} bol zmenený.`);
      prev = e.hash;
    });
    return { rows, problems };
  }

  function verify(backupsDir) {
    const { rows, problems } = verifyChain();
    const created = (entity) => new Map(rows.filter((e) => e.entity === entity && /\.(create|import\.\w+)$|^import\./.test(e.action)).map((e) => [e.entity_id, e]));
    const check = (entity, table, label, hashFn) => {
      const map = created(entity);
      const ids = new Set();
      for (const r of db.prepare(`SELECT * FROM ${table}`).all()) {
        ids.add(String(r.id));
        const e = map.get(String(r.id));
        if (!e) problems.push(`${label} #${r.id} nie je v registri (vložený mimo aplikácie).`);
        else if (e.data_hash !== hashFn(r)) problems.push(`${label} #${r.id}: text sa líši od zapísaného odtlačku.`);
      }
      for (const id of map.keys()) if (!ids.has(id)) problems.push(`${label} #${id} je v registri, ale v databáze chýba (zmazaný).`);
    };
    check('message', 'council_messages', 'Správa', contentHash.message);
    check('podnet', 'podnety', 'Podnet', contentHash.podnet);
    check('item', 'meeting_items', 'Bod programu', contentHash.item);
    check('thread', 'council_threads', 'Téma', contentHash.thread);
    check('meeting', 'meetings', 'Zasadnutie', contentHash.meeting);
    // stav podnetov a bodov programu = posledný stav v registri
    const lastState = (entity, id) => [...rows].reverse().find((e) => e.entity === entity && e.entity_id === String(id) && /\.(status|create)$/.test(e.action));
    for (const p of db.prepare('SELECT id, status, status_reason FROM podnety').all()) {
      const e = lastState('podnet', p.id);
      if (e && e.action.endsWith('.status') && e.data_hash !== contentHash.state(p.status, p.status_reason)) problems.push(`Podnet #${p.id}: stav bol zmenený mimo aplikácie.`);
      if (e && e.action.endsWith('.create') && p.status !== 'prijaty') problems.push(`Podnet #${p.id}: stav bol zmenený mimo aplikácie.`);
    }
    for (const it of db.prepare('SELECT id, status, status_reason FROM meeting_items').all()) {
      const e = lastState('item', it.id);
      if (e && e.action.endsWith('.status') && e.data_hash !== contentHash.state(it.status, it.status_reason)) problems.push(`Bod programu #${it.id}: stav bol zmenený mimo aplikácie.`);
    }
    // stiahnuté správy: musí existovať záznam o stiahnutí
    for (const m of db.prepare('SELECT id FROM council_messages WHERE deleted_at IS NOT NULL').all()) {
      if (!rows.some((e) => e.entity === 'message' && e.entity_id === String(m.id) && e.action === 'message.withdraw')) problems.push(`Správa #${m.id} je skrytá bez záznamu o stiahnutí.`);
    }
    // kotvy v zálohách
    let anchors = 0;
    if (backupsDir && fs.existsSync(backupsDir)) {
      for (const d of fs.readdirSync(backupsDir)) {
        try {
          const m = JSON.parse(fs.readFileSync(path.join(backupsDir, d, 'manifest.json'), 'utf8'));
          if (!m.ledgerHead || !m.ledgerHead.seq) continue;
          anchors++;
          const e = rows[m.ledgerHead.seq - 1];
          if (!e) problems.push(`Záloha ${d} obsahuje záznamy až po č. ${m.ledgerHead.seq}, v databáze ich je iba ${rows.length} – záznamy chýbajú (zmazanie alebo obnova zo staršej zálohy).`);
          else if (e.hash !== m.ledgerHead.hash) problems.push(`Nesúhlasí so zálohou ${d}: záznam č. ${m.ledgerHead.seq} mal iný odtlačok – história bola prepísaná.`);
        } catch { /* záloha bez manifestu */ }
      }
    }
    const triggers = db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type = 'trigger' AND name IN ('ledger_no_update','ledger_no_delete','podnety_no_delete','items_no_delete','cmsg_no_delete','cthread_no_delete')").get().c;
    if (triggers < 6) problems.push('Databázové poistky proti mazaniu boli odstránené.');
    return { ok: problems.length === 0, entries: rows.length, head: rows.length ? { seq: rows.at(-1).seq, hash: rows.at(-1).hash, ts: rows.at(-1).ts } : null, anchors, problems };
  }

  return { append, head, verify, verifyChain, importExisting };
}

module.exports = { create, contentHash, sha, GENESIS };
