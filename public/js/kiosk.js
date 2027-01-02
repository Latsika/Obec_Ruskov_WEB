// Attendance kiosk on the office tablet: pairing, QR scanning (BarcodeDetector, no image is stored), PIN, event.
// On /tablet the same screens sit in the attendance pane: the camera runs only while that pane is shown
// (kioskPane.activate/deactivate), and the page hears 'kiosk:paired', 'kiosk:unpaired' and 'kiosk:done'.
// Stage B2: without a connection the record is kept on the tablet with its time and sent later
// (POST /api/kiosk/offline). The PIN is encrypted at once with the server's public key (RSA-OAEP) and never kept
// readable; the server checks code, PIN and the day when the record arrives and refuses records older than 72 hours.
'use strict';

const TOKEN_KEY = 'kiosk-token';
const QUEUE_KEY = 'kiosk-queue'; // records waiting for the server: [{ref, code, kind, reason, pin (encrypted), at}]
const PINKEY_KEY = 'kiosk-pin-key'; // the server's public key (SPKI, base64)
const ACTIONS_KEY = 'kiosk-offline-actions'; // events to offer without network, as the admin set them
const OFFSET_KEY = 'kiosk-clock-offset'; // server time minus tablet time (ms) at the last contact
const QUEUE_MAX = 500;
const PERSON_TIMEOUT_MS = 90_000; // back to scanning when nobody finishes
const DONE_MS = 5_000;
const RETRY_MS = 30_000;
const REQUEST_TIMEOUT_MS = 8_000;
const OFFLINE_CACHE = 'kiosk-offline-v1';
const OFFLINE_FILES = ['/kiosk', '/tablet', '/css/style.css', '/js/kiosk.js', '/js/tablet.js', '/js/tablet-booking.js', '/img/favicon.svg'];
const DEFAULT_ACTIONS = [ // until the tablet gets the admin's list
  { kind: 'in', reason: null, label: 'Príchod alebo návrat' },
  { kind: 'out', reason: null, label: 'Odchod' },
  { kind: 'trip_out', reason: null, label: 'Služobný odchod' },
  { kind: 'trip_in', reason: null, label: 'Návrat zo služobného odchodu' },
  { kind: 'out', reason: 'doctor', label: 'Odchod – lekár' },
  { kind: 'out', reason: 'ocr', label: 'Odchod – OČR' },
  { kind: 'out', reason: 'other', label: 'Iný osobný odchod' },
];
const $k = (id) => document.getElementById(id);
const state = { ticket: null, action: null, code: null, offline: false, pin: '', scanning: false, busy: false, timer: null, flushing: false, active: !document.body.classList.contains('tablet') };
const signal = (name) => document.dispatchEvent(new CustomEvent(name));

/** A request that did not reach the application (no network, server down, gateway error): the tablet works offline. */
class OfflineError extends Error {}

