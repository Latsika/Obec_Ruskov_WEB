'use strict';
// Rad na prepážke + vyskakovacie okná, ktoré zamestnanca vyzývajú potvrdiť PRÍCHOD a ODCHOD občana.
// Okno sa nedá zavrieť – iba potvrdiť, alebo odložiť o pár minút; potom sa znova zobrazí.
const SNOOZE_MIN = 3;
const PQ = { data: null, timer: null, open: null, titleTimer: null, baseTitle: document.title };
const snoozeKey = (id, kind) => `snooze:${kind}:${id}`;
const snoozed = (id, kind) => { try { return Date.now() < +(sessionStorage.getItem(snoozeKey(id, kind)) || 0); } catch { return false; } };
const snooze = (id, kind) => { try { sessionStorage.setItem(snoozeKey(id, kind), Date.now() + SNOOZE_MIN * 60e3); } catch {} };
const STATE_SK = { waiting: 'Čaká sa', serving: 'Vybavuje sa', done: 'Vybavené', no_show: 'Neprišiel' };

// spustí sa, keď admin.js načíta reláciu
const waitSession = setInterval(() => {
  if (!session.user) return; clearInterval(waitSession);
  if (!['admin', 'employee'].includes(session.user.role)) return;
  tick(); PQ.timer = setInterval(tick, 15_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
}, 200);

async function tick() {
  try { PQ.data = await api('/api/staff/queue'); } catch { return; }
  if ($('[data-tab="queue"][aria-selected="true"]')) renderQueue();
  prompt();
}

const actions = {
  checkin: (id) => api(`/api/staff/bookings/${id}/checkin`, { method: 'POST' }),
  checkout: (id) => api(`/api/staff/bookings/${id}/checkout`, { method: 'POST' }),
  noshow: (id) => api(`/api/staff/bookings/${id}/status`, { method: 'POST', body: { status: 'no_show' } }),
};
async function act(kind, id) {
  try {
    const r = await actions[kind](id);
    toast(kind === 'checkin' ? `Príchod zaznamenaný o ${r.arrived}.` : kind === 'checkout' ? `Odchod zaznamenaný (${r.minutes} min).` : 'Označené: neprišiel.');
  } catch (e) { toast(e.message, true); }
  closePrompt(); await tick();
  if ($('[data-tab="calendar"][aria-selected="true"]')) show('calendar');
}

// ------------------------------------------------------------ vyskakovacie okno
function nextPrompt() {
  const d = PQ.data; if (!d) return null;
  const serving = d.queue.find((b) => b.state === 'serving');
  if (serving) {
    return d.now.min >= serving.arrived_min + serving.duration_min && !snoozed(serving.id, 'out') ? { kind: 'out', b: serving } : null;
  }
  const due = d.queue.find((b) => b.state === 'waiting' && Math.max(b.start_min, b.est_start_min ?? 0) <= d.now.min && !snoozed(b.id, 'in'));
  return due ? { kind: 'in', b: due } : null;
}

function prompt() {
  const p = nextPrompt();
  const key = p ? `${p.kind}:${p.b.id}` : null;
  if (PQ.open && PQ.open !== key) closePrompt();
  if (!p || PQ.open === key) return;
  PQ.open = key;
  const { b } = p; const d = PQ.data;
  const waitingAfter = d.queue.filter((x) => x.state === 'waiting' && x.id !== b.id);
  const over = p.kind === 'out' ? d.now.min - (b.arrived_min + b.duration_min) : 0;
  const late = p.kind === 'in' ? d.now.min - b.start_min : 0;
  const dlg = document.createElement('dialog'); dlg.id = 'prompt-dialog'; dlg.className = 'narrow prompt';
  dlg.innerHTML = p.kind === 'in'
    ? `<div class="prompt-head in">${I.user}<div><small>Termín ${h(b.start)}${late > 0 ? ` · ${late} min po čase` : ''}</small><h3>Prišiel(-a) ${h(b.name)}?</h3></div></div>
       <div class="dialog-body"><p><strong>${h(b.service)}</strong>${b.qty_enabled ? ` · ${b.quantity} × ${h(b.qty_label)}` : ''} · plán ${b.duration_min} min${b.note ? `<br><span class="muted">Poznámka: ${h(b.note)}</span>` : ''}</p>
       <p class="small muted">Potvrďte, keď začnete vybavovať. Podľa toho systém odhadne čas ďalším v poradí${waitingAfter.length ? ` (dnes ešte ${waitingAfter.length})` : ''}.</p>
       <div class="prompt-actions"><button class="btn btn-primary" data-a="checkin">${I.check}Prišiel – začínam vybavovať</button>
       <button class="btn btn-ghost" data-a="snooze">Ešte neprišiel – pripomenúť o ${SNOOZE_MIN} min</button>
       <button class="btn btn-danger" data-a="noshow">Neprišiel vôbec</button></div></div>`
    : `<div class="prompt-head out">${I.clock}<div><small>Vybavujete od ${h(b.arrived)} · plán ${b.duration_min} min${over > 0 ? ` · <b>+${over} min</b>` : ''}</small><h3>Odišiel(-a) už ${h(b.name)}?</h3></div></div>
       <div class="dialog-body"><p><strong>${h(b.service)}</strong></p>
       ${waitingAfter.length ? `<p class="small">Za vami čaká ešte <strong>${waitingAfter.length}</strong> ${waitingAfter.length === 1 ? 'termín' : 'termínov'}. ${over >= 0 ? `Pri meškaní od ${d.notifyMin} min dostanú občania automaticky upozornenie s novým časom.` : ''}</p>` : ''}
       <div class="prompt-actions"><button class="btn btn-primary" data-a="checkout">${I.check}Odišiel – vybavené</button>
       <button class="btn btn-ghost" data-a="snooze">Ešte vybavujem – pripomenúť o ${SNOOZE_MIN} min</button></div></div>`;
  document.body.append(dlg);
  dlg.addEventListener('cancel', (e) => e.preventDefault()); // Esc okno nezavrie – treba odpovedať
  dlg.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
    if (a === 'snooze') { snooze(b.id, p.kind); closePrompt(); return; }
    if (a === 'noshow' && !confirm(`Označiť, že ${b.name} neprišiel? Termín sa uvoľní.`)) return;
    e.target.closest('button').disabled = true;
    await act(a, b.id);
  });
  dlg.showModal();
  attention(p.kind === 'in' ? `Prišiel ${b.name}?` : `Odišiel ${b.name}?`);
}
function closePrompt() {
  $('#prompt-dialog')?.close(); $('#prompt-dialog')?.remove(); PQ.open = null;
  clearInterval(PQ.titleTimer); document.title = PQ.baseTitle;
}
// upútanie pozornosti, keď je okno prehliadača v pozadí
function attention(text) {
  let on = false; clearInterval(PQ.titleTimer);
  PQ.titleTimer = setInterval(() => { on = !on; document.title = on ? `● ${text}` : PQ.baseTitle; }, 1000);
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    try { const n = new Notification('Obecný úrad – potvrďte', { body: text, tag: 'staff-prompt', requireInteraction: true }); n.onclick = () => { focus(); n.close(); }; } catch {}
  }
  try { const ctx = new AudioContext(); const o = ctx.createOscillator(); const g = ctx.createGain(); o.frequency.value = 880; g.gain.value = 0.06; o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.18); } catch {}
}

