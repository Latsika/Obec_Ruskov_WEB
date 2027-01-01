'use strict';
// Záložka „Dochádzka“, etapa C: plán neprítomností (lib/attendance-absences.js).
// Zamestnanec žiada o dovolenku a pod., oznamuje lekára s dokladom; starosta má iba informatívne záznamy.
// Starosta, zástupca a poverená osoba schvaľujú; mzdová agenda zapisuje PN a nárok na dovolenku, OČR môže zapísať za zamestnanca.
// Etapa B2: osobný odchod z kiosku je záznam v hodinách; pri „inom“ odchode zamestnanec vyberie druh.
// Všetci zamestnanci vidia, kto a kedy chýba – nikdy nie dôvod.
const ABS_PARTS = { day: 'celý deň', am: 'dopoludnia', pm: 'popoludní' };
const absDays = (n) => (n ? `${String(n).replace('.', ',')} d.` : '—');
const absStatus = (a) => {
  const cls = { approved: '', reported: '', informative: 'lock', requested: 'soon', cancel_requested: 'soon' }[a.status];
  return cls === undefined ? `<span class="small muted">${h(a.status_label)}</span>` : `<span class="badge ${cls}">${h(a.status_label)}</span>`;
};
const absBookings = (list) => (list?.length ? `<div class="result-box warn small block-sm"><strong>Objednaní občania v tomto čase (${list.length}):</strong> presuňte ich na kolegu alebo iný termín v časti Objednávky.
  <ul>${list.map((b) => `<li>${attDate(b.date)} ${h(b.time)} · ${h(b.service)} · kód ${h(b.code)}</li>`).join('')}</ul></div>` : '');
const absDocLinks = (a) => (a.docs || []).map((d) => `<a href="/api/absences/docs/${encodeURIComponent(d.id)}" download>${h(d.filename)}</a>${d.mine ? ` <button class="btn btn-ghost btn-sm" type="button" data-doc-del="${h(d.id)}" aria-label="Odstrániť doklad ${h(d.filename)}">×</button>` : ''}`).join('<br>');
const absDocUpload = (a) => `<label class="btn btn-ghost btn-sm">Priložiť doklad<input type="file" accept=".pdf,.jpg,.jpeg,.png" data-doc-up="${a.id}" hidden></label>`;

/** The unit a form uses: a kind that allows hours (OČR) switches to hours when "Iba časť dňa" is ticked. */
const absUnitFor = (k, prefix) => (k?.hours_ok && $(`#${prefix}-in-hours`)?.checked ? 'hours' : k?.unit || 'day');
/** Period fields that adapt to the unit of the chosen kind (days, half-days, hours). */
function absPeriodFields(prefix) {
  return `<div class="field"><label for="${prefix}-from">Od</label><input type="date" id="${prefix}-from" required></div>
    <div class="field" data-unit-day><label for="${prefix}-to">Do (vrátane)</label><input type="date" id="${prefix}-to"></div>
    <div class="field" data-unit-half hidden><label for="${prefix}-part">Rozsah</label><select id="${prefix}-part">${Object.entries(ABS_PARTS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>
    <div class="field" data-hours-ok hidden><label class="small"><input type="checkbox" id="${prefix}-in-hours"> Iba časť dňa (v hodinách)</label></div>
    <div class="field" data-unit-hours hidden><label for="${prefix}-start">Čas od</label><input type="time" id="${prefix}-start" step="300"></div>
    <div class="field" data-unit-hours hidden><label for="${prefix}-end">Čas do</label><input type="time" id="${prefix}-end" step="300"></div>`;
}
function absShowUnit(form, unit, hoursOk = false) {
  $$('[data-hours-ok]', form).forEach((el) => { el.hidden = !hoursOk; });
  $$('[data-unit-half]', form).forEach((el) => { el.hidden = unit !== 'half'; });
  $$('[data-unit-hours]', form).forEach((el) => { el.hidden = unit !== 'hours'; });
  $$('[data-unit-day]', form).forEach((el) => { el.hidden = unit === 'hours'; });
}
function absReadPeriod(prefix, unit) {
  const from = $(`#${prefix}-from`).value;
  const part = unit === 'half' ? $(`#${prefix}-part`).value : unit === 'hours' ? 'hours' : 'day';
  return {
    date_from: from, date_to: part !== 'day' ? from : ($(`#${prefix}-to`).value || from), part,
    start: unit === 'hours' ? $(`#${prefix}-start`).value : undefined, end: unit === 'hours' ? $(`#${prefix}-end`).value : undefined,
  };
}

