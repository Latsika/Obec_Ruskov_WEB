'use strict';
// Administrácia objednávok: kalendár zamestnanca, služby oddelenia, pracovný čas.
const CAL = { from: null, employee: '', department: '' };
const DAY_START = 7 * 60, DAY_END = 18 * 60; // zobrazený rozsah kalendára
const mondayOf = (date) => addDaysStr(date, 1 - wdOf(date));
const STATUS_SK = { booked: 'Objednané', done: 'Vybavené', cancelled: 'Zrušené', no_show: 'Neprišiel' };
const todayStr = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Bratislava' });

// ------------------------------------------------------------ KALENDÁR
VIEWS.calendar = async function () {
  CAL.from = CAL.from || mondayOf(todayStr());
  const to = addDaysStr(CAL.from, 4);
  const [data, meta, hrs] = await Promise.all([
    api(`/api/staff/bookings?from=${CAL.from}&to=${to}${CAL.employee ? '&employee=' + CAL.employee : ''}${CAL.department ? '&department=' + CAL.department : ''}`),
    api('/api/staff/services'), api('/api/staff/hours'),
  ]);
  const closures = new Map(hrs.closures.map((c) => [c.date, c.reason]));
  // pri viacerých oddeleniach prepínač „Všetky moje oddelenia / jedno oddelenie“; kolegovia podľa zvoleného oddelenia
  const colleagues = meta.colleagues.filter((c) => !CAL.department || c.departments.includes(+CAL.department));
  const empIndex = new Map(colleagues.map((c, i) => [c.id, i % 4]));
  const days = [0, 1, 2, 3, 4].map((i) => addDaysStr(CAL.from, i));
  const todays = data.bookings.filter((b) => b.date === data.now.date && b.status === 'booked');
  const next = todays.find((b) => b.start_min >= data.now.min);

  main().innerHTML = `<h1>Kalendár objednávok</h1>
    <p class="muted">${todays.length ? `Dnes máte <strong>${todays.length}</strong> ${todays.length === 1 ? 'objednávku' : todays.length < 5 ? 'objednávky' : 'objednávok'}${next ? `, najbližšia o <strong>${h(next.start)}</strong> – ${h(next.service)}` : ''}.` : 'Dnes nemáte žiadne objednávky.'}</p>
    <div class="cal-toolbar">
      <button class="btn btn-ghost btn-sm" data-nav="-7" aria-label="Predchádzajúci týždeň">‹</button>
      <button class="btn btn-ghost btn-sm" data-nav="0">Tento týždeň</button>
      <button class="btn btn-ghost btn-sm" data-nav="7" aria-label="Ďalší týždeň">›</button>
      <h2>${h(fmtDay(CAL.from, { day: 'numeric', month: 'long' }))} – ${h(fmtDay(to, { day: 'numeric', month: 'long', year: 'numeric' }))}</h2>
      ${meta.departments.length > 1 ? `<select id="cal-dept" aria-label="Oddelenie"><option value="">${session.user.role === 'admin' ? 'Všetky oddelenia' : 'Všetky moje oddelenia'}</option>${meta.departments.map((d) => `<option value="${d.id}" ${String(d.id) === String(CAL.department) ? 'selected' : ''}>${h(d.name)}</option>`).join('')}</select>` : ''}
      <select id="cal-emp" aria-label="Zamestnanec"><option value="">Všetci kolegovia</option>${colleagues.map((c) => `<option value="${c.id}" ${String(c.id) === String(CAL.employee) ? 'selected' : ''}>${h(c.name)}</option>`).join('')}</select>
      <button class="btn btn-primary btn-sm" id="phone-book">${I.phone}Zapísať telefonickú objednávku</button>
    </div>
    <div class="cal-wrap"><div class="cal" id="cal">
      <div class="cal-head"></div>${days.map((d) => `<div class="cal-head ${d === data.now.date ? 'today' : ''}">${h(fmtDay(d, { weekday: 'long' }))}<small>${h(fmtDay(d, { day: 'numeric', month: 'numeric' }))}</small></div>`).join('')}
      <div class="cal-times" id="cal-times"></div>${days.map((d) => `<div class="cal-col ${closures.has(d) ? 'closed' : ''}" data-day="${d}">${closures.has(d) ? `<div class="closed-label">Úrad zatvorený<br>${h(closures.get(d))}</div>` : ''}</div>`).join('')}
    </div></div>
    <p class="small muted block-sm">Farba = zamestnanec · modrá = telefonická objednávka · sivá = vybavené. Kliknite na termín pre detail.</p>`;

  const height = DAY_END - DAY_START; // 1 minúta = 1 px
  const times = $('#cal-times'); times.style.height = height + 'px';
  for (let m = DAY_START; m <= DAY_END; m += 60) { const s = document.createElement('span'); s.textContent = `${m / 60}:00`; s.style.top = (m - DAY_START) + 'px'; times.append(s); }
  for (const col of $$('.cal-col')) {
    col.style.height = height + 'px';
    const list = data.bookings.filter((b) => b.date === col.dataset.day);
    const emps = [...new Set(list.map((b) => b.employee_id))];
    for (const b of list) {
      const ev = document.createElement('button');
      const lane = emps.indexOf(b.employee_id); const lanes = emps.length || 1;
      ev.className = `ev ${b.status !== 'booked' ? b.status : b.guest_name ? 'guest' : 'ec-' + (empIndex.get(b.employee_id) ?? 0)}`;
      ev.style.top = (b.start_min - DAY_START) + 'px'; ev.style.height = Math.max(22, b.end_min - b.start_min) + 'px';
      ev.style.left = `calc(${(lane / lanes) * 100}% + 3px)`; ev.style.width = `calc(${100 / lanes}% - 6px)`; ev.style.right = 'auto';
      ev.dataset.id = b.id;
      const real = b.arrived ? ` · ▶ ${b.arrived}${b.left ? '–' + b.left : ''}` : b.delay ? ` · ~${b.est_start} (+${b.delay})` : '';
      ev.innerHTML = `<b>${h(b.start)} ${h(b.citizen || b.guest_name || '')}</b>${h(b.service)}${b.qty_enabled ? ` ×${b.quantity}` : ''}${h(real)}`;
      if (b.arrived && !b.left) ev.classList.add('serving');
      ev.title = `${b.start}–${b.end} ${b.service} (${b.employee || ''})`;
      col.append(ev);
    }
    if (col.dataset.day === data.now.date && data.now.min > DAY_START && data.now.min < DAY_END) {
      const ln = document.createElement('div'); ln.className = 'now-line'; ln.style.top = (data.now.min - DAY_START) + 'px'; col.append(ln);
    }
  }
  const cal = $('#cal'); cal.style.setProperty('--days', 5);
  main().addEventListener('click', guard(async (e) => {
    const nav = e.target.closest('[data-nav]'); if (nav) { CAL.from = +nav.dataset.nav ? addDaysStr(CAL.from, +nav.dataset.nav) : mondayOf(todayStr()); show('calendar'); return; }
    const ev = e.target.closest('.ev'); if (ev) bookingDialog(data.bookings.find((b) => b.id === +ev.dataset.id));
    if (e.target.closest('#phone-book')) await phoneDialog(meta);
  }));
  $('#cal-emp').onchange = (e) => { CAL.employee = e.target.value; show('calendar'); };
  $('#cal-dept')?.addEventListener('change', (e) => { CAL.department = e.target.value; CAL.employee = ''; show('calendar'); });
  // posunúť na začiatok pracovného dňa
  $('.cal-wrap').scrollTop = 0;
};

