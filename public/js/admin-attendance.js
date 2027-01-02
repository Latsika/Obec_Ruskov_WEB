'use strict';
// Záložka „Dochádzka“ (etapa A: pracovné kalendáre a nastavenia; etapa B v admin-attendance-kiosk.js;
// etapa C – plán neprítomností – v admin-attendance-absences.js; etapa D – mesačný výkaz – v admin-attendance-months.js).
// Zamestnanec vidí svoj úväzok, rozvrh a výnimky. Starosta, poverené osoby a admin vidia všetkých;
// nastavenia mení iba admin, poverené osoby prideľuje iba starosta.
const ATT_DAYS = ['', 'Pondelok', 'Utorok', 'Streda', 'Štvrtok', 'Piatok', 'Sobota', 'Nedeľa'];
const attHours = (min) => (min / 60).toLocaleString('sk-SK', { maximumFractionDigits: 2 }) + ' h';
const attDate = (d) => fmtDay(d, { day: 'numeric', month: 'numeric', year: 'numeric' });
const attEur = (cents) => (cents / 100).toLocaleString('sk-SK', { minimumFractionDigits: 2 }) + ' €';

/** Week table of a schedule: day, working time, lunch, hours. */
function attWeekTable(s) {
  if (!s) return '<p class="muted">Rozvrh nie je nastavený.</p>';
  const rows = [1, 2, 3, 4, 5, 6, 7].map((w) => {
    const d = s.days[w];
    return `<tr><td>${ATT_DAYS[w]}</td><td>${d ? `${d.start} – ${d.end}` : '<span class="muted">nepracuje</span>'}</td>
      <td>${d && d.lunch_start ? `${d.lunch_start} – ${d.lunch_end}` : '—'}</td><td>${d ? attHours(d.minutes) : '—'}</td></tr>`;
  }).join('');
  return `<div class="table-wrap"><table><thead><tr><th>Deň</th><th>Práca</th><th>Obed</th><th>Odpracované</th></tr></thead>
    <tbody>${rows}<tr><td colspan="3"><strong>Spolu</strong> <span class="small muted">(obed sa nezapočítava)</span></td><td><strong>${attHours(s.week_minutes)} týždenne</strong></td></tr></tbody></table></div>`;
}

function attExceptionsTable(list, canEdit, userId) {
  if (!list.length) return '<p class="muted">Žiadne výnimky od začiatku mesiaca.</p>';
  return `<div class="table-wrap"><table><thead><tr><th>Dátum</th><th>Čas</th><th>Dôvod</th>${canEdit ? '<th></th>' : ''}</tr></thead><tbody>
    ${list.map((x) => `<tr><td>${attDate(x.date)}</td><td>${x.off ? 'voľný deň' : `${x.start} – ${x.end}${x.lunch_start ? `, obed ${x.lunch_start} – ${x.lunch_end}` : ''}`}</td><td>${h(x.reason)}</td>
      ${canEdit ? `<td><button class="btn btn-ghost btn-sm" type="button" data-del-exc="${userId}|${x.date}">Odstrániť</button></td>` : ''}</tr>`).join('')}
  </tbody></table></div>`;
}

/** Form fields for a week (7 rows); prefilled from an existing schedule. */
function attWeekFields(prefix, s) {
  return `<div class="table-wrap"><table><thead><tr><th>Deň</th><th>Začiatok</th><th>Koniec</th><th>Obed od</th><th>Obed do</th></tr></thead><tbody>
    ${[1, 2, 3, 4, 5, 6, 7].map((w) => { const d = s?.days[w]; return `<tr><td>${ATT_DAYS[w]}</td>
      ${['start', 'end', 'lunch_start', 'lunch_end'].map((k) => `<td><input type="time" id="${prefix}-${w}-${k}" value="${h(d?.[k] || '')}" aria-label="${ATT_DAYS[w]} – ${k}"></td>`).join('')}</tr>`; }).join('')}
  </tbody></table></div><p class="small muted">Deň bez začiatku a konca je voľný. Obed je nepovinný.</p>`;
}
const attReadWeek = (prefix) => Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((w) => [w, Object.fromEntries(['start', 'end', 'lunch_start', 'lunch_end'].map((k) => [k, $(`#${prefix}-${w}-${k}`).value]))]));

