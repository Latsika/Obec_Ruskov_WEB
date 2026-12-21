'use strict';
/*
 * Živý rad na prepážke + upozornenia na meškanie.
 *
 * Zamestnanec označí reálny PRÍCHOD (začiatok vybavovania) a ODCHOD občana. Z toho systém priebežne
 * (pri každej zmene aj každú minútu) prepočíta odhadovaný začiatok ďalších termínov toho istého
 * zamestnanca v daný deň:
 *     kurzor = koniec práve vybavovaného (min. „teraz“), alebo „teraz“
 *     odhad(termín) = max(plánovaný začiatok, kurzor);  kurzor = odhad + dĺžka služby
 * Ak sa odhad posunie o ≥ NOTIFY_MIN minút, občan dostane push notifikáciu (a záznam v účte),
 * že nemusí prísť v pôvodnom čase. Pri ďalšej zmene o ≥ NOTIFY_STEP minút dostane aktualizáciu.
 * Telefonicky objednaných (bez konta) zamestnancovi zvýrazní na zavolanie.
 */
const webpush = require('./webpush');
const { nowLocal, hhmm, addDays } = require('./time');

const NOTIFY_MIN = Number(process.env.DELAY_NOTIFY_MIN) || 10;   // od akého meškania upozorniť
const NOTIFY_STEP = Number(process.env.DELAY_NOTIFY_STEP) || 10; // o koľko sa musí zmeniť, aby išla ďalšia správa