function openDialog(html) {
  let d = $('#adm-dialog'); if (d) d.remove();
  d = document.createElement('dialog'); d.id = 'adm-dialog'; d.className = 'narrow';
  d.innerHTML = html; document.body.append(d);
  $('[data-close]', d)?.addEventListener('click', () => d.close());
  d.addEventListener('close', () => d.remove());
  d.showModal(); return d;
}

function bookingDialog(b) {
  const d = openDialog(`<div class="dialog-head"><h3>${h(b.service)}</h3><button class="icon-btn" data-close aria-label="Zavrieť">✕</button></div>
    <div class="dialog-body"><span class="status ${b.status}">${STATUS_SK[b.status]}</span>
      <dl class="kv"><dt>Termín</dt><dd>${h(fmtDay(b.date))}, ${h(b.start)}–${h(b.end)}</dd>
        ${b.arrived ? `<dt>Skutočnosť</dt><dd>príchod ${h(b.arrived)}${b.left ? `, odchod ${h(b.left)} (${b.left_min - b.arrived_min} min)` : ' – práve sa vybavuje'}</dd>` : b.delay ? `<dt>Odhad</dt><dd>~${h(b.est_start)} (+${b.delay} min)</dd>` : ''}
        <dt>Občan</dt><dd>${h(b.citizen || b.guest_name || '—')}${b.citizen_email ? `<br><a href="mailto:${h(b.citizen_email)}">${h(b.citizen_email)}</a>` : ''}${b.guest_phone ? `<br><a href="tel:${h(b.guest_phone)}">${h(b.guest_phone)}</a>` : ''}${b.guest_name ? `<br><small class="muted">${b.created_by == null ? 'objednané na tablete na úrade' : 'zapísané telefonicky'}</small>` : ''}</dd>
        ${b.qty_enabled ? `<dt>Počet</dt><dd>${b.quantity} × ${h(b.qty_label)}</dd>` : ''}
        <dt>Vybaví</dt><dd>${h(b.employee || '—')}</dd><dt>Kód</dt><dd class="mono">${h(b.code)}</dd>
        ${b.note ? `<dt>Poznámka</dt><dd>${h(b.note)}</dd>` : ''}${b.requirements ? `<dt>Má priniesť</dt><dd>${h(b.requirements)}</dd>` : ''}</dl>
      ${b.status === 'booked' ? `<div class="chips"><button class="btn btn-primary btn-sm" data-st="done">${I.check}Vybavené</button><button class="btn btn-ghost btn-sm" data-st="no_show">Neprišiel</button><button class="btn btn-danger btn-sm" data-cancel>Zrušiť termín</button></div>`
        : '<button class="btn btn-ghost btn-sm" data-st="booked">Vrátiť do stavu Objednané</button>'}
    </div>`);
  d.addEventListener('click', guard(async (e) => {
    const st = e.target.closest('[data-st]');
    if (st) { await api(`/api/staff/bookings/${b.id}/status`, { method: 'POST', body: { status: st.dataset.st } }); d.close(); toast('Uložené.'); show('calendar'); }
    if (e.target.closest('[data-cancel]')) {
      const reason = prompt('Dôvod zrušenia (uvidí ho občan):', 'Zrušené úradom'); if (reason === null) return;
      await api(`/api/bookings/${b.id}/cancel`, { method: 'POST', body: { reason } }); d.close(); toast('Termín zrušený.'); show('calendar');
    }
  }));
}