// Stage B parts (kiosk, records, corrections) are in admin-attendance-kiosk.js.
VIEWS.attendance = async function () {
  const u = session.user;
  if (u.role === 'deputy') { // the deputy mayor: who is in, records and corrections only
    main().innerHTML = '<h1>Dochádzka</h1><div id="att-lead"></div><div id="att-months"></div><div id="att-abs"></div>';
    await attLead($('#att-lead'));
    await attMonths($('#att-months'));
    return attAbsences($('#att-abs'));
  }
  if (u.role === 'employee') {
    const me = await api('/api/attendance/me');
    main().innerHTML = `<h1>Dochádzka</h1><div id="att-kiosk-mine"></div><div id="att-abs"></div><div id="att-month-mine"></div><div id="att-lead"></div><div id="att-months"></div>${attMine(me)}<div id="att-all"></div>`;
    await attKioskMine($('#att-kiosk-mine'));
    await attAbsences($('#att-abs'));
    await attMonthMine($('#att-month-mine'));
    if (me.can_read_all) { await attLead($('#att-lead')); await attMonths($('#att-months')); await attOverview($('#att-all')); }
    return;
  }
  main().innerHTML = `<h1>Dochádzka</h1>${u.role === 'admin' ? '<div id="att-kiosks"></div>' : ''}<div id="att-lead"></div><div id="att-months"></div><div id="att-abs"></div><div id="att-all"></div>`;
  if (u.role === 'admin') await attKiosks($('#att-kiosks'));
  await attLead($('#att-lead'));
  await attMonths($('#att-months'));
  await attAbsences($('#att-abs'));
  await attOverview($('#att-all'));
};

function attMine(me) {
  const t = me.terms_now;
  const upcoming = me.terms.filter((x) => x.valid_from > (t?.valid_from || ''));
  return `<p class="muted">Váš pracovný čas, ako ho nastavil úrad. Ak niečo nesedí, obráťte sa na administrátora.</p>
    ${me.delegations.length ? `<p class="result-box small">Máte poverenie: ${h(me.delegations.join(', '))}.</p>` : ''}
    <div class="stats block-sm">
      <div class="stat"><span>Týždenný pracovný čas</span><b>${t ? attHours(t.weekly_minutes) : '—'}</b><span>${t ? `platí od ${attDate(t.valid_from)}` : 'zatiaľ nenastavený'}</span></div>
      <div class="stat"><span>Stravovanie</span><b>${t ? h(me.meals[t.meal]) : '—'}</b><span></span></div>
    </div>
    ${upcoming.length ? `<p class="small">Pripravené zmeny: ${upcoming.map((x) => `od ${attDate(x.valid_from)} ${attHours(x.weekly_minutes)}, ${h(me.meals[x.meal])}`).join('; ')}</p>` : ''}
    <h2 class="block-sm">Môj rozvrh</h2>
    ${me.schedule_now ? `<p class="small muted">${me.schedule_now.source === 'own' ? 'Vlastný rozvrh' : 'Predvolený kalendár úradu'}, platí od ${attDate(me.schedule_now.valid_from)}.</p>` : ''}
    ${attWeekTable(me.schedule_now)}
    <h2 class="block-sm">Výnimky</h2>${attExceptionsTable(me.exceptions, false)}
    <h2 class="block-sm">Dni pracovného pokoja</h2>
    <p class="small">${me.holidays.map((x) => `${attDate(x.date)} ${h(x.name)}`).join(' · ') || '—'}</p>`;
}