async function kioskApi(path, body) {
  let res;
  try {
    res = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Kiosk-Token': localStorage.getItem(TOKEN_KEY) || '' },
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch { throw new OfflineError('Spojenie so serverom zlyhalo.'); }
  if ([502, 503, 504].includes(res.status)) throw new OfflineError('Server neodpovedá.');
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { localStorage.removeItem(TOKEN_KEY); show('k-pair'); signal('kiosk:unpaired'); }
  if (!res.ok) throw new Error(data.error || 'Spojenie so serverom zlyhalo.');
  return data;
}

function show(id) {
  for (const s of ['k-pair', 'k-scan', 'k-person', 'k-done']) $k(s).hidden = s !== id;
  state.scanning = id === 'k-scan' && state.active;
  if (state.scanning) startCamera(); else stopCamera();
}
function showError(msg) {
  const el = $k('k-error');
  el.textContent = msg; el.hidden = !msg;
  if (msg) setTimeout(() => { if (el.textContent === msg) el.hidden = true; }, 8000);
}
function resetTimer(ms, fn) { clearTimeout(state.timer); state.timer = ms ? setTimeout(fn, ms) : null; }
const backToScan = () => { state.ticket = null; state.action = null; state.code = null; state.offline = false; state.pin = ''; resetTimer(0); show('k-scan'); };

function tick() {
  const d = new Date();
  $k('k-clock').textContent = d.toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit' });
  $k('k-date').textContent = d.toLocaleDateString('sk-SK', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
const fmtWorked = (m) => `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;

const offlineActions = () => { try { return JSON.parse(localStorage.getItem(ACTIONS_KEY)) || DEFAULT_ACTIONS; } catch { return DEFAULT_ACTIONS; } };

// ---- offline queue
const readQueue = () => { try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch { return []; } };
const writeQueue = (q) => localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
let online = true;
function renderBanner() {
  const el = $k('k-offline'); if (!el) return;
  const n = readQueue().length;
  el.hidden = online && !n;
  el.textContent = !online
    ? `Bez spojenia so serverom – záznamy sa ukladajú v tablete a odošlú sa samé.${n ? ` Čaká: ${n}.` : ''}`
    : `Odosielam záznamy uložené bez siete (${n})…`;
}
function setOnline(v) { online = v; renderBanner(); }
const serverNow = () => Date.now() + Number(localStorage.getItem(OFFSET_KEY) || 0);
function randomRef() {
  const b = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
/** The PIN for one record, encrypted with the server's public key; the tablet cannot read it back. */
async function sealPin(ref, pin) {
  const spki = localStorage.getItem(PINKEY_KEY);
  if (!spki) throw new Error('Tablet ešte nemá kľúč na prácu bez siete. Počkajte, kým sa spojí so serverom.');
  if (!window.crypto?.subtle) throw new Error('Práca bez siete potrebuje zabezpečené pripojenie (https alebo localhost).');
  const der = Uint8Array.from(atob(spki), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('spki', der, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const enc = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, new TextEncoder().encode(JSON.stringify({ ref, pin })));
  return btoa(String.fromCharCode(...new Uint8Array(enc)));
}
async function queueRecord(code, action, pin) {
  const q = readQueue();
  if (q.length >= QUEUE_MAX) throw new Error('V tablete je príliš veľa neodoslaných záznamov. Obnovte spojenie so serverom.');
  const ref = randomRef();
  q.push({ ref, code, kind: action.kind, reason: action.reason, pin: await sealPin(ref, pin), at: serverNow() });
  writeQueue(q);
  renderBanner();
  return q.length;
}
/** Sends what waits; every answered record leaves the tablet (refused ones are announced to the employee by the server). */
async function flush() {
  if (state.flushing) return;
  state.flushing = true;
  try {
    for (let q = readQueue(); q.length; q = readQueue()) {
      const r = await kioskApi('/api/kiosk/offline', { items: q.slice(0, 50) });
      const done = new Set(r.results.map((x) => x.ref));
      writeQueue(readQueue().filter((x) => !done.has(x.ref)));
      const refused = r.results.filter((x) => x.status === 'rejected' && !x.again).length;
      if (refused) showError(`Záznamy bez siete: ${refused} nebolo prijatých. Zamestnanci dostali upozornenie a požiadajú o doplnenie.`);
      renderBanner();
    }
  } catch (e) {
    if (e instanceof OfflineError) setOnline(false);
  } finally { state.flushing = false; renderBanner(); }
}
/** Contact with the server: name, clock offset, public key; then send the waiting records. */
async function refreshStatus() {
  const r = await kioskApi('/api/kiosk/status');
  localStorage.setItem(OFFSET_KEY, String(r.server_time - Date.now()));
  if (r.pin_key) localStorage.setItem(PINKEY_KEY, r.pin_key);
  if (r.offline_actions?.length) localStorage.setItem(ACTIONS_KEY, JSON.stringify(r.offline_actions));
  $k('k-name').textContent = r.name;
  setOnline(true);
  flush();
  return r;
}
async function heartbeat() {
  if (!localStorage.getItem(TOKEN_KEY)) return;
  try { await refreshStatus(); } catch (e) { if (e instanceof OfflineError) setOnline(false); }
}
/** Keeps the kiosk pages and their files for opening without network (served by /sw.js only for these paths). */
async function keepForOffline() {
  if (!window.isSecureContext || !('serviceWorker' in navigator) || !window.caches) return;
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    const c = await caches.open(OFFLINE_CACHE);
    await c.addAll(OFFLINE_FILES);
  } catch { /* the kiosk still works while the page stays open */ }
}

// ---- camera: only when the scan screen is visible
let stream = null; let detector = null;
async function startCamera() {
  const note = $k('k-cam-note');
  if (!('BarcodeDetector' in window)) { // e.g. Chrome on Windows: no camera, the code is typed or pasted
    note.textContent = 'Tento prehliadač nevie čítať QR kódy. Použite Chrome na tablete s Androidom alebo zadajte kód ručne.';
    $k('k-video').parentElement.hidden = true;
    document.querySelector('.kiosk-manual').open = true;
    return;
  }
  try {
    detector = detector || new window.BarcodeDetector({ formats: ['qr_code'] });
    if (!stream) {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 } }, audio: false });
      $k('k-video').srcObject = stream;
      await $k('k-video').play();
    }
    note.textContent = '';
    scanLoop();
  } catch {
    note.textContent = window.isSecureContext ? 'Kamera nie je dostupná. Povoľte prehliadaču prístup ku kamere alebo zadajte kód ručne.'
      : 'Kamera funguje iba na zabezpečenej adrese (https alebo localhost). Zadajte kód ručne.';
  }
}
function stopCamera() {
  if (!stream) return;
  for (const t of stream.getTracks()) t.stop();
  stream = null; $k('k-video').srcObject = null;
}
async function scanLoop() {
  if (!state.scanning || state.busy) return;
  try {
    const codes = await detector.detect($k('k-video'));
    const code = codes.find((c) => /^R[AC]1\./.test(c.rawValue));
    if (code && state.scanning) await identify(code.rawValue);
  } catch { /* the video frame is not ready yet */ }
  if (state.scanning) setTimeout(scanLoop, 250);
}

function showActions(name, note, actions) {
  $k('k-person-name').textContent = name;
  $k('k-person-state').textContent = note;
  const box = $k('k-actions'); box.replaceChildren();
  for (const a of actions) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = `btn kiosk-action kiosk-${a.reason ? 'personal' : a.kind}`; b.textContent = a.label;
    b.addEventListener('click', () => chooseAction(a));
    box.append(b);
  }
  box.hidden = false; $k('k-pin-box').hidden = true;
  show('k-person');
  resetTimer(PERSON_TIMEOUT_MS, backToScan);
  if (actions.length === 1) chooseAction(actions[0]);
}

async function identify(code) {
  if (state.busy) return;
  state.busy = true;
  try {
    const r = await kioskApi('/api/kiosk/identify', { code });
    setOnline(true);
    state.ticket = r.ticket; state.code = null; state.offline = false; state.pin = '';
    showActions(r.name, `Teraz: ${r.state} · dnes odpracované ${fmtWorked(r.worked)}`, r.actions);
  } catch (e) {
    if (!(e instanceof OfflineError)) { showError(e.message); return; }
    setOnline(false);
    if (!/^R[AC]1\.\d{1,9}\.[\w.-]+$/.test(code)) { showError('Neplatný kód.'); return; }
    if (!localStorage.getItem(PINKEY_KEY)) { showError('Bez spojenia so serverom a tablet ešte nemá kľúč na prácu bez siete. Skúste to o chvíľu.'); return; }
    state.ticket = null; state.code = code; state.offline = true; state.pin = '';
    showActions('Bez spojenia so serverom', 'Vyberte udalosť. Kód a PIN overí server, keď sa spojenie obnoví.', offlineActions());
  } finally { state.busy = false; }
}

function chooseAction(a) {
  state.action = a; state.pin = '';
  $k('k-actions').hidden = true; $k('k-pin-box').hidden = false;
  $k('k-chosen').textContent = `${a.label} – zadajte PIN`;
  renderPin();
}
function renderPin() { $k('k-pin').textContent = state.pin ? '●'.repeat(state.pin.length) : 'PIN'; }
function pressKey(key) {
  resetTimer(PERSON_TIMEOUT_MS, backToScan);
  if (key === '⌫') state.pin = state.pin.slice(0, -1);
  else if (key === 'OK') return punch();
  else if (state.pin.length < 6) state.pin += key;
  renderPin();
}
function done(title, text) {
  $k('k-done-title').textContent = title;
  $k('k-done-text').textContent = text;
  show('k-done');
  resetTimer(DONE_MS, () => { backToScan(); signal('kiosk:done'); });
}
async function punch() {
  if (state.busy || state.pin.length < 4) return;
  state.busy = true;
  try {
    if (state.offline) {
      const waiting = await queueRecord(state.code, state.action, state.pin);
      state.pin = '';
      const t = new Date(serverNow()).toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit' });
      done(`${state.action.label} ${t}`, `Uložené v tablete bez siete. Odošle sa samo, keď bude spojenie (čaká: ${waiting}).`);
      return;
    }
    const r = await kioskApi('/api/kiosk/punch', { ticket: state.ticket, pin: state.pin, kind: state.action.kind, reason: state.action.reason });
    done(`${r.label} ${r.time}`, `${r.name} · dnes odpracované ${fmtWorked(r.worked)}`);
  } catch (e) {
    state.pin = ''; renderPin();
    if (e instanceof OfflineError) { setOnline(false); showError('Spojenie vypadlo. Priložte nový kód z mobilu – záznam sa uloží v tablete.'); backToScan(); return; }
    showError(e.message);
    if (/vypršal|zablokovaný|nemožno/.test(e.message)) backToScan();
  } finally { state.busy = false; }
}

function buildKeypad() {
  const pad = $k('k-keypad');
  for (const key of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'OK']) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = `btn ${key === 'OK' ? 'btn-primary' : 'btn-ghost'} kiosk-key`; b.textContent = key;
    if (key === '⌫') b.setAttribute('aria-label', 'Zmazať číslicu');
    b.addEventListener('click', () => pressKey(key));
    pad.append(b);
  }
}

async function start() {
  tick(); setInterval(tick, 1000);
  buildKeypad();
  $k('k-cancel').addEventListener('click', backToScan);
  $k('k-pair-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const r = await kioskApi('/api/kiosk/pair', { code: $k('k-pair-code').value });
      localStorage.setItem(TOKEN_KEY, r.token);
      $k('k-name').textContent = r.name;
      $k('k-pair-code').value = '';
      await heartbeat(); // the public key for working offline
      backToScan();
      signal('kiosk:paired');
    } catch (e) { showError(e.message); }
  });
  $k('k-manual-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const code = $k('k-manual-code').value.trim();
    $k('k-manual-code').value = '';
    if (code) identify(code);
  });
  window.addEventListener('online', heartbeat);
  window.addEventListener('offline', () => setOnline(false));
  setInterval(() => { if (!online || readQueue().length) heartbeat(); }, RETRY_MS);
  setInterval(heartbeat, 5 * 60_000); // clock offset and key stay fresh
  keepForOffline();
  renderBanner();
  if (!localStorage.getItem(TOKEN_KEY)) { show('k-pair'); return signal('kiosk:unpaired'); }
  try {
    await refreshStatus();
  } catch (e) {
    if (e instanceof OfflineError) setOnline(false); else if (localStorage.getItem(TOKEN_KEY)) showError(e.message);
  }
  if (localStorage.getItem(TOKEN_KEY)) backToScan();
  // the screen stays on (Wake Lock where available)
  try { await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
}
// used by the office tablet page: show or hide the attendance screens
const kioskPane = {
  activate() { state.active = true; if (localStorage.getItem(TOKEN_KEY)) backToScan(); },
  deactivate() { state.active = false; if (localStorage.getItem(TOKEN_KEY)) backToScan(); else stopCamera(); },
};
start();