/**
 * Phone or walk-in booking. Any employee may book the citizen to any department or colleague (a caller may have
 * dialled the wrong number); the free days and times come from that colleague's or department's calendar.
 */
async function phoneDialog(meta) {
  const dir = await api('/api/staff/booking-directory');
  const myDept = dir.departments.find((x) => meta.myDepartments?.includes(x.id)) || dir.departments[0];
  const P = { dept: myDept?.id || null, emp: '', svc: null, from: dir.now.date, date: null, time: null, qty: 1 };
  const lastFrom = addDaysStr(dir.now.date, dir.horizonDays - 13);
  const deptName = (id) => dir.departments.find((x) => x.id === id)?.name || '';
  const d = openDialog(`<div class="dialog-head"><h3>Telefonická / osobná objednávka</h3><button class="icon-btn" data-close aria-label="Zavrieť">✕</button></div>
    <form class="dialog-body" id="pb-form" novalidate>
      ${dir.departments.length ? `<p class="small muted">Občana môžete objednať na ktorékoľvek oddelenie alebo ku konkrétnemu kolegovi. Kolega dostane upozornenie.</p>
      <div class="inline"><div class="field"><label for="pb-dept">Oddelenie</label><select id="pb-dept">${dir.departments.map((x) => `<option value="${x.id}">${h(x.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="pb-emp">Kolega (kto vybaví)</label><select id="pb-emp"><option value="">Ktokoľvek z oddelenia</option>
          ${dir.colleagues.map((c) => `<option value="${c.id}">${h(c.name)} – ${h(c.departments.map(deptName).join(', '))}</option>`).join('')}</select></div></div>
      <div class="field"><label for="pb-svc">Služba</label><select id="pb-svc"></select></div>
      <div class="field" id="pb-qty-wrap" hidden><label for="pb-qty" id="pb-qty-label">Počet</label><input type="number" id="pb-qty" min="1" value="1"></div>
      <div id="pb-days" class="block-sm"></div>
      <div id="pb-slots" class="block-sm"></div>
      <div class="inline block-sm"><div class="field"><label for="pb-name">Meno občana</label><input id="pb-name" required maxlength="120"></div><div class="field"><label for="pb-phone">Telefón</label><input id="pb-phone" type="tel" maxlength="30"></div></div>
      <div class="field"><label for="pb-note">Poznámka</label><input id="pb-note" maxlength="500"></div>
      <button class="btn btn-primary">Zapísať</button>` : '<div class="empty">Na úrade zatiaľ nie je žiadna služba na objednanie.</div>'}
    </form>`);
  if (!dir.departments.length) return;
  const svcOf = () => dir.departments.find((x) => x.id === P.dept)?.services.find((x) => x.id === P.svc);
  const showQty = () => {
    const s = svcOf(); P.qty = 1; $('#pb-qty', d).value = 1;
    $('#pb-qty-wrap', d).hidden = !s?.qty_enabled;
    if (s?.qty_enabled) { $('#pb-qty-label', d).textContent = s.qty_label; $('#pb-qty', d).max = s.max_qty; }
  };
  // services of the department; with a colleague chosen only those the colleague handles
  const fillServices = () => {
    const list = dir.departments.find((x) => x.id === P.dept).services.filter((x) => !P.emp || x.staff.includes(P.emp));
    if (!list.some((x) => x.id === P.svc)) P.svc = list[0]?.id || null;
    $('#pb-svc', d).innerHTML = list.length ? list.map((x) => `<option value="${x.id}"${x.id === P.svc ? ' selected' : ''}>${h(x.name)} (${x.duration_min} min)</option>`).join('')
      : '<option value="">Kolega na tomto oddelení nevybavuje žiadnu službu</option>';
    showQty();
  };
  const empQ = () => (P.emp ? '&employee=' + P.emp : '');
  const loadSlots = guard(async () => {
    P.time = null; const box = $('#pb-slots', d);
    if (!P.date) { box.innerHTML = ''; return; }
    const { slots, duration } = await api(`/api/booking/slots?service=${P.svc}&date=${P.date}&qty=${P.qty}${empQ()}`);
    box.innerHTML = slots.length ? `<label>Voľný čas – ${h(fmtDay(P.date))} <span class="muted">(${duration} min)</span></label><div class="slots">${slots.map((x) => `<button type="button" class="slot" data-time="${x.time}">${x.time}</button>`).join('')}</div>` : '<div class="empty">V tento deň už nie je voľný čas.</div>';
  });
  // 14 days of the chosen colleague's or department's calendar: number of free times per day
  const loadDays = guard(async () => {
    P.date = null; P.time = null; $('#pb-slots', d).innerHTML = '';
    const box = $('#pb-days', d);
    if (!P.svc) { box.innerHTML = ''; return; }
    const { days } = await api(`/api/booking/availability?service=${P.svc}&from=${P.from}&days=14&qty=${P.qty}${empQ()}`);
    P.date = days.find((x) => x.free)?.date || null;
    box.innerHTML = `<label>Deň <span class="muted">(${P.emp ? 'kalendár kolegu' : 'kalendár oddelenia'})</span></label>
      <div class="dates"><button class="nav-arrow" type="button" data-shift="-14" aria-label="O 14 dní späť" ${P.from <= dir.now.date ? 'disabled' : ''}>‹</button>
      <div class="dates-scroll">${days.map((x) => {
        const label = x.closed ? 'zatvorené' : x.free ? `${x.free} voľ.` : wdOf(x.date) > 5 ? '' : 'plné';
        return `<button class="day" type="button" data-date="${x.date}" aria-pressed="${x.date === P.date}" ${x.free ? '' : 'disabled'} aria-label="${h(fmtDay(x.date))}${label ? ', ' + label : ''}">
        <small>${DAYS_SHORT[wdOf(x.date)]}</small><b>${+x.date.slice(8)}. ${+x.date.slice(5, 7)}.</b><i>${h(label)}</i></button>`;
      }).join('')}</div>
      <button class="nav-arrow" type="button" data-shift="14" aria-label="O 14 dní ďalej" ${P.from >= lastFrom ? 'disabled' : ''}>›</button></div>
      ${days.some((x) => x.free) ? '' : '<div class="empty">V týchto 14 dňoch nie je voľný termín. Skúste ďalšie dni alebo iného kolegu.</div>'}`;
    await loadSlots();
  });
  const refresh = () => { fillServices(); loadDays(); };
  $('#pb-dept', d).value = P.dept;
  refresh();
  $('#pb-dept', d).onchange = (e) => {
    P.dept = +e.target.value;
    if (P.emp && !dir.colleagues.find((c) => c.id === P.emp).departments.includes(P.dept)) { P.emp = ''; $('#pb-emp', d).value = ''; }
    refresh();
  };
  $('#pb-emp', d).onchange = (e) => {
    P.emp = +e.target.value || '';
    const c = dir.colleagues.find((x) => x.id === P.emp);
    if (c && !c.departments.includes(P.dept)) { P.dept = c.departments[0]; $('#pb-dept', d).value = P.dept; }
    refresh();
  };
  $('#pb-svc', d).onchange = (e) => { P.svc = +e.target.value || null; showQty(); loadDays(); };
  $('#pb-qty', d).onchange = (e) => { P.qty = Math.max(1, +e.target.value || 1); loadDays(); };
  $('#pb-days', d).addEventListener('click', (e) => {
    const sh = e.target.closest('[data-shift]');
    if (sh && !sh.disabled) { const n = addDaysStr(P.from, +sh.dataset.shift); P.from = n < dir.now.date ? dir.now.date : n > lastFrom ? lastFrom : n; loadDays(); return; }
    const dy = e.target.closest('[data-date]');
    if (dy && !dy.disabled) { P.date = dy.dataset.date; $$('.day', d).forEach((x) => x.setAttribute('aria-pressed', x === dy)); loadSlots(); }
  });
  $('#pb-slots', d).addEventListener('click', (e) => { const b = e.target.closest('[data-time]'); if (!b) return; P.time = b.dataset.time; $$('.slot', d).forEach((x) => x.setAttribute('aria-pressed', x === b)); });
  $('#pb-form', d).addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    if (!P.svc) throw new Error('Vyberte službu.');
    if (!P.date || !P.time) throw new Error('Vyberte deň a čas.');
    const svc = svcOf();
    const r = await api('/api/staff/bookings', { method: 'POST', body: { service_id: P.svc, date: P.date, time: P.time, employee_id: P.emp || null, quantity: P.qty, guest_name: $('#pb-name', d).value, guest_phone: $('#pb-phone', d).value, note: $('#pb-note', d).value } });
    // the result stays in the dialog: the employee reads the code and the details to the citizen on the phone
    $('#pb-form', d).innerHTML = `<div class="pb-done"><p class="muted">Objednávka je zapísaná. Povedzte občanovi kód:</p><div class="pb-code">${h(r.code)}</div>
      <p><strong>${h(r.service)}</strong><br>${h(fmtDay(r.date))} o ${h(r.time)}<br>${h(deptName(P.dept))}${r.employee ? ` · vybaví ${h(r.employee)}` : ''}</p>
      ${svc?.requirements ? `<p class="small"><strong>Nech si prinesie:</strong> ${h(svc.requirements)}</p>` : ''}
      ${r.own_department ? '' : `<p class="small muted">Objednávka patrí inému oddeleniu, vo vašom kalendári ju neuvidíte. ${P.emp ? 'Kolega dostal upozornenie.' : 'Kolegovia, ktorí službu vybavujú, dostali upozornenie.'}</p>`}
      <button class="btn btn-primary" type="button" id="pb-close">Hotovo</button></div>`;
    $('#pb-close', d).addEventListener('click', () => d.close());
    if (r.own_department) d.addEventListener('close', () => { CAL.from = mondayOf(r.date); show('calendar'); });
  }));
}

// ------------------------------------------------------------ SLUŽBY
const DURATIONS = [5, 10, 15, 20, 25, 30, 40, 45, 60, 75, 90, 120, 180, 240];
const BUFFERS = [0, 5, 10, 15, 20, 30];
VIEWS.services = async function () {
  const [meta, dur] = await Promise.all([api('/api/staff/services'), api('/api/staff/durations')]);
  const stat = new Map(dur.stats.map((x) => [x.service_id, x]));
  const isAdmin = session.user.role === 'admin';
  const pickDept = meta.departments.length > 1; // admin alebo zamestnanec na viacerých oddeleniach vyberá oddelenie služby
  if (!isAdmin && !meta.myDepartments.length) { main().innerHTML = '<h1>Služby na objednanie</h1><div class="form-error">Nie ste priradený k žiadnemu oddeleniu. Požiadajte administrátora, aby vám ho nastavil v časti Používatelia a role.</div>'; return; }
  const name = (id) => meta.colleagues.find((c) => c.id === id)?.name || '?';
  main().innerHTML = `<h1>Služby na objednanie</h1>
    <p class="muted">Úkony, na ktoré sa občania môžu objednať. Dĺžka vybavenia určuje, koľko času systém rezervuje; prestávka po termíne vám dá čas na dokončenie administratívy.</p>
    <form class="panel" id="svc-form"><h3 id="svc-form-title">Nová služba</h3><input type="hidden" id="sv-id">
      <div class="form-grid">
        ${pickDept ? `<div class="field"><label for="sv-dept">Oddelenie</label><select id="sv-dept">${meta.departments.map((d) => `<option value="${d.id}">${h(d.name)}</option>`).join('')}</select></div>` : ''}
        <div class="field"><label for="sv-name">Názov úkonu</label><input id="sv-name" required maxlength="120" placeholder="napr. Osvedčenie podpisu"></div>
        <div class="field"><label for="sv-dur" id="sv-dur-label">Čas potrebný na vybavenie</label><select id="sv-dur">${DURATIONS.map((m) => `<option value="${m}" ${m === 15 ? 'selected' : ''}>${m} min</option>`).join('')}</select></div>
        <div class="field"><label for="sv-buf">Prestávka po termíne</label><select id="sv-buf">${BUFFERS.map((m) => `<option value="${m}">${m ? m + ' min' : 'bez prestávky'}</option>`).join('')}</select></div>
        <div class="field"><label for="sv-price">Poplatok / cena</label><input id="sv-price" maxlength="200" placeholder="napr. Správny poplatok 2 €"></div>
      </div>
      <div class="field"><label class="check"><input type="checkbox" id="sv-qty"> <span><strong>Dĺžka závisí od počtu kusov</strong> – napr. overovanie dokumentov (1 strana A4 ≈ 15 min, 10 strán ≈ 75 min). Občan pri rezervácii zadá počet a systém rezervuje dlhší čas.</span></label></div>
      <div class="qty-fields" id="sv-qty-fields" hidden><div class="form-grid">
        <div class="field"><label for="sv-qlabel">Čo sa počíta</label><input id="sv-qlabel" maxlength="40" placeholder="počet strán A4"></div>
        <div class="field"><label for="sv-per">Čas za každý ďalší kus</label><select id="sv-per">${[1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 30].map((m) => `<option value="${m}" ${m === 7 ? 'selected' : ''}>+ ${m} min</option>`).join('')}</select></div>
        <div class="field"><label for="sv-max">Maximálny počet na 1 rezerváciu</label><input id="sv-max" type="number" min="2" max="100" value="20"></div></div>
        <div class="small muted">Výsledná dĺžka rezervácie:</div><div class="qty-preview" id="sv-preview"></div></div>
      <div class="field"><label for="sv-desc">Krátky popis</label><textarea id="sv-desc" rows="2" maxlength="1000"></textarea></div>
      <div class="field"><label for="sv-req">Čo si má občan priniesť</label><textarea id="sv-req" rows="3" maxlength="1000" aria-describedby="sv-req-hint" placeholder="Doklad totožnosti; Originál listiny a jej kópia"></textarea>
        <p class="hint" id="sv-req-hint">Každý doklad oddeľte bodkočiarkou alebo novým riadkom. Občanovi sa zobrazí ako zoznam (na webe aj na tablete) a pred objednaním potvrdí, že rozumie, čo si má priniesť.</p></div>
      <div class="field"><label>Kto službu vybavuje</label><div class="staff-checks" id="sv-staff"></div></div>
      <div class="field"><label class="check"><input type="checkbox" id="sv-active" checked> Aktívna – občania sa môžu objednať</label></div>
      <button class="btn btn-primary" id="sv-submit">Vytvoriť službu</button> <button class="btn btn-ghost" type="button" id="sv-reset" hidden>Zrušiť úpravu</button>
    </form>
    <div class="svc-cards">${meta.services.map((s) => `<div class="svc-card ${s.active ? '' : 'off'}"><div><strong>${h(s.name)}</strong> ${s.active ? '' : '<span class="badge soon">neaktívna</span>'}
      <br><small class="muted">${pickDept ? h(s.department) + ' · ' : ''}<span class="dur">${I.clock}${s.duration_min} min${s.qty_enabled ? ` + ${s.per_unit_min} min/ks (max ${s.max_qty})` : ''}${s.buffer_min ? ' + ' + s.buffer_min + ' min prestávka' : ''}</span> · ${h(s.staff.map(name).join(', ') || 'nikto nepriradený')}</small>
      ${stat.get(s.id) ? `<br><small class="${stat.get(s.id).avg_min > s.duration_min ? 'bad' : 'muted'}">Reálne trvanie: priemer ${stat.get(s.id).avg_min} min, max ${stat.get(s.id).max_min} min (z ${stat.get(s.id).n} vybavení)${stat.get(s.id).avg_min > s.duration_min ? ' – zvážte predĺženie' : ''}</small>` : ''}
      ${svcFilesBlock(s)}</div>
      <div class="chips"><button class="btn btn-ghost btn-sm" data-edit="${s.id}">Upraviť</button><button class="btn btn-ghost btn-sm" data-toggle-svc="${s.id}">${s.active ? 'Pozastaviť' : 'Aktivovať'}</button></div></div>`).join('') || '<div class="empty">Zatiaľ žiadne služby. Vytvorte prvú vyššie.</div>'}</div>`;

  const deptId = () => (pickDept ? +$('#sv-dept').value : meta.departments[0]?.id);
  const drawStaff = (checked = [session.user.id]) => {
    $('#sv-staff').innerHTML = meta.colleagues.filter((c) => c.departments.includes(deptId())).map((c) => `<label class="check"><input type="checkbox" value="${c.id}" ${checked.includes(c.id) ? 'checked' : ''}> ${h(c.name)}</label>`).join('') || '<span class="muted small">Na tomto oddelení nie je žiadny zamestnanec.</span>';
  };
  drawStaff(); if (pickDept) $('#sv-dept').onchange = () => drawStaff();
  const preview = () => {
    const on = $('#sv-qty').checked; $('#sv-qty-fields').hidden = !on;
    $('#sv-dur-label').textContent = on ? 'Čas pre 1 kus' : 'Čas potrebný na vybavenie';
    if (!on) return;
    const base = +$('#sv-dur').value, per = +$('#sv-per').value, max = Math.max(2, Math.min(100, +$('#sv-max').value || 2));
    const d = (n) => Math.ceil((base + per * (n - 1)) / 5) * 5;
    $('#sv-preview').innerHTML = [...new Set([1, 2, 5, 10, 20, max].filter((n) => n <= max))].map((n) => `<span class="${d(n) > 240 ? 'bad' : ''}">${n} ks = ${d(n) >= 60 ? Math.floor(d(n) / 60) + ' h ' + (d(n) % 60 ? (d(n) % 60) + ' min' : '') : d(n) + ' min'}</span>`).join('')
      + (d(max) > 240 ? `<span class="bad">nad limit 240 min – znížte maximum na ${Math.floor((240 - base) / per) + 1}</span>` : '');
  };
  ['sv-qty', 'sv-dur', 'sv-per', 'sv-max'].forEach((id) => { $('#' + id).addEventListener('input', preview); $('#' + id).addEventListener('change', preview); });
  const fill = (s) => {
    $('#sv-id').value = s?.id || ''; $('#sv-name').value = s?.name || ''; $('#sv-dur').value = s?.duration_min || 15; $('#sv-buf').value = s?.buffer_min || 0;
    $('#sv-qty').checked = !!s?.qty_enabled; $('#sv-qlabel').value = s?.qty_label || ''; $('#sv-per').value = s?.per_unit_min || 7; $('#sv-max').value = s?.max_qty > 1 ? s.max_qty : 20;
    $('#sv-price').value = s?.price_note || ''; $('#sv-desc').value = s?.description || ''; $('#sv-req').value = s?.requirements || ''; $('#sv-active').checked = s ? !!s.active : true;
    if (pickDept && s) $('#sv-dept').value = s.department_id;
    drawStaff(s ? s.staff : [session.user.id]);
    preview();
    $('#svc-form-title').textContent = s ? 'Upraviť službu' : 'Nová služba'; $('#sv-submit').textContent = s ? 'Uložiť zmeny' : 'Vytvoriť službu'; $('#sv-reset').hidden = !s;
  };
  $('#sv-reset').onclick = () => fill(null);
  $('#svc-form').addEventListener('submit', guard(async () => {
    const id = $('#sv-id').value;
    const body = { department_id: deptId(), name: $('#sv-name').value, duration_min: +$('#sv-dur').value, buffer_min: +$('#sv-buf').value, price_note: $('#sv-price').value,
      description: $('#sv-desc').value, requirements: $('#sv-req').value, active: $('#sv-active').checked, staff: $$('#sv-staff input:checked').map((i) => +i.value),
      qty_enabled: $('#sv-qty').checked, qty_label: $('#sv-qlabel').value, per_unit_min: +$('#sv-per').value, max_qty: +$('#sv-max').value };
    await api('/api/staff/services' + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', body });
    toast(id ? 'Služba upravená.' : 'Služba vytvorená – občania sa na ňu môžu objednať.'); show('services');
  }));
  main().addEventListener('submit', guard(async (e) => {
    const form = e.target.closest('[data-upload]'); if (!form) return;
    e.preventDefault();
    const file = form.querySelector('input[type=file]').files[0];
    if (!file) throw new Error('Vyberte súbor.');
    const p = new URLSearchParams({ title: form.querySelector('input[name=title]').value, filename: file.name });
    await api(`/api/staff/services/${form.dataset.upload}/files?${p}`, { method: 'POST', raw: file, headers: { 'Content-Type': 'application/octet-stream' } });
    toast('Tlačivo je nahraté. Občania si ho môžu stiahnuť pri objednávaní.'); show('services');
  }));
  main().addEventListener('click', guard(async (e) => {
    const del = e.target.closest('[data-file-del]');
    if (del) { if (confirm('Odstrániť toto tlačivo? Občania si ho už nebudú môcť stiahnuť.')) { await api(`/api/staff/service-files/${del.dataset.fileDel}`, { method: 'DELETE' }); toast('Tlačivo je odstránené.'); show('services'); } return; }
    const ed = e.target.closest('[data-edit]'); if (ed) { fill(meta.services.find((s) => s.id === +ed.dataset.edit)); $('#svc-form').scrollIntoView({ behavior: 'smooth' }); return; }
    const tg = e.target.closest('[data-toggle-svc]'); if (!tg) return;
    const s = meta.services.find((x) => x.id === +tg.dataset.toggleSvc);
    await api('/api/staff/services/' + s.id, { method: 'PUT', body: { ...s, active: !s.active } }); show('services');
  }));
};

/** Forms to download for one service: list, remove, upload (PDF, DOCX, XLSX, ODT, ODS up to 10 MB, at most 10). */
function svcFilesBlock(s) {
  const files = s.files || [];
  return `<details class="svc-files"><summary>Tlačivá na stiahnutie (${files.length})</summary>
    ${files.length ? `<ul class="req-list">${files.map((f) => `<li><a href="/api/service-files/${encodeURIComponent(f.id)}" download>${h(f.title)}</a>
      <small class="muted">(${h(f.ext.toUpperCase())}, ${fmtBytes(f.size)})</small> <button class="btn btn-ghost btn-sm" type="button" data-file-del="${h(f.id)}">Odstrániť</button></li>`).join('')}</ul>`
    : '<p class="small muted">Zatiaľ žiadne tlačivo. Občan si ho stiahne pri objednávaní (na webe aj cez QR kód na tablete).</p>'}
    ${files.length < 10 ? `<form class="inline svc-file-form" data-upload="${s.id}">
      <div class="field"><label for="sf-title-${s.id}">Názov tlačiva</label><input id="sf-title-${s.id}" name="title" maxlength="150" required placeholder="napr. Žiadosť o vydanie duplikátu"></div>
      <div class="field"><label for="sf-file-${s.id}">Súbor (PDF, Word, Excel, ODF, do 10 MB)</label><input id="sf-file-${s.id}" type="file" accept=".pdf,.docx,.xlsx,.odt,.ods" required></div>
      <div class="field"><label>&nbsp;</label><button class="btn btn-primary btn-sm">Nahrať</button></div></form>` : ''}</details>`;
}

// ------------------------------------------------------------ PRACOVNÝ ČAS
const WD = ['', 'Pondelok', 'Utorok', 'Streda', 'Štvrtok', 'Piatok', 'Sobota'];
let HOURS_USER = null;
VIEWS.hours = async function () {
  const isAdmin = session.user.role === 'admin';
  const data = await api('/api/staff/hours' + (HOURS_USER ? '?user=' + HOURS_USER : ''));
  const byDay = (wd) => data.hours.filter((x) => x.weekday === wd);
  main().innerHTML = `<h1>Pracovný čas pre stránky</h1>
    <p class="muted">V týchto časoch vám systém ponúka termíny na objednanie. Obedňajšiu prestávku zadáte ako druhý blok.</p>
    ${isAdmin ? `<div class="field"><label for="hr-user">Zamestnanec</label><select id="hr-user">${data.staff.map((s) => `<option value="${s.id}" ${s.id === data.user_id ? 'selected' : ''}>${h(s.name)}</option>`).join('')}</select></div>` : ''}
    <form id="hr-form"><div class="table-wrap"><table class="table hours-table"><thead><tr><th>Deň</th><th>Stránkový</th><th>1. blok</th><th>2. blok (po obede)</th></tr></thead><tbody>
    ${[1, 2, 3, 4, 5, 6].map((wd) => { const [a, b] = byDay(wd); return `<tr data-wd="${wd}"><td>${WD[wd]}</td><td><input type="checkbox" class="on" ${a ? 'checked' : ''} aria-label="${WD[wd]} stránkový"></td>
      <td><input type="time" class="s1" value="${a?.start || '08:00'}" step="900"> – <input type="time" class="e1" value="${a?.end || '12:00'}" step="900"></td>
      <td><input type="time" class="s2" value="${b?.start || ''}" step="900"> – <input type="time" class="e2" value="${b?.end || ''}" step="900"></td></tr>`; }).join('')}
    </tbody></table></div><p class="block-sm"><button class="btn btn-primary">Uložiť pracovný čas</button></p></form>
    <div class="split">
      <div class="panel"><h3>Neprítomnosť (dovolenka, PN, školenie)</h3>
        <form class="inline" id="to-form"><div class="field"><label for="to-date">Dátum</label><input type="date" id="to-date" min="${todayStr()}" required></div><div class="field"><label for="to-reason">Dôvod</label><input id="to-reason" placeholder="dovolenka"></div><button class="btn btn-primary">Pridať</button></form>
        <div class="stack block-sm">${data.timeOff.map((t) => `<div class="svc-card"><span>${h(fmtDay(t.date))} <small class="muted">${h(t.reason)}</small></span><button class="btn btn-danger btn-sm" data-to="${t.id}">Odstrániť</button></div>`).join('') || '<p class="muted small">Žiadne plánované neprítomnosti.</p>'}</div></div>
      <div class="panel"><h3>Dni, keď je úrad zatvorený</h3>
        ${isAdmin ? `<form class="inline" id="cl-form"><div class="field"><label for="cl-date">Dátum</label><input type="date" id="cl-date" required></div><div class="field"><label for="cl-reason">Dôvod</label><input id="cl-reason" placeholder="sviatok"></div><button class="btn btn-primary">Pridať</button></form>` : '<p class="small muted">Spravuje administrátor.</p>'}
        <div class="stack block-sm">${data.closures.map((c) => `<div class="svc-card"><span>${h(fmtDay(c.date))} <small class="muted">${h(c.reason)}</small></span>${isAdmin ? `<button class="btn btn-danger btn-sm" data-cl="${c.date}">Odstrániť</button>` : ''}</div>`).join('') || '<p class="muted small">Žiadne.</p>'}</div></div>
    </div>`;
  $('#hr-user')?.addEventListener('change', (e) => { HOURS_USER = +e.target.value; show('hours'); });
  $('#hr-form').addEventListener('submit', guard(async () => {
    const hours = [];
    for (const tr of $$('#hr-form tr[data-wd]')) {
      if (!$('.on', tr).checked) continue; const wd = +tr.dataset.wd;
      hours.push({ weekday: wd, start: $('.s1', tr).value, end: $('.e1', tr).value });
      if ($('.s2', tr).value && $('.e2', tr).value) hours.push({ weekday: wd, start: $('.s2', tr).value, end: $('.e2', tr).value });
    }
    await api('/api/staff/hours', { method: 'PUT', body: { user_id: data.user_id, hours } }); toast('Pracovný čas uložený.');
  }));
  $('#to-form').addEventListener('submit', guard(async () => {
    const r = await api('/api/staff/timeoff', { method: 'POST', body: { user_id: data.user_id, date: $('#to-date').value, reason: $('#to-reason').value } });
    if (r.warning) toast(r.warning, true); else toast('Neprítomnosť pridaná.'); show('hours');
  }));
  $('#cl-form')?.addEventListener('submit', guard(async () => { await api('/api/admin/closures', { method: 'POST', body: { date: $('#cl-date').value, reason: $('#cl-reason').value } }); show('hours'); }));
  main().addEventListener('click', guard(async (e) => {
    const t = e.target.closest('[data-to]'); if (t) { await api('/api/staff/timeoff/' + t.dataset.to, { method: 'DELETE' }); show('hours'); }
    const c = e.target.closest('[data-cl]'); if (c) { await api('/api/admin/closures/' + c.dataset.cl, { method: 'DELETE' }); show('hours'); }
  }));
};
