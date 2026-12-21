// Office tablet: booking without an account (name + phone), step by step with large buttons.
// Uses the public availability API; only the final booking needs the tablet's key (kioskApi from kiosk.js).
'use strict';
const TB_PAGE = 14; // days per page; arrows move by a page up to the booking horizon (same as the web)
// the service's "what to bring" text: items separated by a semicolon or a new line
const tbDocs = (s) => String(s || '').split(/[;\n]+/).map((x) => x.trim().replace(/\.$/, '')).filter(Boolean).map((x) => x[0].toUpperCase() + x.slice(1));
const tbAddDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const tbEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tbDay = (d, opts = { weekday: 'long', day: 'numeric', month: 'numeric' }) => new Date(`${d}T12:00:00Z`).toLocaleDateString('sk-SK', { ...opts, timeZone: 'UTC' });
const TB_STEPS = { dept: 'Krok 1 z 5: vyberte oddelenie', svc: 'Krok 2 z 5: vyberte, čo potrebujete vybaviť', day: 'Krok 3 z 5: vyberte deň', time: 'Krok 4 z 5: vyberte čas', form: 'Krok 5 z 5: vaše meno a telefón', done: 'Hotovo' };
const TB_BACK = { svc: 'dept', day: 'svc', time: 'day', form: 'time' };
let TB = { step: 'dept' };
let tbDeps = null; let tbDepsAt = 0; let tbToday = null; let tbHorizon = 60;