// ------------------------------------------------------------ záložka „Dnes na prepážke“
VIEWS.queue = async function () {
  if (!PQ.data) PQ.data = await api('/api/staff/queue');
  renderQueue();
};
function renderQueue() {
  const d = PQ.data; const m = main(); if (!d || !m) return;
  const serving = d.queue.find((b) => b.state === 'serving');
  const waiting = d.queue.filter((b) => b.state === 'waiting');
  const done = d.queue.filter((b) => b.state === 'done' || b.state === 'no_show');
  const maxDelay = Math.max(0, ...waiting.map((b) => b.delay));
  const notifPerm = 'Notification' in window ? Notification.permission : 'unsupported';
  m.innerHTML = `<h1>Dnes na prepážke</h1>
    <p class="muted">${h(fmtDay(d.now.date))} · ${String(Math.floor(d.now.min / 60)).padStart(2, '0')}:${String(d.now.min % 60).padStart(2, '0')} · objednaní ${d.queue.length}, vybavení ${done.length}${maxDelay ? ` · <strong class="bad">meškanie až +${maxDelay} min</strong>` : waiting.length ? ' · <span class="ok">stíhate podľa plánu</span>' : ''}</p>
    ${notifPerm === 'default' ? `<div class="notice">${I.bell}<div>Povoľte upozornenia v prehliadači, aby ste výzvu na potvrdenie príchodu/odchodu videli aj pri práci v inom okne. <button class="btn btn-primary btn-sm" id="perm-btn">Povoliť</button></div></div>` : ''}
    <div class="serving ${serving ? 'on' : ''}">${serving
      ? `<div><small>Práve vybavujete · od ${h(serving.arrived)}</small><h2>${h(serving.name)}</h2><p>${h(serving.service)} · plán ${serving.duration_min} min · <strong class="${d.now.min - serving.arrived_min > serving.duration_min ? 'bad' : ''}">${d.now.min - serving.arrived_min} min</strong></p></div>
         <button class="btn btn-gold" data-q="checkout" data-id="${serving.id}">${I.check}Odišiel – vybavené</button>`
      : `<div><small>Momentálne nikoho nevybavujete</small><h2>${waiting[0] ? `Ďalší: ${h(waiting[0].name)} o ${h(waiting[0].start)}` : 'Na dnes už nikto nečaká'}</h2></div>
         ${waiting[0] ? `<button class="btn btn-gold" data-q="checkin" data-id="${waiting[0].id}">${I.user}Prišiel – začať</button>` : ''}`}</div>
    <h3 class="block-sm">Poradie</h3>
    <div class="queue-list">${waiting.map((b) => `<div class="qrow ${b.delay >= d.notifyMin ? 'late' : ''}">
        <div class="qtime"><b>${h(b.start)}</b>${b.delay ? `<small>~${h(b.est_start)}</small>` : ''}</div>
        <div><strong>${h(b.name)}</strong> <span class="status booked">${STATE_SK[b.state]}</span>${b.delay ? ` <span class="badge soon">+${b.delay} min</span>` : ''}<br>
          <small class="muted">${h(b.service)}${b.qty_enabled ? ` · <strong>${b.quantity} × ${h(b.qty_label)}</strong>` : ''} · ${b.duration_min} min${b.note ? ' · ' + h(b.note) : ''}</small>
          ${b.call ? `<div class="delay-note">${I.phone}<span>${b.tablet ? 'Objednávka z tabletu' : 'Telefonická objednávka'} – <strong>zavolajte ${h(b.guest_phone)}</strong>, že príde na rad približne o ${h(b.est_start)}.</span></div>` : ''}
          ${b.delay >= d.notifyMin && !b.call && b.notified_delay ? '<small class="ok">✓ občan dostal upozornenie</small>' : ''}</div>
        <div class="chips"><button class="btn btn-primary btn-sm" data-q="checkin" data-id="${b.id}" ${serving ? 'disabled title="Najprv ukončite aktuálne vybavovanie"' : ''}>Prišiel</button><button class="btn btn-ghost btn-sm" data-q="noshow" data-id="${b.id}">Neprišiel</button></div></div>`).join('') || '<div class="empty">Nikto ďalší dnes nie je objednaný.</div>'}</div>
    ${done.length ? `<h3 class="block-sm">Vybavené dnes</h3><div class="table-wrap"><table class="table"><thead><tr><th>Plán</th><th>Občan</th><th>Služba</th><th>Skutočnosť</th><th>Trvanie</th></tr></thead><tbody>
      ${done.map((b) => `<tr><td>${h(b.start)}</td><td>${h(b.name)}</td><td>${h(b.service)}</td><td>${b.state === 'no_show' ? '<span class="bad">neprišiel</span>' : `${h(b.arrived || '?')}–${h(b.left || '?')}`}</td>
        <td>${b.arrived_min != null && b.left_min != null ? `${b.left_min - b.arrived_min} min <small class="muted">(plán ${b.duration_min})</small>` : '—'}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
  $('#perm-btn', m)?.addEventListener('click', async () => { await Notification.requestPermission(); renderQueue(); });
  m.onclick = (e) => {
    const b = e.target.closest('[data-q]'); if (!b) return;
    if (b.dataset.q === 'noshow' && !confirm('Označiť, že občan neprišiel?')) return;
    act(b.dataset.q, +b.dataset.id);
  };
}
