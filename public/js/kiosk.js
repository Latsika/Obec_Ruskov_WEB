// Attendance kiosk on the office tablet: pairing, QR scanning (BarcodeDetector, no image is stored), PIN, event.
'use strict';

const TOKEN_KEY = 'kiosk-token';
const PERSON_TIMEOUT_MS = 90_000; // back to scanning when nobody finishes
const DONE_MS = 5_000;
const $k = (id) => document.getElementById(id);
const state = { ticket: null, kind: null, pin: '', scanning: false, busy: false, timer: null };

async function kioskApi(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Kiosk-Token': localStorage.getItem(TOKEN_KEY) || '' },
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'omit',
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { localStorage.removeItem(TOKEN_KEY); show('k-pair'); }
  if (!res.ok) throw new Error(data.error || 'Spojenie so serverom zlyhalo.');
  return data;
}

function show(id) {
  for (const s of ['k-pair', 'k-scan', 'k-person', 'k-done']) $k(s).hidden = s !== id;
  state.scanning = id === 'k-scan';
  if (state.scanning) startCamera();
}
function showError(msg) {
  const el = $k('k-error');
  el.textContent = msg; el.hidden = !msg;
  if (msg) setTimeout(() => { if (el.textContent === msg) el.hidden = true; }, 6000);
}
function resetTimer(ms, fn) { clearTimeout(state.timer); state.timer = ms ? setTimeout(fn, ms) : null; }
const backToScan = () => { state.ticket = null; state.kind = null; state.pin = ''; resetTimer(0); show('k-scan'); };

function tick() {
  const d = new Date();
  $k('k-clock').textContent = d.toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit' });
  $k('k-date').textContent = d.toLocaleDateString('sk-SK', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
const fmtWorked = (m) => `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;

// ---- camera: only when the scan screen is visible
let stream = null; let detector = null;
async function startCamera() {
  const note = $k('k-cam-note');
  if (!('BarcodeDetector' in window)) { note.textContent = 'Tento prehliadač nevie čítať QR kódy. Použite Chrome na tablete s Androidom alebo zadajte kód ručne.'; return; }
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
    note.textContent = 'Kamera nie je dostupná. Povoľte prehliadaču prístup ku kamere alebo zadajte kód ručne.';
  }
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

async function identify(code) {
  if (state.busy) return;
  state.busy = true;
  try {
    const r = await kioskApi('/api/kiosk/identify', { code });
    state.ticket = r.ticket; state.kind = null; state.pin = '';
    $k('k-person-name').textContent = r.name;
    $k('k-person-state').textContent = `Teraz: ${r.state} · dnes odpracované ${fmtWorked(r.worked)}`;
    const box = $k('k-actions'); box.replaceChildren();
    for (const a of r.actions) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = `btn kiosk-action kiosk-${a.kind}`; b.textContent = a.label;
      b.addEventListener('click', () => chooseAction(a));
      box.append(b);
    }
    box.hidden = false; $k('k-pin-box').hidden = true;
    show('k-person');
    resetTimer(PERSON_TIMEOUT_MS, backToScan);
    if (r.actions.length === 1) chooseAction(r.actions[0]);
  } catch (e) { showError(e.message); }
  finally { state.busy = false; }
}

function chooseAction(a) {
  state.kind = a.kind; state.pin = '';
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
async function punch() {
  if (state.busy || state.pin.length < 4) return;
  state.busy = true;
  try {
    const r = await kioskApi('/api/kiosk/punch', { ticket: state.ticket, pin: state.pin, kind: state.kind });
    $k('k-done-title').textContent = `${r.label} ${r.time}`;
    $k('k-done-text').textContent = `${r.name} · dnes odpracované ${fmtWorked(r.worked)}`;
    show('k-done');
    resetTimer(DONE_MS, backToScan);
  } catch (e) {
    state.pin = ''; renderPin(); showError(e.message);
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
      backToScan();
    } catch (e) { showError(e.message); }
  });
  $k('k-manual-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const code = $k('k-manual-code').value.trim();
    $k('k-manual-code').value = '';
    if (code) identify(code);
  });
  if (!localStorage.getItem(TOKEN_KEY)) return show('k-pair');
  try {
    const r = await kioskApi('/api/kiosk/status');
    $k('k-name').textContent = r.name;
    backToScan();
  } catch (e) { if (localStorage.getItem(TOKEN_KEY)) { showError(e.message); backToScan(); } }
  // the screen stays on (Wake Lock where available)
  try { await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
}
start();