async function absUpload(input) {
  const file = input.files[0]; if (!file) return;
  if (file.size > 10 * 1024 * 1024) { toast('Doklad môže mať najviac 10 MB.', true); return; }
  await api(`/api/absences/${input.dataset.docUp}/docs?filename=${encodeURIComponent(file.name)}`, { method: 'POST', raw: file, headers: { 'Content-Type': 'application/octet-stream' } });
  toast('Doklad je priložený a uložený zašifrovane.');
}

// ------------------------------------------------------------------ own absences (employee, mayor)
async function attAbsMine(box) {
  const fresh = box.cloneNode(false); box.replaceWith(fresh); box = fresh;
  const m = await api('/api/absences/mine');
  const kindById = (id) => m.kinds.find((k) => k.id === Number(id));
  const act = (a) => {
    const x = [];
    if (a.code === 'personal' && a.status === 'requested' && m.personal_choices.length) {
      x.push(`<select data-pick-for="${a.id}" aria-label="Druh osobného odchodu">${m.personal_choices.map((k) => `<option value="${k.id}">${h(k.name)}</option>`).join('')}</select>
        <button class="btn btn-primary btn-sm" type="button" data-pick="${a.id}">Určiť druh</button>`);
    }
    if (a.code !== 'personal' && (a.status === 'requested' || (!a.started && ['reported', 'informative'].includes(a.status)))) x.push(`<button class="btn btn-ghost btn-sm" type="button" data-withdraw="${a.id}">Stiahnuť</button>`);
    if (a.status === 'approved' && !a.started && a.rule !== 'payroll') x.push(`<button class="btn btn-ghost btn-sm" type="button" data-cancel="${a.id}">Požiadať o zrušenie</button>`);
    if ((a.needs_doc || a.rule === 'payroll') && ['approved', 'reported', 'informative', 'requested', 'cancel_requested'].includes(a.status)) x.push(absDocUpload(a));
    return x.join(' ');
  };
  box.innerHTML = `<h2 class="block-sm">Plán neprítomností</h2>
    <p class="small muted">${m.informative
      ? 'Ako starosta dochádzku nemáte. Vaše záznamy sú informatívne – kolegovia vidia, kedy ste mimo úradu (nie dôvod).'
      : 'Dovolenku, náhradné voľno, neplatené voľno, služobnú cestu a prácu z domu schvaľuje starosta, zástupca alebo poverená osoba. Lekára, sprevádzanie, OČR a prekážku v práci iba oznámite a priložíte potvrdenie. PN zapisuje mzdová agenda. Odchod k lekárovi, na OČR alebo iný osobný odchod z kiosku sa tu zapíše sám; pri inom odchode vyberte jeho druh. Kolegovia vidia, kedy chýbate, nie dôvod.'}</p>
    ${m.balances.length ? `<div class="stats block-sm">${m.balances.map((b) => `<div class="stat"><span>Dovolenka ${b.year}</span><b>${b.set ? `zostáva ${absDays(b.left)}` : 'nárok nezadaný'}</b>
      <span>${b.set ? `nárok ${absDays(b.entitled)}${b.carried ? ` + prenesené ${absDays(b.carried)}` : ''} · čerpané ${absDays(b.used)}${b.pending ? ` · čaká ${absDays(b.pending)}` : ''}` : `doplní mzdová agenda${b.used || b.pending ? ` · zapísané ${absDays(b.used + b.pending)}` : ''}`}</span></div>`).join('')}</div>` : ''}
    ${m.missing_docs.length ? `<div class="result-box warn small block-sm"><strong>Chýba doklad:</strong> ${m.missing_docs.map((a) => `${h(a.kind)} ${h(a.range)}`).join(' · ')}</div>` : ''}
    <form class="panel stack block-sm" id="abs-form" novalidate><h3>${m.informative ? 'Zapísať, kedy budem mimo úradu' : 'Nová žiadosť alebo oznámenie'}</h3>
      <div class="form-grid">
        <div class="field"><label for="abs-kind">Druh</label><select id="abs-kind" required><option value="">Vyberte</option>${m.kinds.map((k) => `<option value="${k.id}">${h(k.name)}</option>`).join('')}</select></div>
        ${absPeriodFields('abs')}
        <div class="field"><label for="abs-note">Poznámka (nepovinné)</label><input id="abs-note" maxlength="300"></div>
      </div>
      <p class="small muted" id="abs-hint">Termíny na objednanie občanov sa zablokujú hneď po podaní; po zamietnutí alebo stiahnutí sa uvoľnia.</p>
      <div class="chips"><button class="btn btn-primary btn-sm" id="abs-submit">Odoslať</button></div>
      <div id="abs-result"></div></form>
    <h3 class="block-sm">Moje záznamy</h3>
    <div class="table-wrap"><table><thead><tr><th>Druh</th><th>Termín</th><th>Dni</th><th>Stav</th><th>Doklady</th><th></th></tr></thead><tbody>
      ${m.absences.map((a) => `<tr><td>${h(a.kind)}${a.note ? `<br><span class="small muted">${h(a.note)}</span>` : ''}</td><td>${h(a.range)}</td><td>${absDays(a.days)}</td>
        <td>${absStatus(a)}${a.decision_note ? `<br><span class="small muted">${a.decided_by ? `${h(a.decided_by)}: ` : ''}${h(a.decision_note)}</span>` : ''}</td>
        <td class="small">${absDocLinks(a) || (a.needs_doc ? '<span class="muted">chýba</span>' : '—')}</td><td>${act(a)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Zatiaľ žiadne záznamy.</td></tr>'}
    </tbody></table></div>`;

  const form = $('#abs-form', box);
  const onKind = () => {
    const k = kindById($('#abs-kind').value);
    absShowUnit(form, absUnitFor(k, 'abs'), !!k?.hours_ok);
    $('#abs-submit').textContent = !k ? 'Odoslať' : m.informative ? 'Zapísať' : k.rule === 'report' ? 'Oznámiť' : 'Požiadať o schválenie';
    $('#abs-hint').textContent = k?.needs_doc ? 'Po návrate priložte doklad (PDF alebo fotografiu). Uloží sa zašifrovane; vidíte ho vy, starosta a mzdová agenda.'
      : 'Termíny na objednanie občanov sa zablokujú hneď po podaní; po zamietnutí alebo stiahnutí sa uvoľnia.';
  };
  $('#abs-kind').addEventListener('change', onKind); $('#abs-in-hours').addEventListener('change', onKind); onKind();
  form.onsubmit = guard(async () => {
    const k = kindById($('#abs-kind').value); if (!k) throw new Error('Vyberte druh neprítomnosti.');
    const unit = absUnitFor(k, 'abs');
    const r = await api('/api/absences', { method: 'POST', body: { kind_id: k.id, note: $('#abs-note').value, ...absReadPeriod('abs', unit) } });
    if (r.warning) toast(r.warning, true);
    toast(r.absence.status === 'requested' ? 'Žiadosť je odoslaná na schválenie.' : 'Záznam je uložený.');
    await attAbsMine(box);
    if (r.collisions.length) $('#abs-result').innerHTML = absBookings(r.collisions);
  });
  box.addEventListener('change', guard(async (e) => {
    if (e.target.dataset.docUp) { await absUpload(e.target); attAbsMine(box); }
  }));
  box.addEventListener('click', guard(async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.pick) {
      const kindId = $(`[data-pick-for="${t.dataset.pick}"]`, box).value;
      await api(`/api/absences/${t.dataset.pick}/kind`, { method: 'POST', body: { kind_id: Number(kindId) } }); toast('Druh osobného odchodu je uložený.'); attAbsMine(box);
    } else if (t.dataset.withdraw && confirm('Stiahnuť tento záznam?')) {
      await api(`/api/absences/${t.dataset.withdraw}/withdraw`, { method: 'POST', body: {} }); toast('Záznam je stiahnutý.'); attAbsMine(box);
    } else if (t.dataset.cancel) {
      const note = prompt('Prečo rušíte schválenú neprítomnosť? (zrušenie musí schváliť starosta alebo poverená osoba)');
      if (note === null) return;
      await api(`/api/absences/${t.dataset.cancel}/withdraw`, { method: 'POST', body: { note } }); toast('Žiadosť o zrušenie je odoslaná.'); attAbsMine(box);
    } else if (t.dataset.docDel && confirm('Odstrániť tento doklad?')) {
      await api(`/api/absences/docs/${encodeURIComponent(t.dataset.docDel)}`, { method: 'DELETE' }); toast('Doklad je odstránený.'); attAbsMine(box);
    }
  }));
}

// ------------------------------------------------------------------ approvers
/** Correction form shared by approvers and payroll: new period or cancellation, always with a reason. */
function absCorrectForm(a) {
  return `<form class="panel stack block-sm" id="abs-cor" novalidate><h3>Opraviť: ${h(a.name)} · ${h(a.kind)} · ${h(a.range)}</h3>
    <div class="form-grid">${absPeriodFields('abs-cor')}
      <div class="field"><label for="abs-cor-note">Dôvod opravy</label><input id="abs-cor-note" maxlength="300" required></div></div>
    <label class="small"><input type="checkbox" id="abs-cor-cancel"> Zrušiť celý záznam</label>
    <div class="chips"><button class="btn btn-primary btn-sm">Uložiť opravu</button><button class="btn btn-ghost btn-sm" type="button" id="abs-cor-close">Zavrieť</button></div></form>`;
}
function absOpenCorrect(host, a, unit, done) {
  host.innerHTML = absCorrectForm(a);
  const form = $('#abs-cor', host);
  absShowUnit(form, unit);
  $('#abs-cor-from').value = a.date_from; $('#abs-cor-to').value = a.date_to;
  if (a.part !== 'hours') $('#abs-cor-part').value = a.part;
  if (a.start) { $('#abs-cor-start').value = a.start; $('#abs-cor-end').value = a.end; }
  $('#abs-cor-close').onclick = () => { host.innerHTML = ''; };
  form.onsubmit = guard(async () => {
    const cancel = $('#abs-cor-cancel').checked;
    if (cancel && !confirm('Naozaj zrušiť celý záznam?')) return;
    const r = await api(`/api/absences/${a.id}/correct`, { method: 'POST', body: { cancel, note: $('#abs-cor-note').value, ...absReadPeriod('abs-cor', unit) } });
    toast(cancel ? 'Záznam je zrušený.' : 'Záznam je opravený.'); await done();
    if (r.collisions.length) host.insertAdjacentHTML('afterbegin', absBookings(r.collisions));
  });
  form.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
const absUnitOf = (a) => (a.part === 'hours' ? 'hours' : a.vacation ? 'half' : 'day');

async function attAbsReview(box) {
  const fresh = box.cloneNode(false); box.replaceWith(fresh); box = fresh;
  const r = await api('/api/absences/review');
  const all = [...r.open, ...r.planned];
  const clash = (a) => (a.collisions.length ? `<br><span class="badge soon">objednaní: ${a.collisions.length}</span>` : '');
  const row = (a, actions) => `<tr><td>${h(a.name)}</td><td>${h(a.kind)}${a.note ? `<br><span class="small muted">${h(a.note)}</span>` : ''}</td><td>${h(a.range)}${clash(a)}</td>
    <td>${absDays(a.days)}</td><td>${absStatus(a)}</td><td>${actions}</td></tr>`;
  box.innerHTML = `<h2 class="block-sm">Neprítomnosti na schválenie</h2>
    <p class="small muted">Vlastnú žiadosť vybavuje iná osoba. Pri objednaných občanoch dohodnite presun s kolegom (Objednávky → kalendár). Každé rozhodnutie sa zapíše do nemenného registra dochádzky.</p>
    <div class="table-wrap"><table><thead><tr><th>Zamestnanec</th><th>Druh</th><th>Termín</th><th>Dni</th><th>Stav</th><th></th></tr></thead><tbody>
      ${r.open.map((a) => row(a, a.can_decide ? `<button class="btn btn-primary btn-sm" type="button" data-ok="${a.id}">${a.status === 'cancel_requested' ? 'Zrušiť' : 'Schváliť'}</button>
        <button class="btn btn-ghost btn-sm" type="button" data-no="${a.id}">${a.status === 'cancel_requested' ? 'Ponechať' : 'Zamietnuť'}</button>
        ${a.collisions.length ? `<button class="btn btn-ghost btn-sm" type="button" data-show="${a.id}">Objednaní</button>` : ''}` : '<span class="small muted">vybaví iná osoba</span>')).join('')
        || '<tr><td colspan="6" class="empty">Nič nečaká na vybavenie.</td></tr>'}
    </tbody></table></div>
    <div id="abs-detail"></div>
    <details class="block-sm"><summary>Platné a plánované neprítomnosti (${r.planned.length})</summary>
      <div class="table-wrap"><table><thead><tr><th>Zamestnanec</th><th>Druh</th><th>Termín</th><th>Dni</th><th>Stav</th><th></th></tr></thead><tbody>
      ${r.planned.map((a) => row(a, `${a.collisions.length ? `<button class="btn btn-ghost btn-sm" type="button" data-show="${a.id}">Objednaní</button> ` : ''}${a.rule !== 'payroll' && a.can_decide ? `<button class="btn btn-ghost btn-sm" type="button" data-fix="${a.id}">Opraviť</button>` : ''}`)).join('') || '<tr><td colspan="6" class="empty">Žiadne.</td></tr>'}
      </tbody></table></div></details>
    ${r.done.length ? `<details class="block-sm"><summary>Vybavené za posledných 30 dní (${r.done.length})</summary><ul class="small">
      ${r.done.map((a) => `<li>${h(a.name)}: ${h(a.kind)} ${h(a.range)} – ${h(a.status_label)}${a.decided_by ? ` (${h(a.decided_by)})` : ''}${a.decision_note ? `: ${h(a.decision_note)}` : ''}</li>`).join('')}</ul></details>` : ''}`;
  const reload = () => attAbsReview(box);
  box.addEventListener('click', guard(async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    const find = (id) => all.find((a) => a.id === Number(id));
    if (t.dataset.ok) {
      const a = find(t.dataset.ok);
      if (!confirm(a.status === 'cancel_requested' ? 'Zrušiť túto neprítomnosť? Termíny sa uvoľnia.' : `Schváliť neprítomnosť ${a.name}?`)) return;
      await api(`/api/absences/${a.id}/decide`, { method: 'POST', body: { approve: true } }); toast('Vybavené.'); reload();
    } else if (t.dataset.no) {
      const a = find(t.dataset.no);
      const note = prompt(a.status === 'cancel_requested' ? 'Prečo zrušenie neschvaľujete? (zamestnanec to uvidí)' : 'Dôvod zamietnutia (zamestnanec ho uvidí):');
      if (note === null) return;
      await api(`/api/absences/${a.id}/decide`, { method: 'POST', body: { approve: false, note } }); toast('Vybavené.'); reload();
    } else if (t.dataset.show) {
      $('#abs-detail', box).innerHTML = absBookings(find(t.dataset.show).collisions);
    } else if (t.dataset.fix) {
      const a = find(t.dataset.fix);
      absOpenCorrect($('#abs-detail', box), a, absUnitOf(a), reload);
    }
  }));
}

// ------------------------------------------------------------------ payroll (PN, OČR, vacation entitlement, missing documents)
let ABS_PAYROLL_YEAR = null;
async function attAbsPayroll(box) {
  const fresh = box.cloneNode(false); box.replaceWith(fresh); box = fresh;
  const p = await api('/api/absences/payroll' + (ABS_PAYROLL_YEAR ? `?year=${ABS_PAYROLL_YEAR}` : ''));
  box.innerHTML = `<h2 class="block-sm">Mzdová agenda: PN, OČR a dovolenky</h2>
    <form class="panel stack block-sm" id="abs-rec" novalidate><h3>Zapísať PN alebo OČR za zamestnanca</h3>
      <div class="form-grid">
        <div class="field"><label for="abs-rec-user">Zamestnanec</label><select id="abs-rec-user" required><option value="">Vyberte</option>${p.employees.map((e) => `<option value="${e.id}">${h(e.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="abs-rec-kind">Druh</label><select id="abs-rec-kind">${p.kinds.map((k) => `<option value="${k.id}">${h(k.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="abs-rec-from">Od</label><input type="date" id="abs-rec-from" required></div>
        <div class="field"><label for="abs-rec-to">Do (vrátane, predpoklad)</label><input type="date" id="abs-rec-to" required></div>
        <div class="field" data-hours-ok hidden><label class="small"><input type="checkbox" id="abs-rec-in-hours"> Iba časť dňa (v hodinách)</label></div>
        <div class="field" data-unit-hours hidden><label for="abs-rec-start">Čas od</label><input type="time" id="abs-rec-start" step="300"></div>
        <div class="field" data-unit-hours hidden><label for="abs-rec-end">Čas do</label><input type="time" id="abs-rec-end" step="300"></div>
        <div class="field" id="abs-rec-epn-box"><label for="abs-rec-epn">Číslo ePN (ak je)</label><input id="abs-rec-epn" maxlength="30" autocomplete="off"></div>
        <div class="field"><label for="abs-rec-note">Poznámka</label><input id="abs-rec-note" maxlength="300"></div>
      </div>
      <p class="small muted">Pri elektronickej PN prepíšte číslo z eSlužieb Sociálnej poisťovne. Pri papierovej PN po uložení priložte sken v zozname nižšie. OČR nemá číslo ePN – priložte potvrdenie od lekára. Koniec opravíte tlačidlom Opraviť.</p>
      <div class="chips"><button class="btn btn-primary btn-sm">Zapísať</button></div><div id="abs-rec-result"></div></form>
    <div id="abs-pay-detail"></div>
    <div class="table-wrap block-sm"><table><thead><tr><th>Zamestnanec</th><th>Druh</th><th>Termín</th><th>ePN</th><th>Doklady</th><th></th></tr></thead><tbody>
      ${p.records.map((a) => `<tr><td>${h(a.name)}</td><td>${h(a.kind)}</td><td>${h(a.range)}<br>${absStatus(a)}</td><td>${h(a.epn || '—')}</td><td class="small">${absDocLinks(a) || '—'}</td>
        <td>${['approved', 'reported'].includes(a.status) ? `${absDocUpload(a)} ${a.user_id !== session.user.id ? `<button class="btn btn-ghost btn-sm" type="button" data-fix="${a.id}">Opraviť</button>` : ''}` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Žiadne PN ani OČR v tomto roku.</td></tr>'}
    </tbody></table></div>
    ${p.missing_docs.length ? `<div class="result-box warn small block-sm"><strong>Chýbajúce doklady (posledných 180 dní):</strong>
      <ul>${p.missing_docs.map((a) => `<li>${h(a.name)}: ${h(a.kind)} ${h(a.range)}</li>`).join('')}</ul></div>` : ''}
    <h3 class="block-sm">Nárok na dovolenku</h3>
    <div class="chips"><label for="abs-year" class="small">Rok</label><select id="abs-year">${[p.year - 1, p.year, p.year + 1].map((y) => `<option ${y === p.year ? 'selected' : ''}>${y}</option>`).join('')}</select></div>
    <p class="small muted">Nárok podľa Zákonníka práce a prenesené dni zadáva mzdová agenda; portál ho nepočíta, iba ukazuje zostatok a upozorní na prečerpanie.</p>
    <div class="table-wrap"><table><thead><tr><th>Zamestnanec</th><th>Nárok</th><th>Prenesené</th><th>Čerpané</th><th>Čaká</th><th>Zostáva</th><th></th></tr></thead><tbody>
      ${p.vacation.map((v) => `<tr data-vac="${v.user_id}"><td>${h(v.name)}</td>
        <td><input class="vac-ent" inputmode="decimal" size="4" value="${v.set ? h(String(v.entitled).replace('.', ',')) : ''}" aria-label="Nárok ${h(v.name)}"></td>
        <td><input class="vac-car" inputmode="decimal" size="4" value="${v.set ? h(String(v.carried).replace('.', ',')) : ''}" aria-label="Prenesené ${h(v.name)}"></td>
        <td>${absDays(v.used)}</td><td>${absDays(v.pending)}</td><td>${v.set ? `<strong>${absDays(v.left)}</strong>` : '—'}</td>
        <td><button class="btn btn-ghost btn-sm" type="button" data-vac-save="${v.user_id}">Uložiť</button></td></tr>`).join('') || '<tr><td colspan="7" class="empty">Žiadni zamestnanci.</td></tr>'}
    </tbody></table></div>`;
  const reload = () => attAbsPayroll(box);
  $('#abs-year', box).onchange = (e) => { ABS_PAYROLL_YEAR = Number(e.target.value); reload(); };
  const recForm = $('#abs-rec', box);
  const recKind = () => p.kinds.find((k) => k.id === Number($('#abs-rec-kind').value));
  const recUnit = () => (recKind()?.hours_ok && $('#abs-rec-in-hours').checked ? 'hours' : 'day');
  const onRecKind = () => {
    const k = recKind();
    $$('[data-hours-ok]', recForm).forEach((el) => { el.hidden = !k?.hours_ok; });
    $$('[data-unit-hours]', recForm).forEach((el) => { el.hidden = recUnit() !== 'hours'; });
    $('#abs-rec-to').closest('.field').hidden = recUnit() === 'hours';
    $('#abs-rec-epn-box').hidden = k?.code === 'ocr';
  };
  $('#abs-rec-kind').onchange = onRecKind; $('#abs-rec-in-hours').onchange = onRecKind; onRecKind();
  recForm.onsubmit = guard(async () => {
    const hoursPart = recUnit() === 'hours';
    const r = await api('/api/absences/record', { method: 'POST', body: { user_id: $('#abs-rec-user').value, kind_id: $('#abs-rec-kind').value, date_from: $('#abs-rec-from').value,
      date_to: hoursPart ? $('#abs-rec-from').value : $('#abs-rec-to').value, part: hoursPart ? 'hours' : 'day', start: hoursPart ? $('#abs-rec-start').value : undefined, end: hoursPart ? $('#abs-rec-end').value : undefined,
      epn: recKind()?.code === 'ocr' ? '' : $('#abs-rec-epn').value, note: $('#abs-rec-note').value } });
    toast('Zapísané. Zamestnanec dostal upozornenie.'); await reload();
    if (r.collisions.length) $('#abs-rec-result').innerHTML = absBookings(r.collisions);
  });
  box.addEventListener('change', guard(async (e) => { if (e.target.dataset.docUp) { await absUpload(e.target); reload(); } }));
  box.addEventListener('click', guard(async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.vacSave) {
      const tr = t.closest('tr');
      await api('/api/absences/vacation', { method: 'PUT', body: { user_id: Number(t.dataset.vacSave), year: p.year, entitled_days: $('.vac-ent', tr).value, carried_days: $('.vac-car', tr).value } });
      toast('Nárok je uložený.'); reload();
    } else if (t.dataset.fix) {
      const a = p.records.find((x) => x.id === Number(t.dataset.fix));
      absOpenCorrect($('#abs-pay-detail', box), a, a.part === 'hours' ? 'hours' : 'day', reload);
    } else if (t.dataset.docDel && confirm('Odstrániť tento doklad?')) {
      await api(`/api/absences/docs/${encodeURIComponent(t.dataset.docDel)}`, { method: 'DELETE' }); toast('Doklad je odstránený.'); reload();
    }
  }));
}

// ------------------------------------------------------------------ who is away (everyone at the office)
let ABS_CAL_FROM = null;
async function attAbsCalendar(box) {
  const fresh = box.cloneNode(false); box.replaceWith(fresh); box = fresh;
  const c = await api('/api/absences/calendar' + (ABS_CAL_FROM ? `?from=${ABS_CAL_FROM}` : ''));
  const byPerson = new Map();
  for (const x of c.items) { if (!byPerson.has(x.name)) byPerson.set(x.name, []); byPerson.get(x.name).push(x); }
  box.innerHTML = `<h2 class="block-sm">Kto chýba</h2>
    <div class="chips"><button class="btn btn-ghost btn-sm" type="button" data-cal="-31" aria-label="Predchádzajúcich 31 dní">‹</button>
      <span class="small">${attDate(c.from)} – ${attDate(c.to)}</span>
      <button class="btn btn-ghost btn-sm" type="button" data-cal="31" aria-label="Nasledujúcich 31 dní">›</button></div>
    <p class="small muted">Iba kto a kedy – dôvod neprítomnosti tu nie je. „Plánované“ znamená, že žiadosť ešte nie je schválená.</p>
    <div class="table-wrap"><table><thead><tr><th>Meno</th><th>Kedy</th></tr></thead><tbody>
      ${[...byPerson.entries()].map(([name, list]) => `<tr><td>${h(name)}</td><td>${list.map((x) => `${h(x.range)}${x.planned ? ' <span class="badge soon">plánované</span>' : ''}`).join('<br>')}</td></tr>`).join('')
        || '<tr><td colspan="2" class="empty">V tomto období nikto nechýba.</td></tr>'}
    </tbody></table></div>
    ${c.holidays.length ? `<p class="small muted">Sviatky: ${c.holidays.map((x) => `${attDate(x.date)} ${h(x.name)}`).join(' · ')}</p>` : ''}`;
  box.addEventListener('click', (e) => {
    const t = e.target.closest('[data-cal]'); if (!t) return;
    ABS_CAL_FROM = addDaysStr(c.from, Number(t.dataset.cal)); attAbsCalendar(box);
  });
}

/** Stage C sections for the attendance tab: own plan, approvals, payroll and the calendar, by role. */
async function attAbsences(box) {
  const u = session.user;
  box.innerHTML = '<div id="abs-mine"></div><div id="abs-review"></div><div id="abs-payroll"></div><div id="abs-cal"></div>';
  let canApprove = u.role === 'mayor' || u.role === 'deputy'; let isPayroll = u.role === 'mayor';
  if (u.role === 'employee' || u.role === 'mayor') {
    const mine = await api('/api/absences/mine');
    canApprove = mine.can_approve; isPayroll = mine.is_payroll;
    await attAbsMine($('#abs-mine', box));
  }
  if (canApprove) await attAbsReview($('#abs-review', box));
  if (isPayroll) await attAbsPayroll($('#abs-payroll', box));
  await attAbsCalendar($('#abs-cal', box));
}