function tbError(msg) {
  const el = $k('tb-error'); el.textContent = msg || ''; el.hidden = !msg;
  if (msg) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function tbDepartments() {
  if (!tbDeps || Date.now() - tbDepsAt > 5 * 60_000) {
    const r = await kioskApi('/api/departments');
    tbDeps = r.departments.filter((d) => d.services.length);
    tbHorizon = r.horizonDays; tbToday = r.now.date;
    tbDepsAt = Date.now();
  }
  return tbDeps;
}

async function tbRender() {
  tbError('');
  const body = $k('tb-body');
  $k('tb-step').textContent = TB_STEPS[TB.step];
  $k('tb-back').hidden = !TB_BACK[TB.step];
  $k('tb-restart').hidden = TB.step === 'dept';
  $k('tb-title').textContent = TB.step === 'done' ? 'Termín je objednaný' : 'Objednať sa na úrad';
  try {
    if (TB.step === 'dept') {
      const deps = await tbDepartments();
      body.innerHTML = deps.length ? `<div class="tb-grid">${deps.map((d) => `<button class="tb-tile" type="button" data-dept="${d.id}"><b>${tbEsc(d.name)}</b>${d.location ? `<span>${tbEsc(d.location)}</span>` : ''}</button>`).join('')}</div>`
        : '<p class="muted">Na tablete sa zatiaľ nedá objednať. Obráťte sa na pracovníka úradu.</p>';
    } else if (TB.step === 'svc') {
      const d = tbDeps.find((x) => x.id === TB.deptId);
      body.innerHTML = `<p class="tb-pick">${tbEsc(d.name)}</p><div class="tb-grid">${d.services.map((s) => `<button class="tb-tile" type="button" data-svc="${s.id}"><b>${tbEsc(s.name)}</b><span>približne ${s.duration_min} min${s.price_note ? ` · ${tbEsc(s.price_note)}` : ''}</span></button>`).join('')}</div>`;
    } else if (TB.step === 'day') {
      const s = TB.svc;
      await tbDepartments(); // refreshes today's date when the cache is older than 5 minutes
      const from = tbAddDays(tbToday, TB.dayOffset);
      const days = Math.min(TB_PAGE, tbHorizon - TB.dayOffset + 1);
      const a = await kioskApi(`/api/booking/availability?service=${s.id}&from=${from}&days=${days}&qty=${TB.qty}`);
      const last = a.days[a.days.length - 1].date;
      body.innerHTML = `<p class="tb-pick">${tbEsc(s.name)} · približne ${a.duration} min</p>
        ${s.qty_enabled ? `<div class="tb-qty"><span>${tbEsc(s.qty_label || 'Počet')}</span><button class="btn btn-ghost tb-nav" type="button" data-qty="-1" aria-label="Menej">−</button><b>${TB.qty}</b><button class="btn btn-ghost tb-nav" type="button" data-qty="1" aria-label="Viac">+</button></div>` : ''}
        <div class="tb-pager">
          <button class="btn btn-ghost tb-nav" type="button" data-page="-1" ${TB.dayOffset > 0 ? '' : 'disabled'}>← Späť o 14 dní</button>
          <b>${tbEsc(tbDay(from, { day: 'numeric', month: 'numeric' }))} – ${tbEsc(tbDay(last, { day: 'numeric', month: 'numeric', year: 'numeric' }))}</b>
          <button class="btn btn-ghost tb-nav" type="button" data-page="1" ${TB.dayOffset + TB_PAGE <= tbHorizon ? '' : 'disabled'}>Ďalej o 14 dní →</button>
        </div>
        <div class="tb-grid tb-days">${a.days.map((x) => `<button class="tb-tile" type="button" data-day="${x.date}" ${x.free ? '' : 'disabled'}><b>${tbEsc(tbDay(x.date))}</b><span>${x.closed ? tbEsc(x.closed) : x.free ? `${x.free} voľných termínov` : 'bez voľných termínov'}</span></button>`).join('')}</div>`;
    } else if (TB.step === 'time') {
      const r = await kioskApi(`/api/booking/slots?service=${TB.svc.id}&date=${TB.date}&qty=${TB.qty}`);
      body.innerHTML = `<p class="tb-pick">${tbEsc(TB.svc.name)} · ${tbEsc(tbDay(TB.date))}</p>
        ${r.slots.length ? `<div class="tb-grid tb-times">${r.slots.map((x) => `<button class="tb-tile tb-time" type="button" data-time="${x.time}"><b>${x.time}</b></button>`).join('')}</div>` : '<p class="muted">V tento deň už nie je voľný termín. Vráťte sa a vyberte iný deň.</p>'}`;
    } else if (TB.step === 'form') {
      body.innerHTML = `<p class="tb-pick">${tbEsc(TB.svc.name)} · ${tbEsc(tbDay(TB.date))} o ${TB.time}</p>
        <form class="tb-form" id="tb-form" novalidate autocomplete="off">
          ${tbDocs(TB.svc.requirements).length ? `<div class="tb-docs"><h2>Čo si priniesť na úrad</h2>
            <ul>${tbDocs(TB.svc.requirements).map((d) => `<li>${tbEsc(d)}</li>`).join('')}</ul>
            <label class="tb-check"><input type="checkbox" id="tb-docs-ack"> Rozumiem, čo si mám k vybaveniu priniesť</label></div>`
          : '<p class="tb-docs">K tejto službe nie sú potrebné žiadne doklady.</p>'}
          ${tbFiles(TB.svc)}
          <label for="tb-name">Meno a priezvisko</label><input id="tb-name" maxlength="120" autocomplete="off" required>
          <label for="tb-phone">Telefónne číslo</label><input id="tb-phone" type="tel" inputmode="tel" maxlength="20" autocomplete="off" placeholder="0901 234 567" required>
          <p class="small muted">Obec Ruskov spracúva vaše meno a telefónne číslo, aby vás mohla vybaviť v objednanom čase a v prípade zmeny vám zavolať. Údaje vidia iba pracovníci úradu a vymažú sa najneskôr 365 dní po termíne. Podrobnosti nájdete na webe obce v časti Ochrana osobných údajov.</p>
          <label class="tb-check"><input type="checkbox" id="tb-ack"> Prečítal(a) som si informáciu o spracovaní údajov</label>
          <button class="btn btn-primary tb-submit" type="submit">Záväzne objednať</button>
        </form>`;
      $k('tb-form').addEventListener('submit', tbSubmit);
      tbLoadQr();
    } else if (TB.step === 'done') {
      const r = TB.result;
      body.innerHTML = `<div class="kiosk-card tb-done">
        <p class="muted">Váš kód termínu – odfoťte si ho alebo zapíšte:</p>
        <div class="tb-code">${tbEsc(r.code)}</div>
        <p class="tb-pick">${tbEsc(r.service)}<br>${tbEsc(tbDay(r.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))} o ${tbEsc(r.start)}</p>
        <p>${tbEsc(r.department)}${r.location ? ` · ${tbEsc(r.location)}` : ''}${r.employee ? ` · ${tbEsc(r.employee)}` : ''}</p>
        ${r.requirements ? `<p class="small"><strong>Prineste si:</strong> ${tbEsc(r.requirements)}</p>` : ''}
        ${tbFiles(TB.svc)}
        <p class="small muted">Ak nemôžete prísť, zavolajte na obecný úrad.</p>
        <button class="btn btn-primary tb-submit" type="button" id="tb-finish">Hotovo</button></div>`;
      $k('tb-finish').addEventListener('click', () => TabletBooking.reset());
      tbLoadQr();
    }
  } catch (e) { tbError(e.message); }
}

// Forms to download: the tablet only shows their names and a QR code for the citizen's own phone.
function tbFiles(svc) {
  const files = svc.files || [];
  if (!files.length) return '';
  return `<div class="tb-files"><div><h2>Tlačivá na stiahnutie</h2>
    <ul>${files.map((f) => `<li>${tbEsc(f.title)} <small class="muted">(${tbEsc(f.ext.toUpperCase())})</small></li>`).join('')}</ul>
    <p class="small muted">Naskenujte QR kód mobilom a tlačivá si stiahnite. Vyplnené ich prineste so sebou.</p></div>
    <div class="tb-qr" data-qr="${svc.id}" aria-label="QR kód na stránku s tlačivami"></div></div>`;
}
async function tbLoadQr() {
  const el = document.querySelector('[data-qr]');
  if (!el) return;
  try { el.innerHTML = (await kioskApi(`/api/services/${el.dataset.qr}/files/qr`)).svg; } catch { el.remove(); }
}

async function tbSubmit(ev) {
  ev.preventDefault();
  const btn = ev.target.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    TB.result = await kioskApi('/api/tablet/bookings', { service_id: TB.svc.id, date: TB.date, time: TB.time, quantity: TB.qty, name: $k('tb-name').value, phone: $k('tb-phone').value, info_ack: $k('tb-ack').checked, docs_ack: $k('tb-docs-ack')?.checked ?? true });
    TB.step = 'done'; tbRender();
  } catch (e) {
    btn.disabled = false; tbError(e.message);
    if (/už nie je voľný|nestačí/.test(e.message)) { TB.step = 'time'; await tbRender(); tbError(e.message); }
  }
}