module.exports = function register({ route, need, json, HttpError, readJson, db, audit, sec, getSettings }) {
  const q = (sql) => db.prepare(sql);

  // ---------------------------------------------------------- VAPID kľúče (vytvoria sa raz, sú v DB → aj v zálohách)
  let keys = (() => {
    const row = q("SELECT value FROM settings WHERE key = 'vapid'").get();
    if (row) return JSON.parse(row.value);
    const k = webpush.generateVapidKeys();
    q("INSERT INTO settings (key, value) VALUES ('vapid', ?)").run(JSON.stringify(k));
    return k;
  })();
  const subject = () => {
    const e = process.env.VAPID_SUBJECT || getSettings().email;
    return /^mailto:|^https:/.test(e || '') ? e : sec.EMAIL_RE.test(e || '') ? 'mailto:' + e : 'mailto:admin@ruskov.local';
  };

  // ---------------------------------------------------------- odoslanie upozornenia (push + záznam v účte)
  async function notify(userId, bookingId, title, body, { url = '/ucet#terminy', topic } = {}) {
    if (!userId) return { sent: 0 };
    const r = q('INSERT INTO notifications (user_id, booking_id, title, body, url) VALUES (?,?,?,?,?)').run(userId, bookingId, title, body, url);
    const subs = q('SELECT * FROM push_subscriptions WHERE user_id = ?').all(userId);
    let sent = 0;
    await Promise.all(subs.map(async (s) => {
      const res = await webpush.send(s, { title, body, url, tag: topic || 'ruskov' }, keys, subject(), { topic });
      if (res.ok) { sent++; q("UPDATE push_subscriptions SET last_ok_at = datetime('now') WHERE id = ?").run(s.id); }
      else if (res.gone) q('DELETE FROM push_subscriptions WHERE id = ?').run(s.id);
      else console.warn('[push] nedoručené:', res.status || res.error);
    }));
    if (sent) q('UPDATE notifications SET pushed = 1 WHERE id = ?').run(Number(r.lastInsertRowid));
    return { sent, subscriptions: subs.length };
  }

  // ---------------------------------------------------------- prepočet radu
  function recalc(employeeId, date) {
    if (!employeeId) return;
    const now = nowLocal();
    if (date && date !== now.date) return; // meškanie riešime iba v aktuálny deň
    const rows = q(`SELECT b.id, b.code, b.citizen_id, b.guest_name, b.start_min, b.arrived_min, b.left_min, b.notified_delay, (b.end_min - b.start_min) duration_min, s.name service
      FROM bookings b JOIN services s ON s.id = b.service_id
      WHERE b.employee_id = ? AND b.date = ? AND b.status = 'booked' ORDER BY b.start_min`).all(employeeId, now.date);
    const busy = rows.find((r) => r.arrived_min != null && r.left_min == null);
    let cursor = busy ? Math.max(busy.arrived_min + busy.duration_min, now.min) : now.min;
    const tasks = [];
    for (const r of rows) {
      if (r.arrived_min != null) continue;
      const est = Math.max(r.start_min, cursor);
      cursor = est + r.duration_min;
      const delay = est - r.start_min;
      q('UPDATE bookings SET est_start_min = ? WHERE id = ?').run(est, r.id);
      const grew = delay >= NOTIFY_MIN && delay - r.notified_delay >= NOTIFY_STEP;
      const shrank = r.notified_delay >= NOTIFY_MIN && r.notified_delay - delay >= NOTIFY_STEP;
      if (!grew && !shrank) continue;
      q('UPDATE bookings SET notified_delay = ? WHERE id = ?').run(delay, r.id);
      if (!r.citizen_id) continue; // telefonická objednávka – zamestnanec vidí výzvu „zavolať“
      const title = grew ? `Termín o ${hhmm(r.start_min)} sa posúva` : 'Meškanie sa skrátilo';
      const body = grew
        ? `Vybavovanie pred vami sa predĺžilo. Na „${r.service}“ stačí prísť približne o ${hhmm(est)} (o ${delay} min neskôr). Ak sa situácia zmení, dáme vám vedieť.`
        : delay <= 0 ? `Úrad už stíha. Príďte, prosím, v pôvodnom čase ${hhmm(r.start_min)} („${r.service}“).`
          : `Očakávaný začiatok vášho termínu „${r.service}“ je teraz približne ${hhmm(est)} (pôvodne ${hhmm(r.start_min)}).`;
      tasks.push(notify(r.citizen_id, r.id, title, body, { topic: r.code }));
      audit(null, 'queue.delay_notice', `${r.code} delay=${delay}`);
    }
    return Promise.all(tasks);
  }
  function recalcAllToday() {
    const today = nowLocal().date;
    for (const r of q("SELECT DISTINCT employee_id FROM bookings WHERE date = ? AND status = 'booked' AND employee_id IS NOT NULL").all(today)) {
      recalc(r.employee_id, today)?.catch((e) => console.error('[rad]', e));
    }
  }
  setInterval(recalcAllToday, 60_000).unref();
  setInterval(() => q("DELETE FROM notifications WHERE created_at < datetime('now','-90 days')").run(), 24 * 3600e3).unref();

  function officeCancel(bk, reason) {
    if (!bk.citizen_id) return;
    notify(bk.citizen_id, bk.id, 'Termín bol zrušený úradom',
      `Váš termín ${bk.date.split('-').reverse().join('. ')} o ${hhmm(bk.start_min)} („${bk.service}“) bol zrušený. Dôvod: ${reason}. Objednajte sa, prosím, na iný termín.`,
      { url: '/objednat', topic: bk.code }).catch(() => {});
  }

  // ---------------------------------------------------------- API: odber notifikácií
  route('GET', '/api/push/key', (ctx) => json(ctx.res, 200, { publicKey: keys.publicKey }));
  route('POST', '/api/push/subscribe', async (ctx) => {
    const user = need(ctx); const b = await readJson(ctx.req);
    const endpoint = String(b.endpoint || ''); const p256dh = String(b.keys?.p256dh || ''); const auth = String(b.keys?.auth || '');
    if (!webpush.validEndpoint(endpoint)) throw new HttpError(400, 'Nepodporovaná push služba.');
    if (Buffer.from(p256dh, 'base64url').length !== 65 || Buffer.from(auth, 'base64url').length !== 16) throw new HttpError(400, 'Neplatné kľúče odberu.');
    q(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?,?,?,?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`).run(user.id, endpoint, p256dh, auth);
    if (q('SELECT COUNT(*) c FROM push_subscriptions WHERE user_id = ?').get(user.id).c > 10) // max 10 zariadení
      q('DELETE FROM push_subscriptions WHERE id IN (SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY created_at LIMIT 1)').run(user.id);
    audit(user.id, 'push.subscribe', new URL(endpoint).hostname);
    json(ctx.res, 201, { ok: true });
  });
  route('POST', '/api/push/unsubscribe', async (ctx) => {
    const user = need(ctx); const b = await readJson(ctx.req);
    q('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(user.id, String(b.endpoint || ''));
    json(ctx.res, 200, { ok: true });
  });
  route('POST', '/api/push/test', async (ctx) => {
    const user = need(ctx);
    json(ctx.res, 200, await notify(user.id, null, 'Upozornenia fungujú ✓', 'Ak sa váš termín na úrade posunie, dáme vám vedieť práve takto.', { url: '/ucet' }));
  });
  route('GET', '/api/notifications', (ctx) => {
    const user = need(ctx);
    json(ctx.res, 200, {
      notifications: q('SELECT id, title, body, url, created_at, read_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 20').all(user.id),
      unread: q('SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND read_at IS NULL').get(user.id).c,
      devices: q('SELECT COUNT(*) c FROM push_subscriptions WHERE user_id = ?').get(user.id).c,
    });
  });
  route('POST', '/api/notifications/read', (ctx) => {
    const user = need(ctx); q("UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND read_at IS NULL").run(user.id);
    json(ctx.res, 200, { ok: true });
  });

  // ---------------------------------------------------------- API: zamestnanec – rad a príchod/odchod
  const staffBooking = (ctx) => {
    const user = need(ctx, 'admin', 'employee');
    const bk = q(`SELECT b.*, s.department_id, s.name service, (b.end_min - b.start_min) duration_min FROM bookings b JOIN services s ON s.id = b.service_id WHERE b.id = ?`).get(Number(ctx.params.id));
    const mine = bk && q('SELECT 1 FROM user_departments WHERE user_id = ? AND department_id = ?').get(user.id, bk.department_id);
    if (!bk || (user.role !== 'admin' && !mine)) throw new HttpError(404, 'Rezervácia neexistuje.');
    return { user, bk };
  };

  route('GET', '/api/staff/queue', (ctx) => {
    const user = need(ctx, 'admin', 'employee'); const now = nowLocal();
    const rows = q(`SELECT b.id, b.code, b.start_min, b.end_min, b.arrived_min, b.left_min, b.est_start_min, b.notified_delay, b.status, b.note,
        b.guest_name, b.guest_phone, b.created_by, b.quantity, s.qty_enabled, s.qty_label, c.name citizen, s.name service, (b.end_min - b.start_min) duration_min, s.requirements
      FROM bookings b JOIN services s ON s.id = b.service_id LEFT JOIN users c ON c.id = b.citizen_id
      WHERE b.employee_id = ? AND b.date = ? AND b.status IN ('booked','done','no_show') ORDER BY b.start_min`).all(user.id, now.date);
    json(ctx.res, 200, { now, notifyMin: NOTIFY_MIN, queue: rows.map((r) => ({
      ...r, start: hhmm(r.start_min), end: hhmm(r.end_min), name: r.citizen || r.guest_name || 'Občan',
      arrived: r.arrived_min != null ? hhmm(r.arrived_min) : null, left: r.left_min != null ? hhmm(r.left_min) : null,
      est_start: r.est_start_min != null ? hhmm(r.est_start_min) : hhmm(r.start_min),
      delay: r.status === 'booked' && r.arrived_min == null && r.est_start_min != null ? Math.max(0, r.est_start_min - r.start_min) : 0,
      state: r.status !== 'booked' ? r.status : r.left_min != null ? 'done' : r.arrived_min != null ? 'serving' : 'waiting',
      tablet: !r.citizen && r.guest_name != null && r.created_by == null, // objednané na tablete na úrade
      call: !r.citizen && r.guest_phone && r.notified_delay >= NOTIFY_MIN && r.arrived_min == null && r.status === 'booked',
    })) });
  });

  route('POST', '/api/staff/bookings/:id/checkin', (ctx) => {
    const { user, bk } = staffBooking(ctx); const now = nowLocal();
    if (bk.status !== 'booked' || bk.arrived_min != null) throw new HttpError(400, 'Príchod už bol zaznamenaný alebo termín nie je aktívny.');
    if (bk.date !== now.date) throw new HttpError(400, 'Príchod sa dá označiť iba v deň termínu.');
    const serving = q("SELECT b.id, COALESCE(c.name, b.guest_name) name FROM bookings b LEFT JOIN users c ON c.id = b.citizen_id WHERE b.employee_id = ? AND b.date = ? AND b.status = 'booked' AND b.arrived_min IS NOT NULL AND b.left_min IS NULL")
      .get(bk.employee_id, now.date);
    if (serving) throw new HttpError(409, `Najprv označte odchod občana ${serving.name || ''}, ktorého práve vybavujete.`);
    q('UPDATE bookings SET arrived_min = ? WHERE id = ?').run(now.min, bk.id);
    audit(user.id, 'booking.checkin', `${bk.code} ${hhmm(now.min)} (plán ${hhmm(bk.start_min)})`);
    recalc(bk.employee_id, bk.date)?.catch(() => {});
    json(ctx.res, 200, { ok: true, arrived: hhmm(now.min) });
  });

  route('POST', '/api/staff/bookings/:id/checkout', (ctx) => {
    const { user, bk } = staffBooking(ctx); const now = nowLocal();
    if (bk.arrived_min == null || bk.left_min != null) throw new HttpError(400, 'Najprv označte príchod občana.');
    const left = Math.max(now.min, bk.arrived_min);
    q("UPDATE bookings SET left_min = ?, status = 'done' WHERE id = ?").run(left, bk.id);
    audit(user.id, 'booking.checkout', `${bk.code} ${hhmm(bk.arrived_min)}–${hhmm(left)} (${left - bk.arrived_min} min, plán ${bk.duration_min})`);
    recalc(bk.employee_id, bk.date)?.catch(() => {});
    json(ctx.res, 200, { ok: true, minutes: left - bk.arrived_min });
  });

  // Štatistika reálneho trvania – pomáha zamestnancovi nastaviť správnu dĺžku služby
  route('GET', '/api/staff/durations', (ctx) => {
    need(ctx, 'admin', 'employee');
    const since = addDays(nowLocal().date, -180);
    json(ctx.res, 200, { stats: q(`SELECT service_id, COUNT(*) n, ROUND(AVG(left_min - arrived_min)) avg_min, MAX(left_min - arrived_min) max_min
      FROM bookings WHERE arrived_min IS NOT NULL AND left_min IS NOT NULL AND date >= ? GROUP BY service_id`).all(since) });
  });

  return { recalc, recalcAllToday, notify, officeCancel };
};
