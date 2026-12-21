'use strict';
// Objednávanie na úrad – sprievodca v krokoch (inšpirované Reservio).
let DEPTS = []; let SERVICES = new Map(); let STAFF = new Map(); let NOW = null; let HORIZON = 60;
const S = { mode: 'service', deptId: null, serviceId: null, employeeId: null, empChosen: false, qty: 1, qtyChosen: false, date: null, time: null, from: null, note: '' };
// dĺžka podľa počtu kusov – rovnaký vzorec ako na serveri
const durFor = (s, q = 1) => (s?.qty_enabled ? Math.min(240, Math.ceil((s.duration_min + s.per_unit_min * (Math.min(Math.max(1, q), s.max_qty) - 1)) / 5) * 5) : s?.duration_min);
const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ' ' + (m % 60) + ' min' : ''}` : `${m} min`);
const qtyQ = () => (svc()?.qty_enabled ? `&qty=${S.qty}` : '');
const cache = new Map();
const cached = (url) => { if (!cache.has(url)) cache.set(url, api(url).catch((e) => { cache.delete(url); throw e; })); return cache.get(url); };

document.addEventListener('DOMContentLoaded', async () => {
  $$('[data-icon]').forEach((el) => { el.innerHTML = I[el.dataset.icon] || ''; });
  await initCommon();
  const data = await api('/api/departments');
  DEPTS = data.departments; NOW = data.now; HORIZON = data.horizonDays;
  for (const d of DEPTS) { for (const s of d.services) SERVICES.set(s.id, { ...s, dept: d }); for (const p of d.staff) STAFF.set(p.id, { ...p, dept: d }); }
  S.from = NOW.date;

  // Obnova rozpracovanej rezervácie (napr. po prihlásení) alebo parametre z URL
  const draft = BookingDraft.take();
  const p = new URLSearchParams(location.search);
  if (draft) Object.assign(S, draft);
  else if (p.get('service') && SERVICES.has(+p.get('service'))) { S.serviceId = +p.get('service'); S.deptId = SERVICES.get(S.serviceId).dept.id; }
  else if (p.get('employee') && STAFF.has(+p.get('employee'))) { S.mode = 'person'; S.employeeId = +p.get('employee'); S.empChosen = true; }
  else if (p.get('dept')) S.deptId = DEPTS.find((d) => d.slug === p.get('dept'))?.id ?? null;
  if (!S.deptId) S.deptId = DEPTS[0]?.id;

  $('#modes').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]'); if (!b || b.dataset.mode === S.mode) return;
    Object.assign(S, { mode: b.dataset.mode, serviceId: null, employeeId: null, empChosen: false, date: null, time: null, from: NOW.date });
    render();
  });
  render();
  if (draft) $('#steps .step:not(.done):not(.locked)')?.scrollIntoView({ block: 'center' });
});

// ------------------------------------------------------------ kroky podľa režimu
const svc = () => SERVICES.get(S.serviceId);
const emp = () => (S.employeeId ? STAFF.get(S.employeeId) : null);
const resetFrom = (key) => {
  const order = { service: ['serviceId', 'qty', 'empChosen', 'date'], person: ['empChosen', 'serviceId', 'qty', 'date'], time: ['date'] }[S.mode];
  const i = order.indexOf(key);
  for (const k of order.slice(i)) {
    if (k === 'serviceId') S.serviceId = null;
    if (k === 'qty') { S.qtyChosen = false; }
    if (k === 'empChosen') { S.empChosen = false; S.employeeId = null; }
    if (k === 'date') { S.date = null; S.time = null; }
  }
  if (S.mode === 'time') { S.serviceId = null; S.employeeId = null; S.empChosen = false; S.qty = 1; S.qtyChosen = false; }
  if (!S.serviceId) { S.qty = 1; S.qtyChosen = false; }
};

const STEPS = {
  service: [
    { key: 'serviceId', title: 'Vyberte službu', done: () => !!S.serviceId, value: () => `${svc().name}${svc().qty_enabled ? '' : ` · ${svc().duration_min} min`}`, render: renderServicePick },
    { key: 'qty', title: 'Koľko toho bude?', when: () => !!svc()?.qty_enabled, done: () => S.qtyChosen, value: () => `${S.qty} × ${svc().qty_label} · vybavenie cca ${fmtMin(durFor(svc(), S.qty))}`, render: renderQty },
    { key: 'empChosen', title: 'Kto vás vybaví', done: () => S.empChosen, value: () => emp()?.name || 'Ktokoľvek z oddelenia', render: renderEmployeePick },
    { key: 'date', title: 'Dátum a čas', done: () => !!S.time, value: () => `${fmtDay(S.date)} o ${S.time}`, render: renderDateTime },
    { key: 'confirm', title: 'Potvrdenie', done: () => false, render: renderConfirm },
  ],
  person: [
    { key: 'empChosen', title: 'Vyberte úradníka', done: () => S.empChosen && !!S.employeeId, value: () => `${emp().name} · ${emp().dept.name}`, render: renderPersonPick },
    { key: 'serviceId', title: 'Čo potrebujete vybaviť', done: () => !!S.serviceId, value: () => `${svc().name}${svc().qty_enabled ? '' : ` · ${svc().duration_min} min`}`, render: renderServiceOfPerson },
    { key: 'qty', title: 'Koľko toho bude?', when: () => !!svc()?.qty_enabled, done: () => S.qtyChosen, value: () => `${S.qty} × ${svc().qty_label} · vybavenie cca ${fmtMin(durFor(svc(), S.qty))}`, render: renderQty },
    { key: 'date', title: 'Dátum a čas', done: () => !!S.time, value: () => `${fmtDay(S.date)} o ${S.time}`, render: renderDateTime },
    { key: 'confirm', title: 'Potvrdenie', done: () => false, render: renderConfirm },
  ],
  time: [
    { key: 'date', title: 'Vyberte deň a čas', done: () => !!S.time && !!S.serviceId, value: () => `${fmtDay(S.date)} o ${S.time} · ${svc().name}${svc().qty_enabled ? ` · ${S.qty} ×` : ''}`, render: renderTimeFirst },
    { key: 'confirm', title: 'Potvrdenie', done: () => false, render: renderConfirm },
  ],
};

function render() {
  $$('#modes .mode').forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === S.mode));
  const steps = STEPS[S.mode].filter((st) => !st.when || st.when()); const box = $('#steps'); box.innerHTML = '';
  let activeFound = false;
  steps.forEach((st, i) => {
    const done = st.done(); const active = !done && !activeFound; if (active) activeFound = true;
    const el = document.createElement('section');
    el.className = 'step' + (done ? ' done' : '') + (!done && !active ? ' locked' : '');
    el.innerHTML = `<div class="step-head"><span class="step-num">${done ? '✓' : i + 1}</span><h2>${h(st.title)}</h2>${done ? '<button class="link" type="button">Zmeniť</button>' : ''}</div>
      ${done ? `<p class="step-value">${h(st.value())}</p>` : '<div class="step-body"></div>'}`;
    if (done) $('.link', el).onclick = () => { resetFrom(st.key); render(); };
    box.append(el);
    if (active) st.render($('.step-body', el));
  });
  renderSummary();
}

// ------------------------------------------------------------ krok: služba
function deptPills(onPick) {
  return `<div class="chips" role="group" aria-label="Oddelenie">${DEPTS.map((d) => `<button class="chip" type="button" data-dept="${d.id}" aria-pressed="${d.id === S.deptId}">${h(d.name)}</button>`).join('')}</div>`;
}
function serviceCard(s) {
  const who = s.staff.map((id) => STAFF.get(id)?.name).filter(Boolean).join(', ');
  return `<button class="pick" type="button" data-svc="${s.id}" aria-pressed="${s.id === S.serviceId}">
    <span class="row"><b>${h(s.name)}</b><span class="dur">${I.clock}${s.qty_enabled ? `od ${s.duration_min} min` : `${s.duration_min} min`}</span></span>
    ${s.qty_enabled ? `<small class="qty-hint">Dĺžka podľa počtu (${h(s.qty_label)}): 1 = ${fmtMin(durFor(s, 1))}, 5 = ${fmtMin(durFor(s, 5))}, 10 = ${fmtMin(durFor(s, Math.min(10, s.max_qty)))}</small>` : ''}
    ${s.description ? `<small>${h(s.description)}</small>` : ''}<small>${h(who)}${s.price_note ? ' · ' + h(s.price_note) : ''}</small>
    ${s.files?.length ? `<small class="files-hint">${I.doc}Tlačivá na stiahnutie: ${s.files.length}</small>` : ''}</button>`;
}
function renderServicePick(body) {
  const d = DEPTS.find((x) => x.id === S.deptId);
  body.innerHTML = deptPills() + `<p class="small muted">${h(d?.description || '')}</p><div class="pick-grid">${(d?.services || []).map(serviceCard).join('') || '<div class="empty">Toto oddelenie zatiaľ nemá služby na objednanie.</div>'}</div>`;
  body.addEventListener('click', (e) => {
    const dp = e.target.closest('[data-dept]'); if (dp) { S.deptId = +dp.dataset.dept; render(); return; }
    const sv = e.target.closest('[data-svc]'); if (sv) { S.serviceId = +sv.dataset.svc; const s = svc();
      if (s.staff.length === 1) { S.employeeId = s.staff[0]; S.empChosen = true; } // jediný človek → krok preskočíme
      render(); }
  });
}
function renderEmployeePick(body) {
  const s = svc();
  body.innerHTML = `<div class="pick-grid">
    <button class="pick person-pick" type="button" data-emp="0"><span class="avatar">${I.sparkle}</span><span><b>Ktokoľvek</b><br><small>Najviac voľných termínov</small></span></button>
    ${s.staff.map((id) => STAFF.get(id)).filter(Boolean).map((p) => `<button class="pick person-pick" type="button" data-emp="${p.id}">${avatar(p)}<span><b>${h(p.name)}</b><br><small>${h(p.title || '')}</small></span></button>`).join('')}</div>`;
  $$('.avatar svg', body).forEach((svg) => svg.setAttribute('width', 20));
  body.addEventListener('click', (e) => { const b = e.target.closest('[data-emp]'); if (!b) return; S.employeeId = +b.dataset.emp || null; S.empChosen = true; render(); });
}

// ------------------------------------------------------------ krok: osoba
function renderPersonPick(body) {
  body.innerHTML = DEPTS.map((d) => d.staff.length ? `<h4 class="kicker">${h(d.name)}</h4><div class="pick-grid">${d.staff.map((p) =>
    `<button class="pick person-pick" type="button" data-emp="${p.id}">${avatar(p, 'lg')}<span><b>${h(p.name)}</b><br><small>${h(p.title || '')}</small><br><small>${p.services.length} ${p.services.length === 1 ? 'služba' : p.services.length < 5 ? 'služby' : 'služieb'}</small></span></button>`).join('')}</div><br>` : '').join('');
  body.addEventListener('click', (e) => { const b = e.target.closest('[data-emp]'); if (!b) return; S.employeeId = +b.dataset.emp; S.empChosen = true; render(); });
}
function renderServiceOfPerson(body) {
  const p = emp(); const list = p.services.map((id) => SERVICES.get(id)).filter(Boolean);
  body.innerHTML = `<div class="pick-grid">${list.map(serviceCard).join('') || '<div class="empty">Táto osoba zatiaľ nemá služby na objednanie.</div>'}</div>`;
  body.addEventListener('click', (e) => { const b = e.target.closest('[data-svc]'); if (!b) return; S.serviceId = +b.dataset.svc; S.deptId = svc().dept.id; render(); });
}

// ------------------------------------------------------------ krok: počet kusov
function renderQty(body) {
  const s = svc(); const presets = [1, 2, 3, 5, 10, 20, 30].filter((n) => n <= s.max_qty);
  const draw = () => {
    body.innerHTML = `<p>Môže sa stať, že nepôjde o jeden kus. Uveďte <strong>${h(s.qty_label)}</strong> – termín vám rezervujeme tak dlhý, aby ste nečakali ani vy, ani ďalší za vami.</p>
      <div class="qty-row"><div class="stepper" role="group" aria-label="${h(s.qty_label)}"><button type="button" data-d="-1" aria-label="Menej" ${S.qty <= 1 ? 'disabled' : ''}>−</button>
        <input type="number" id="qty-in" min="1" max="${s.max_qty}" value="${S.qty}" inputmode="numeric" aria-label="${h(s.qty_label)}"><button type="button" data-d="1" aria-label="Viac" ${S.qty >= s.max_qty ? 'disabled' : ''}>+</button></div>
        <div class="qty-dur"><small>Vybavenie potrvá približne</small><b>${fmtMin(durFor(s, S.qty))}</b></div></div>
      <div class="chips">${presets.map((n) => `<button class="chip" type="button" data-n="${n}" aria-pressed="${n === S.qty}">${n}</button>`).join('')}</div>
      <p class="hint">Maximálne ${s.max_qty} na jednu rezerváciu. Ak máte viac, rezervujte si dva termíny alebo zavolajte na úrad.</p>
      <button class="btn btn-primary" type="button" id="qty-ok">Pokračovať</button>`;
  };
  const setQ = (n) => { S.qty = Math.min(Math.max(1, n || 1), s.max_qty); draw(); };
  draw();
  body.onclick = (e) => {
    const d = e.target.closest('[data-d]'); if (d) return setQ(S.qty + +d.dataset.d);
    const n = e.target.closest('[data-n]'); if (n) return setQ(+n.dataset.n);
    if (e.target.closest('#qty-ok')) { S.qtyChosen = true; cache.clear(); render(); }
  };
  body.onchange = (e) => { if (e.target.id === 'qty-in') setQ(parseInt(e.target.value, 10)); };
}

// ------------------------------------------------------------ krok: dátum a čas
function dateStrip(days, { prevDisabled, nextDisabled }) {
  return `<div class="dates"><button class="nav-arrow" type="button" data-shift="-7" aria-label="Predchádzajúci týždeň" ${prevDisabled ? 'disabled' : ''}>‹</button>
    <div class="dates-scroll">${days.map((d) => `<button class="day" type="button" data-date="${d.date}" aria-pressed="${d.date === S.date}" ${d.disabled ? 'disabled' : ''} aria-label="${h(fmtDay(d.date))}${d.label ? ', ' + h(d.label) : ''}">
      <small>${DAYS_SHORT[wdOf(d.date)]}</small><b>${+d.date.slice(8)}</b><i>${h(d.label || '')}</i></button>`).join('')}</div>
    <button class="nav-arrow" type="button" data-shift="7" aria-label="Ďalší týždeň" ${nextDisabled ? 'disabled' : ''}>›</button></div>`;
}
const lastFrom = () => addDaysStr(NOW.date, HORIZON - 13);
function slotGroups(slots, picked) {
  const am = slots.filter((t) => t < '12:00'); const pm = slots.filter((t) => t >= '12:00');
  const grp = (title, arr) => arr.length ? `<div class="slots-group"><h4>${title}</h4><div class="slots">${arr.map((t) => `<button class="slot" type="button" data-time="${t}" aria-pressed="${t === picked}">${t}</button>`).join('')}</div></div>` : '';
  return grp('Dopoludnia', am) + grp('Popoludní', pm);
}
async function renderDateTime(body) {
  body.innerHTML = '<p class="muted small">Hľadám voľné termíny…</p>';
  const s = svc(); const empQ = (S.employeeId ? `&employee=${S.employeeId}` : '') + qtyQ();
  const { days } = await cached(`/api/booking/availability?service=${s.id}${empQ}&from=${S.from}&days=14`);
  if (!S.date || !days.some((d) => d.date === S.date)) S.date = days.find((d) => d.free)?.date || null;
  const strip = days.map((d) => ({ date: d.date, disabled: !d.free, label: d.closed ? 'zatvorené' : d.free ? `${d.free} voľ.` : wdOf(d.date) > 5 ? '' : 'plné' }));
  body.innerHTML = dateStrip(strip, { prevDisabled: S.from <= NOW.date, nextDisabled: S.from >= lastFrom() }) + '<div id="slot-box"></div>';
  body.onclick = (e) => {
    const sh = e.target.closest('[data-shift]'); if (sh) { const n = addDaysStr(S.from, +sh.dataset.shift); S.from = n < NOW.date ? NOW.date : n > lastFrom() ? lastFrom() : n; S.date = null; renderDateTime(body); return; }
    const dy = e.target.closest('[data-date]'); if (dy) { S.date = dy.dataset.date; S.time = null; renderDateTime(body); return; }
    const sl = e.target.closest('[data-time]'); if (sl) { S.time = sl.dataset.time; render(); }
  };
  const box = $('#slot-box', body);
  if (!S.date) { box.innerHTML = '<div class="empty">V týchto dňoch nie je voľný termín. Skúste ďalší týždeň ›</div>'; return; }
  const { slots } = await cached(`/api/booking/slots?service=${s.id}${empQ}&date=${S.date}`);
  box.innerHTML = `<p class="small muted">${h(fmtDay(S.date))} · vybavenie trvá približne ${fmtMin(durFor(s, S.qty))}${s.qty_enabled ? ` (${S.qty} × ${h(s.qty_label)})` : ''}</p>` + (slotGroups(slots.map((x) => x.time), S.time) || '<div class="empty">Tento deň je už obsadený.</div>');
}

// ------------------------------------------------------------ režim: podľa termínu
async function renderTimeFirst(body) {
  const days = []; for (let i = 0; i < 14; i++) { const d = addDaysStr(S.from, i); days.push({ date: d, disabled: wdOf(d) > 5, label: '' }); }
  if (!S.date || !days.some((d) => d.date === S.date && !d.disabled)) S.date = days.find((d) => !d.disabled).date;
  body.innerHTML = `<div class="chips" role="group" aria-label="Oddelenie"><button class="chip" type="button" data-dept="0" aria-pressed="${!S.timeDept}">Všetky oddelenia</button>${DEPTS.map((d) => `<button class="chip" type="button" data-dept="${d.id}" aria-pressed="${d.id === S.timeDept}">${h(d.name)}</button>`).join('')}</div><br>`
    + dateStrip(days, { prevDisabled: S.from <= NOW.date, nextDisabled: S.from >= lastFrom() }) + '<div id="day-box"><p class="muted small">Načítavam…</p></div>';
  body.onclick = (e) => {
    const dp = e.target.closest('[data-dept]'); if (dp) { S.timeDept = +dp.dataset.dept || null; renderTimeFirst(body); return; }
    const sh = e.target.closest('[data-shift]'); if (sh) { const n = addDaysStr(S.from, +sh.dataset.shift); S.from = n < NOW.date ? NOW.date : n > lastFrom() ? lastFrom() : n; S.date = null; renderTimeFirst(body); return; }
    const dy = e.target.closest('[data-date]'); if (dy) { S.date = dy.dataset.date; renderTimeFirst(body); return; }
    const more = e.target.closest('[data-more]'); if (more) { more.closest('.day-service').classList.add('expanded'); more.remove(); $$('.slot[hidden]', more.closest('.day-service') || body).forEach((x) => { x.hidden = false; }); return; }
    const sl = e.target.closest('[data-time]'); if (sl) {
      S.serviceId = +sl.dataset.svc; S.deptId = svc().dept.id; S.time = sl.dataset.time; S.employeeId = null; S.empChosen = true;
      S.qty = +($(`[data-qty="${S.serviceId}"]`, body)?.value || 1); S.qtyChosen = true; render();
    }
  };
  body.onchange = async (e) => {
    const sel = e.target.closest('[data-qty]'); if (!sel) return;
    const id = +sel.dataset.qty; const box = $(`[data-slots="${id}"]`, body);
    const { slots, duration } = await cached(`/api/booking/slots?service=${id}&date=${S.date}&qty=${sel.value}`);
    box.innerHTML = slots.map((x) => `<button class="slot" type="button" data-svc="${id}" data-time="${x.time}">${x.time}</button>`).join('') || `<small class="muted">Na ${fmtMin(duration)} v tento deň nie je voľno.</small>`;
    box.parentElement.querySelector('[data-more]')?.parentElement.remove();
  };
  const { services } = await cached(`/api/booking/day?date=${S.date}${S.timeDept ? '&department=' + S.timeDept : ''}`);
  const withSlots = services.filter((s) => s.slots.length);
  $('#day-box', body).innerHTML = `<p class="small muted">${h(fmtDay(S.date))} – vyberte čas pri službe, ktorú potrebujete.</p><div class="day-services">` + (withSlots.map((s) => `<div class="day-service">
      <header><span><strong>${h(s.name)}</strong><br><small class="muted">${h(SERVICES.get(s.id)?.dept.name || '')}</small></span>${s.qty_enabled ? qtySelect(s.id) : `<span class="dur">${I.clock}${s.duration_min} min</span>`}</header>
      <div class="slots" data-slots="${s.id}">${s.slots.map((t, i) => `<button class="slot" type="button" data-svc="${s.id}" data-time="${t}" ${i >= 12 ? 'hidden' : ''}>${t}</button>`).join('')}</div>
      ${s.slots.length > 12 ? `<p><button class="btn btn-ghost btn-sm" type="button" data-more>+ ďalších ${s.slots.length - 12} časov</button></p>` : ''}</div>`).join('') || '<div class="empty">V tento deň nie sú voľné termíny. Skúste iný deň.</div>') + '</div>';
}

function qtySelect(id) {
  const s = SERVICES.get(id); const opts = [1, 2, 3, 5, 10, 15, 20, 30, 50].filter((n) => n <= s.max_qty);
  return `<label class="qty-select"><span class="visually-hidden">${h(s.qty_label)}</span><select data-qty="${id}">${opts.map((n) => `<option value="${n}">${n} × · ${fmtMin(durFor(s, n))}</option>`).join('')}</select></label>`;
}

// Documents to bring: the service's text, items separated by a semicolon or a new line (same rule as the office tablet).
const reqItems = (s) => String(s || '').split(/[;\n]+/).map((x) => x.trim().replace(/\.$/, '')).filter(Boolean).map((x) => x[0].toUpperCase() + x.slice(1));
// Forms of the service to download (uploaded by the department); anyone may download them.
const filesBox = (files, intro = 'Tlačivá na stiahnutie') => (files?.length ? `<div class="req files-box"><strong>${intro}:</strong><ul class="req-list">
  ${files.map((f) => `<li><a href="/api/service-files/${encodeURIComponent(f.id)}" download>${I.doc}${h(f.title)}</a> <small class="muted">(${h(f.ext.toUpperCase())}, ${fmtBytes(f.size)})</small></li>`).join('')}</ul>
  <small class="muted">Vyplnené tlačivá si prineste so sebou, vybavenie bude rýchlejšie.</small></div>` : '');
const reqList = (s) => `<ul class="req-list">${reqItems(s).map((x) => `<li>${h(x)}</li>`).join('')}</ul>`;

// ------------------------------------------------------------ krok: potvrdenie
function renderConfirm(body) {
  const s = svc();
  body.innerHTML = `${reqItems(s.requirements).length ? `<div class="req"><strong>Čo si priniesť na úrad:</strong>${reqList(s.requirements)}
      <label class="check"><input type="checkbox" id="b-docs-ack"> Rozumiem, čo si mám k vybaveniu priniesť</label></div>` : ''}
    ${filesBox(s.files)}
    <div class="field"><label for="b-note">Poznámka pre úradníka <span class="muted">(nepovinné)</span></label><textarea id="b-note" rows="2" maxlength="500" placeholder="Napr. ide o dve listiny, prídem s manželkou…">${h(S.note)}</textarea></div>
    ${session.user
      ? `<button class="btn btn-primary" type="button" id="b-confirm">${I.check}Záväzne objednať</button><p class="hint">Objednávate sa ako ${h(session.user.name)}. Termín môžete zrušiť v časti Môj účet najneskôr 2 hodiny vopred.</p>`
      : `<p class="small">Na dokončenie sa prihláste. Vybraný termín si zapamätáme.</p><div class="chips"><button class="btn btn-primary" type="button" data-login="">Prihlásiť sa a dokončiť</button><button class="btn btn-ghost" type="button" data-login="#registracia">Nemám konto – registrovať</button></div>`}`;
  $('#b-note', body).addEventListener('input', (e) => { S.note = e.target.value; });
  $$('[data-login]', body).forEach((b) => b.addEventListener('click', () => {
    BookingDraft.save(S);
    location.href = '/prihlasenie?next=/objednat' + b.dataset.login;
  }));
  $('#b-confirm', body)?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try {
      const b = await api('/api/bookings', { method: 'POST', body: { service_id: S.serviceId, employee_id: S.employeeId, date: S.date, time: S.time, note: S.note, quantity: S.qty, docs_ack: $('#b-docs-ack', body)?.checked ?? true } });
      showSuccess(b);
    } catch (ex) {
      toast(ex.message, true); e.currentTarget.disabled = false;
      if (/voľný/.test(ex.message)) { cache.clear(); S.time = null; render(); }
    }
  });
}

function showSuccess(b) {
  $('#modes').hidden = true;
  $('#steps').innerHTML = `<section class="step success"><div class="big-check">${I.check}</div><h2>Termín je rezervovaný!</h2>
    <p class="muted">${h(fmtDay(b.date))} o <strong>${h(b.start)}</strong> · ${h(b.service)}${b.qty_enabled ? ` · ${b.quantity} × ${h(b.qty_label)}` : ''}<br>rezervované ${h(b.start)}–${h(b.end)}</p>
    <div class="code" aria-label="Kód rezervácie">${h(b.code)}</div>
    <p class="small">Vybaví vás: <strong>${h(b.employee || '')}</strong>${b.employee_title ? ', ' + h(b.employee_title) : ''}<br>${h(b.department)}</p>
    ${reqItems(b.requirements).length ? `<div class="req"><strong>Nezabudnite si priniesť:</strong>${reqList(b.requirements)}</div>` : ''}
    ${filesBox(SERVICES.get(b.service_id)?.files)}
    <div class="req push-offer" id="push-offer"><strong>Chcete vedieť, ak sa vybavovanie pred vami natiahne?</strong> Pošleme vám upozornenie s novým časom, aby ste nemuseli čakať na chodbe.<br><button class="btn btn-primary btn-sm" type="button" id="push-enable">${I.bell}Zapnúť upozornenia</button></div>
    <div class="chips"><button class="btn btn-primary" type="button" id="ics">${I.calendar}Pridať do kalendára</button><a class="btn btn-ghost" href="/ucet#terminy">Moje termíny</a><a class="btn btn-ghost" href="/objednat">Nová rezervácia</a></div></section>`;
  $('#ics').onclick = () => downloadIcs(b);
  Push.current().then((sub) => { if (sub) $('#push-offer').hidden = true; }).catch(() => {});
  $('#push-enable').onclick = async () => { try { await Push.enable(); $('#push-offer').innerHTML = '✓ Upozornenia sú zapnuté.'; } catch (e) { toast(e.message, true); } };
  $('#summary').hidden = true;
  scrollTo({ top: 0, behavior: 'smooth' });
}

// ------------------------------------------------------------ súhrn
function renderSummary() {
  const s = svc(); const p = emp();
  const rows = [];
  if (s) rows.push([I.list, 'Služba', `${s.name}`, `${s.dept.name} · ${fmtMin(durFor(s, S.qty))}`]);
  if (s?.qty_enabled && (S.qtyChosen || S.mode === 'time')) rows.push([I.doc, 'Počet', `${S.qty} × ${s.qty_label}`, '']);
  else if (S.mode === 'service' && S.deptId) rows.push([I.home, 'Oddelenie', DEPTS.find((d) => d.id === S.deptId)?.name || '', '']);
  if (S.empChosen || p) rows.push([I.user, 'Vybaví', p ? p.name : 'Ktokoľvek z oddelenia', p?.title || '']);
  if (S.date && S.time) rows.push([I.calendar, 'Termín', fmtDay(S.date), `o ${S.time}`]);
  if (s?.price_note) rows.push([I.coin, 'Poplatok', s.price_note, '']);
  $('#summary').innerHTML = `<h3>Vaša rezervácia</h3>` + (rows.length
    ? `<div class="summary-list">${rows.map(([ic, k, v, sub]) => `<div>${ic}<span><small>${k}</small><strong>${h(v)}</strong>${sub ? `<small>${h(sub)}</small>` : ''}</span></div>`).join('')}</div>`
    : '<p class="summary-empty">Zatiaľ nič nevybrané. Začnite výberom vľavo.</p>')
    + `<p class="hint">${I.shield.replace('<svg', '<svg width="14" class="inline-ico"')} Údaje o rezervácii vidí iba oddelenie, ktoré vás vybaví. Po 12 mesiacoch sa anonymizujú.</p>`;
}