async function attOverview(box) {
  const fresh = box.cloneNode(false); box.replaceWith(fresh); box = fresh; // drop listeners of the previous render
  const o = await api('/api/attendance/overview');
  const edit = o.can_edit;
  const futureDel = (attr, value, from) => (edit && from > o.date ? `<button class="btn btn-ghost btn-sm" type="button" ${attr}="${h(value)}">Odstrániť</button>` : '');
  box.innerHTML = `
    ${o.can_edit ? '' : '<p class="muted">Vidíte nastavenia dochádzky všetkých zamestnancov. Meniť ich môže administrátor.</p>'}
    <h2 class="block-sm">Predvolený kalendár</h2>
    <p class="small muted">Platí pre všetkých zamestnancov, ktorí nemajú vlastný rozvrh. Zmena platí od zvoleného dátumu, staršie mesiace sa neprepočítajú.</p>
    ${attWeekTable(o.default_now)}
    <div class="table-wrap block-sm"><table><thead><tr><th>Platí od</th><th>Týždenne</th><th></th></tr></thead><tbody>
      ${o.default_schedules.map((s) => `<tr><td>${attDate(s.valid_from)}</td><td>${attHours(s.week_minutes)}</td><td>${futureDel('data-del-sched', s.id, s.valid_from)}</td></tr>`).join('')}
    </tbody></table></div>
    ${edit ? '<p><button class="btn btn-primary btn-sm" type="button" id="att-def-new">Nová verzia kalendára</button></p><div id="att-def-form"></div>' : ''}

    <h2 class="block-sm">Zamestnanci</h2>
    <div class="table-wrap"><table><thead><tr><th>Meno</th><th>Oddelenie</th><th>Týždenný čas</th><th>Stravovanie</th><th>Rozvrh</th><th></th></tr></thead><tbody>
      ${o.employees.map((e) => `<tr${e.active ? '' : ' class="muted"'}><td>${h(e.name)}${e.active ? '' : ' (neaktívny)'}</td><td>${h(e.departments || '—')}</td>
        <td>${e.terms ? attHours(e.terms.weekly_minutes) : '<span class="badge soon">nenastavené</span>'}</td>
        <td>${e.terms ? h(o.meals[e.terms.meal]) : '—'}</td>
        <td>${e.schedule_source === 'own' ? 'vlastný' : 'predvolený'}, ${attHours(e.schedule_week_minutes)}${e.mismatch ? ' <span class="badge soon" title="Súčet hodín v rozvrhu sa líši od týždenného pracovného času">nesedí s úväzkom</span>' : ''}</td>
        <td><button class="btn btn-ghost btn-sm" type="button" data-emp="${e.id}">Detail</button></td></tr>`).join('') || '<tr><td colspan="6" class="empty">Žiadni zamestnanci.</td></tr>'}
    </tbody></table></div>
    <div id="att-emp"></div>

    <h2 class="block-sm">Dni pracovného pokoja</h2>
    <p class="small muted">Podľa zákona č. 241/1993 Z. z. Zoznam sa mení zákonom, preto ho môže administrátor upraviť.</p>
    <div class="table-wrap"><table><thead><tr><th>Dátum</th><th>Názov</th><th></th></tr></thead><tbody>
      ${o.holidays.map((x) => `<tr><td>${attDate(x.date)}</td><td>${h(x.name)}</td><td>${edit && x.date >= o.date.slice(0, 8) + '01' ? `<button class="btn btn-ghost btn-sm" type="button" data-del-hol="${x.date}">Odstrániť</button>` : ''}</td></tr>`).join('')}
    </tbody></table></div>
    ${edit ? `<form class="form-grid block-sm" id="att-hol-form"><div class="field"><label for="att-hol-date">Dátum</label><input type="date" id="att-hol-date" required></div>
      <div class="field"><label for="att-hol-name">Názov</label><input id="att-hol-name" maxlength="100" required></div><div class="field"><label>&nbsp;</label><button class="btn btn-primary btn-sm">Pridať deň</button></div></form>` : ''}

    <div id="att-departures"></div>

    <h2 class="block-sm">Druhy času</h2>
    <p class="small muted">Slovné označenia vo výkaze dochádzky a pre mzdy. Druh sa nemaže, dá sa premenovať alebo skryť.</p>
    <div class="table-wrap"><table><thead><tr><th>Poradie</th><th>Názov</th><th>Kód pre mzdy</th><th>Stav</th>${edit ? '<th></th>' : ''}</tr></thead><tbody>
      ${o.kinds.map((k) => `<tr><td>${k.sort}</td><td>${h(k.name)}</td><td class="mono">${h(k.pay_code || '—')}</td><td>${k.active ? 'používa sa' : '<span class="muted">skrytý</span>'}</td>
        ${edit ? `<td><button class="btn btn-ghost btn-sm" type="button" data-kind="${k.id}">Upraviť</button></td>` : ''}</tr>`).join('')}
    </tbody></table></div>
    ${edit ? '<p><button class="btn btn-primary btn-sm" type="button" id="att-kind-new">Nový druh času</button></p>' : ''}<div id="att-kind-form"></div>

    <h2 class="block-sm">Sadzby stravného</h2>
    <div class="table-wrap"><table><thead><tr><th>Platí od</th><th>Stravný lístok</th><th>Finančný príspevok</th><th></th></tr></thead><tbody>
      ${o.meal_rates.map((r) => `<tr><td>${attDate(r.valid_from)}</td><td>${attEur(r.ticket_cents)}</td><td>${attEur(r.allowance_cents)}</td><td>${futureDel('data-del-rate', r.valid_from, r.valid_from)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Sadzby zatiaľ nie sú zadané.</td></tr>'}
    </tbody></table></div>
    ${edit ? `<form class="form-grid block-sm" id="att-rate-form"><div class="field"><label for="att-rate-from">Platí od</label><input type="date" id="att-rate-from" required></div>
      <div class="field"><label for="att-rate-ticket">Hodnota lístka (€)</label><input id="att-rate-ticket" inputmode="decimal" placeholder="napr. 7,35" required></div>
      <div class="field"><label for="att-rate-allow">Finančný príspevok (€)</label><input id="att-rate-allow" inputmode="decimal" required></div>
      <div class="field"><label>&nbsp;</label><button class="btn btn-primary btn-sm">Uložiť sadzbu</button></div></form>` : ''}

    <h2 class="block-sm">Poverené osoby</h2>
    <p class="small muted">Poverenie prideľuje starosta: vyberie oddelenie a potom človeka z neho. Každá zmena sa zapíše do nemenného registra dochádzky.</p>
    <div class="table-wrap"><table><thead><tr><th>Poverenie</th><th>Meno</th><th>Oddelenie</th><th>Pridelil(a)</th>${o.can_delegate ? '<th></th>' : ''}</tr></thead><tbody>
      ${o.delegates.map((d) => `<tr><td>${h(d.scope_label)}</td><td>${h(d.name)}</td><td>${h(d.department)}</td><td>${h(d.granted_by || '—')}, ${attDate(d.granted_at.slice(0, 10))}</td>
        ${o.can_delegate ? `<td><button class="btn btn-ghost btn-sm" type="button" data-revoke="${d.id}">Zrušiť</button></td>` : ''}</tr>`).join('') || `<tr><td colspan="${o.can_delegate ? 5 : 4}" class="empty">Zatiaľ nikto nie je poverený.</td></tr>`}
    </tbody></table></div>
    ${o.can_delegate ? attDelegateForm(o) : ''}
    ${o.ledger ? `<h3 class="block-sm">Register dochádzky</h3>
      <p class="small ${o.ledger.ok ? '' : 'form-error'}">${o.ledger.ok ? 'Register je neporušený.' : 'Register je porušený: ' + h(o.ledger.problems.join(' '))}</p>
      <ul class="small">${o.ledger.entries.map((e) => `<li>${filingTimeLike(e.ts)} · ${h(e.actor_name)} · ${h(e.summary)}</li>`).join('') || '<li class="muted">Zatiaľ bez záznamov.</li>'}</ul>` : ''}`;

  const reload = () => attOverview(box);
  if (edit) {
    $('#att-def-new').onclick = () => attScheduleForm($('#att-def-form'), null, o.default_now, reload);
    $('#att-hol-form').onsubmit = guard(async () => {
      await api('/api/attendance/holidays', { method: 'POST', body: { date: $('#att-hol-date').value, name: $('#att-hol-name').value } });
      toast('Deň pracovného pokoja je uložený.'); reload();
    });
    $('#att-rate-form').onsubmit = guard(async () => {
      await api('/api/attendance/meal-rates', { method: 'POST', body: { valid_from: $('#att-rate-from').value, ticket_eur: $('#att-rate-ticket').value, allowance_eur: $('#att-rate-allow').value } });
      toast('Sadzba je uložená.'); reload();
    });
    $('#att-kind-new').onclick = () => attKindForm(null, reload);
    await attDepartures($('#att-departures'));
  }
  if (o.can_delegate) attDelegateWire(o, reload);
  box.addEventListener('click', guard(async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.emp) attEmployee(Number(t.dataset.emp), o, reload);
    else if (t.dataset.delSched && confirm('Odstrániť túto verziu rozvrhu?')) { await api(`/api/attendance/schedules/${t.dataset.delSched}`, { method: 'DELETE' }); reload(); }
    else if (t.dataset.delHol && confirm('Odstrániť tento deň pracovného pokoja?')) { await api(`/api/attendance/holidays/${t.dataset.delHol}`, { method: 'DELETE' }); reload(); }
    else if (t.dataset.delRate && confirm('Odstrániť túto sadzbu?')) { await api(`/api/attendance/meal-rates/${t.dataset.delRate}`, { method: 'DELETE' }); reload(); }
    else if (t.dataset.kind) attKindForm(o.kinds.find((k) => k.id === Number(t.dataset.kind)), reload);
    else if (t.dataset.revoke && confirm('Zrušiť toto poverenie? Zmena sa zapíše do registra.')) { await api(`/api/attendance/delegates/${t.dataset.revoke}`, { method: 'DELETE' }); toast('Poverenie je zrušené.'); reload(); }
  }));
}

const filingTimeLike = (ts) => new Date(ts).toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Form for a new schedule version (default calendar when userId is null). */
function attScheduleForm(box, userId, current, done) {
  box.innerHTML = `<form class="panel stack block-sm" id="att-sched-form" novalidate>
    <h3>${userId ? 'Nový vlastný rozvrh zamestnanca' : 'Nová verzia predvoleného kalendára'}</h3>
    <div class="field"><label for="att-sched-from">Platí od</label><input type="date" id="att-sched-from" required></div>
    ${attWeekFields('att-sw', current)}
    <div class="chips"><button class="btn btn-primary btn-sm">Uložiť rozvrh</button><button class="btn btn-ghost btn-sm" type="button" id="att-sched-cancel">Zrušiť</button></div></form>`;
  $('#att-sched-cancel').onclick = () => { box.innerHTML = ''; };
  $('#att-sched-form').onsubmit = guard(async () => {
    await api('/api/attendance/schedules', { method: 'POST', body: { user_id: userId, valid_from: $('#att-sched-from').value, days: attReadWeek('att-sw') } });
    toast('Rozvrh je uložený.'); done();
  });
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function attKindForm(k, done) {
  const box = $('#att-kind-form');
  box.innerHTML = `<form class="panel stack block-sm" id="att-kind-f" novalidate><h3>${k ? 'Upraviť druh času' : 'Nový druh času'}</h3>
    <div class="form-grid"><div class="field"><label for="att-kind-name">Názov</label><input id="att-kind-name" maxlength="60" required value="${h(k?.name || '')}"></div>
    <div class="field"><label for="att-kind-sort">Poradie</label><input type="number" id="att-kind-sort" min="0" max="999" value="${k?.sort ?? 50}"></div>
    <div class="field"><label for="att-kind-code">Kód pre mzdy</label><input id="att-kind-code" maxlength="20" value="${h(k?.pay_code || '')}" placeholder="podľa mzdového systému"></div></div>
    <label class="check"><input type="checkbox" id="att-kind-active" ${!k || k.active ? 'checked' : ''}> Používa sa</label>
    <div class="chips"><button class="btn btn-primary btn-sm">Uložiť</button><button class="btn btn-ghost btn-sm" type="button" id="att-kind-cancel">Zrušiť</button></div></form>`;
  $('#att-kind-cancel').onclick = () => { box.innerHTML = ''; };
  $('#att-kind-f').onsubmit = guard(async () => {
    const body = { name: $('#att-kind-name').value, sort: $('#att-kind-sort').value, active: $('#att-kind-active').checked, pay_code: $('#att-kind-code').value };
    await api(k ? `/api/attendance/kinds/${k.id}` : '/api/attendance/kinds', { method: k ? 'PUT' : 'POST', body });
    toast('Druh času je uložený.'); done();
  });
}

function attDelegateForm(o) {
  return `<form class="panel stack block-sm" id="att-del-form" novalidate><h3>Prideliť poverenie</h3><div class="form-grid">
    <div class="field"><label for="att-del-dept">Oddelenie</label><select id="att-del-dept"><option value="">Vyberte oddelenie</option>
      ${o.departments.map((d) => `<option value="${d.id}">${h(d.name)}</option>`).join('')}</select></div>
    <div class="field"><label for="att-del-user">Človek z oddelenia</label><select id="att-del-user" disabled><option value="">Najprv vyberte oddelenie</option></select></div>
    <div class="field"><label for="att-del-scope">Poverenie</label><select id="att-del-scope">${Object.entries(o.scopes).map(([k, v]) => `<option value="${k}">${h(v)}</option>`).join('')}</select></div>
    </div><div><button class="btn btn-primary btn-sm">Prideliť poverenie</button></div></form>`;
}
function attDelegateWire(o, done) {
  $('#att-del-dept').onchange = () => {
    const d = o.departments.find((x) => x.id === Number($('#att-del-dept').value));
    const sel = $('#att-del-user');
    sel.innerHTML = d ? d.people.map((p) => `<option value="${p.id}">${h(p.name)}</option>`).join('') : '<option value="">Najprv vyberte oddelenie</option>';
    sel.disabled = !d;
  };
  $('#att-del-form').onsubmit = guard(async () => {
    await api('/api/attendance/delegates', { method: 'POST', body: { department_id: $('#att-del-dept').value, user_id: $('#att-del-user').value, scope: $('#att-del-scope').value } });
    toast('Poverenie je pridelené.'); done();
  });
}

/** Detail of one employee: weekly time and meals, own schedule, exceptions. */
async function attEmployee(id, o, reloadAll) {
  let box = $('#att-emp');
  const fresh = box.cloneNode(false); box.replaceWith(fresh); box = fresh; // drop listeners of the previous render
  const d = await api(`/api/attendance/employees/${id}`);
  const edit = o.can_edit;
  const again = () => attEmployee(id, o, reloadAll);
  box.innerHTML = `<div class="panel stack block-sm"><div class="section-head"><h3>${h(d.employee.name)}</h3><button class="btn btn-ghost btn-sm" type="button" id="att-emp-close">Zavrieť</button></div>
    <h4>Týždenný pracovný čas a stravovanie</h4>
    <div class="table-wrap"><table><thead><tr><th>Platí od</th><th>Týždenne</th><th>Stravovanie</th><th></th></tr></thead><tbody>
      ${d.terms.map((t) => `<tr><td>${attDate(t.valid_from)}</td><td>${attHours(t.weekly_minutes)}</td><td>${h(o.meals[t.meal])}</td>
        <td>${edit && t.valid_from > o.date ? `<button class="btn btn-ghost btn-sm" type="button" data-del-term="${t.valid_from}">Odstrániť</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Zatiaľ nenastavené.</td></tr>'}
    </tbody></table></div>
    ${edit ? `<form class="form-grid" id="att-term-form"><div class="field"><label for="att-term-from">Platí od</label><input type="date" id="att-term-from" required></div>
      <div class="field"><label for="att-term-hours">Hodín týždenne</label><input id="att-term-hours" inputmode="decimal" placeholder="napr. 37,5" required value="${d.terms_now ? String(d.terms_now.weekly_minutes / 60).replace('.', ',') : ''}"></div>
      <div class="field"><label for="att-term-meal">Stravovanie</label><select id="att-term-meal">${Object.entries(o.meals).map(([k, v]) => `<option value="${k}" ${d.terms_now?.meal === k ? 'selected' : ''}>${h(v)}</option>`).join('')}</select></div>
      <div class="field"><label>&nbsp;</label><button class="btn btn-primary btn-sm">Uložiť</button></div></form>` : ''}
    <h4>Rozvrh</h4>
    <p class="small muted">${d.schedule_now?.source === 'own' ? 'Vlastný rozvrh' : 'Predvolený kalendár úradu'}${d.schedule_now ? `, platí od ${attDate(d.schedule_now.valid_from)}` : ''}.</p>
    ${attWeekTable(d.schedule_now)}
    ${d.own_schedules.length ? `<p class="small">Vlastné rozvrhy: ${d.own_schedules.map((s) => `od ${attDate(s.valid_from)} (${attHours(s.week_minutes)})${edit && s.valid_from > o.date ? ` <button class="btn btn-ghost btn-sm" type="button" data-del-own="${s.id}">Odstrániť</button>` : ''}`).join('; ')}</p>` : ''}
    ${edit ? '<p><button class="btn btn-ghost btn-sm" type="button" id="att-own-new">Nastaviť vlastný rozvrh</button></p><div id="att-own-form"></div>' : ''}
    <h4>Výnimky na konkrétny deň</h4>
    ${attExceptionsTable(d.exceptions, edit, id)}
    ${edit ? `<form class="stack" id="att-exc-form" novalidate><div class="form-grid">
      <div class="field"><label for="att-exc-date">Dátum</label><input type="date" id="att-exc-date" required></div>
      <div class="field"><label for="att-exc-start">Začiatok</label><input type="time" id="att-exc-start"></div>
      <div class="field"><label for="att-exc-end">Koniec</label><input type="time" id="att-exc-end"></div>
      <div class="field"><label for="att-exc-ls">Obed od</label><input type="time" id="att-exc-ls"></div>
      <div class="field"><label for="att-exc-le">Obed do</label><input type="time" id="att-exc-le"></div>
      <div class="field"><label for="att-exc-reason">Dôvod</label><input id="att-exc-reason" maxlength="200" required></div></div>
      <label class="check"><input type="checkbox" id="att-exc-off"> Voľný deň</label>
      <div><button class="btn btn-primary btn-sm">Uložiť výnimku</button></div></form>` : ''}</div>`;
  $('#att-emp-close').onclick = () => { box.innerHTML = ''; };
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (!edit) return;
  $('#att-term-form').onsubmit = guard(async () => {
    await api('/api/attendance/terms', { method: 'POST', body: { user_id: id, valid_from: $('#att-term-from').value, weekly_hours: $('#att-term-hours').value, meal: $('#att-term-meal').value } });
    toast('Uložené.'); await reloadAll(); attEmployee(id, o, reloadAll);
  });
  $('#att-own-new').onclick = () => attScheduleForm($('#att-own-form'), id, d.schedule_now, async () => { await reloadAll(); attEmployee(id, o, reloadAll); });
  $('#att-exc-form').onsubmit = guard(async () => {
    await api('/api/attendance/exceptions', { method: 'PUT', body: { user_id: id, date: $('#att-exc-date').value, off: $('#att-exc-off').checked, start: $('#att-exc-start').value, end: $('#att-exc-end').value, lunch_start: $('#att-exc-ls').value, lunch_end: $('#att-exc-le').value, reason: $('#att-exc-reason').value } });
    toast('Výnimka je uložená.'); again();
  });
  box.addEventListener('click', guard(async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.delTerm && confirm('Odstrániť túto zmenu?')) { await api(`/api/attendance/terms/${id}/${t.dataset.delTerm}`, { method: 'DELETE' }); await reloadAll(); attEmployee(id, o, reloadAll); }
    else if (t.dataset.delOwn && confirm('Odstrániť tento rozvrh?')) { await api(`/api/attendance/schedules/${t.dataset.delOwn}`, { method: 'DELETE' }); await reloadAll(); attEmployee(id, o, reloadAll); }
    else if (t.dataset.delExc && confirm('Odstrániť túto výnimku?')) { const [uid, date] = t.dataset.delExc.split('|'); await api(`/api/attendance/exceptions/${uid}/${date}`, { method: 'DELETE' }); again(); }
  }));
}