$k('tb-body').addEventListener('click', (e) => {
  const t = e.target.closest('button'); if (!t || t.disabled) return;
  if (t.dataset.dept) { TB.deptId = Number(t.dataset.dept); TB.step = 'svc'; }
  else if (t.dataset.svc) { TB.svc = tbDeps.find((d) => d.id === TB.deptId).services.find((s) => s.id === Number(t.dataset.svc)); TB.qty = 1; TB.dayOffset = 0; TB.step = 'day'; }
  else if (t.dataset.page) { TB.dayOffset = Math.max(0, TB.dayOffset + Number(t.dataset.page) * TB_PAGE); }
  else if (t.dataset.qty) { TB.qty = Math.min(Math.max(1, TB.qty + Number(t.dataset.qty)), TB.svc.max_qty || 1); }
  else if (t.dataset.day) { TB.date = t.dataset.day; TB.step = 'time'; }
  else if (t.dataset.time) { TB.time = t.dataset.time; TB.step = 'form'; }
  else return;
  tbRender();
});
$k('tb-back').addEventListener('click', () => { if (TB_BACK[TB.step]) { TB.step = TB_BACK[TB.step]; tbRender(); } });
$k('tb-restart').addEventListener('click', () => TabletBooking.reset());

const TabletBooking = {
  reset() { TB = { step: 'dept', qty: 1 }; tbRender(); },
  isAtStart: () => TB.step === 'dept',
};
