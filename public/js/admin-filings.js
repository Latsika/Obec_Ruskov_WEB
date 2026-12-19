'use strict';
// Záložka „Podateľňa“: spoločný zoznam, moje oddelenia, pridelené mne. Prevzatie, pridelenie, posunutie, stav, odpoveď, poznámka.
const FILING_KIND = { created: 'Podanie', taken: 'Prevzaté', assigned: 'Pridelené', moved: 'Posunuté', status: 'Zmena stavu', reply: 'Odpoveď občanovi', citizen_reply: 'Doplnenie od občana', note: 'Interná poznámka' };
const FILING = { box: 'pool', closed: false, meta: null };
const filingTime = (s) => new Date(String(s).replace(' ', 'T') + 'Z').toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

VIEWS.filings = async function () {
  FILING.meta = await api('/api/staff/filings/meta');
  const lead = session.user.role === 'mayor' || session.user.deputyMayor;
  main().innerHTML = `<h1>Podateľňa</h1>
    <p class="muted">${lead ? 'Vidíte všetky podania a môžete ich prideliť zamestnancovi alebo oddeleniu. Podania pre Vedenie obce vybavujete sami.' : 'Podania bez oddelenia sú v spoločnom zozname – prevezmite si ich alebo ich posuňte správnemu oddeleniu.'}</p>
    <div class="section-head">
      <div class="seg" role="group" aria-label="Zoznam">
        <button type="button" data-box="pool">Spoločný zoznam</button>
        <button type="button" data-box="departments">Moje oddelenia</button>
        <button type="button" data-box="mine">Pridelené mne</button>
        <button type="button" data-box="all">Všetky, ktoré vidím</button>
      </div>
      <label class="check"><input type="checkbox" id="fs-closed"> Uzavreté</label>
    </div>
    <div id="fs-list"><p class="muted">Načítavam…</p></div>
    <div id="fs-detail"></div>`;
  main().addEventListener('click', (e) => {
    const b = e.target.closest('[data-box]'); if (b) { FILING.box = b.dataset.box; loadFilings(); }
    const r = e.target.closest('[data-filing]'); if (r) openFiling(Number(r.dataset.filing));
  });
  $('#fs-closed').onchange = (e) => { FILING.closed = e.target.checked; loadFilings(); };
  await loadFilings();
};

async function loadFilings() {
  $$('[data-box]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.box === FILING.box));
  const { filings } = await api(`/api/staff/filings?box=${FILING.box}&closed=${FILING.closed ? 1 : 0}`);
  $('#fs-list').innerHTML = filings.length ? `<div class="table-wrap"><table><thead><tr><th>Číslo</th><th>Predmet</th><th>Podal(a)</th><th>Oddelenie</th><th>Vybavuje</th><th>Stav</th><th>Lehota</th></tr></thead><tbody>
    ${filings.map((f) => `<tr><td><button class="btn btn-ghost btn-sm" type="button" data-filing="${f.id}">${h(f.code)}</button></td><td>${h(f.subject)}</td><td>${h(f.citizen_name)}</td>
      <td>${h(f.department)}</td><td>${h(f.assignee || '—')}</td><td><span class="badge">${h(f.status_label)}</span></td>
      <td class="${f.overdue ? 'overdue' : ''}">${fmtDay(f.due_date, { day: 'numeric', month: 'numeric', year: 'numeric' })}${f.overdue ? ' (po lehote)' : ''}</td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty">V tomto zozname nie je žiadne podanie.</div>';
}

async function openFiling(id) {
  const { filing: f, events, can_handle: canHandle, can_assign: canAssign } = await api(`/api/staff/filings/${id}`);
  const m = FILING.meta; const closed = m.closed.includes(f.status);
  const me = session.user.id;
  const box = $('#fs-detail');
  box.innerHTML = `<section class="panel stack block-sm">
    <div class="section-head"><h3>${h(f.code)}: ${h(f.subject)}</h3><span class="badge">${h(f.status_label)}</span></div>
    <p class="small muted">Podal(a): ${h(f.citizen_name)} (${h(f.citizen_email)}) · ${filingTime(f.created_at)} · oddelenie: ${h(f.department)} · vybavuje: ${h(f.assignee || 'zatiaľ nikto')} · lehota ${fmtDay(f.due_date, { day: 'numeric', month: 'numeric', year: 'numeric' })}</p>
    <p class="pre-wrap">${h(f.body)}</p>
    <p><button class="btn btn-ghost btn-sm" type="button" id="fs-receipt">Potvrdenie o prijatí (tlač)</button></p>
    ${events.some((ev) => ev.files.length) ? '<p class="result-box warn small">Prílohy otvárajte opatrne – zatiaľ nie sú kontrolované antivírusom.</p>' : ''}
    <h4 class="kicker">História</h4>
    <ol class="filing-events">${events.map((ev) => `<li class="${ev.kind === 'note' ? 'note' : ''}"><span class="small muted">${filingTime(ev.created_at)} · ${h(FILING_KIND[ev.kind] || ev.kind)} · ${h(ev.actor_name)}${ev.visible_to_citizen ? '' : ' · nevidí občan'}</span>
      <p class="pre-wrap">${h(ev.text)}${ev.detail ? '\n' + h(ev.detail) : ''}</p>${filingFilesList(ev.files)}</li>`).join('')}</ol>
    <div class="chips">${canHandle && f.assignee_id !== me ? '<button class="btn btn-primary btn-sm" type="button" id="fs-take">Prevziať</button>' : ''}</div>
    ${canAssign ? `<form class="stack" id="fs-assign"><h4>Prideliť alebo posunúť</h4><div class="form-grid">
      <div class="field"><label for="fs-dept">Oddelenie</label><select id="fs-dept">${f.department_id === null ? '<option value="">Spoločný zoznam</option>' : ''}${m.departments.map((d) => `<option value="${d.id}" ${d.id === f.department_id ? 'selected' : ''}>${h(d.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="fs-assignee">Zamestnanec (nepovinné)</label><select id="fs-assignee"></select></div></div>
      <div class="field"><label for="fs-reason">Dôvod (povinný pri posunutí na iné oddelenie)</label><input id="fs-reason" maxlength="1000" placeholder="napr. patrí na stavebný úrad"></div>
      <div><button class="btn btn-ghost btn-sm">Uložiť pridelenie</button></div></form>` : ''}
    ${canHandle ? `<form class="stack" id="fs-reply"><h4>Odpoveď občanovi</h4><div class="field"><label for="fs-reply-text">Text (občan ho uvidí v konte a dostane e-mail)</label><textarea id="fs-reply-text" rows="4" maxlength="10000" required></textarea></div><div id="fs-reply-files"></div><div><button class="btn btn-primary btn-sm">Odoslať odpoveď</button></div></form>
      <form class="stack" id="fs-status"><h4>Zmena stavu</h4><div class="form-grid">
        <div class="field"><label for="fs-st">Nový stav</label><select id="fs-st">${Object.entries(m.statuses).filter(([k]) => k !== 'prijate' && k !== f.status).map(([k, v]) => `<option value="${k}">${h(v)}</option>`).join('')}</select></div>
        <div class="field"><label for="fs-st-reason">Odôvodnenie (občan ho uvidí)</label><input id="fs-st-reason" maxlength="5000"></div></div>
        <p class="hint">Pri stavoch Čaká na občana, Vybavené a Odložené je odôvodnenie povinné.</p>
        <div><button class="btn btn-ghost btn-sm">Zmeniť stav</button></div></form>` : '<p class="small muted">Odpovedá občanovi a mení stav zodpovedné oddelenie.</p>'}
    <form class="stack" id="fs-note"><h4>Interná poznámka</h4><div class="field"><label for="fs-note-text">Poznámka (občan ju nevidí)</label><textarea id="fs-note-text" rows="2" maxlength="5000" required></textarea></div><div><button class="btn btn-ghost btn-sm">Pridať poznámku</button></div></form>
    ${closed ? '<p class="small muted">Podanie je uzavreté. Znovu ho otvoríte zmenou stavu.</p>' : ''}
  </section>`;
  const refresh = async () => { await loadFilings(); await openFiling(id); };
  const post = (path, body, msg) => guard(async () => { await api(`/api/staff/filings/${id}/${path}`, { method: 'POST', body: body() }); toast(msg); await refresh(); });
  const fillAssignees = () => {
    const sel = $('#fs-assignee'); if (!sel) return;
    const dept = Number($('#fs-dept').value) || null;
    const people = m.staff.filter((s) => dept === null || s.departments.includes(dept));
    sel.innerHTML = '<option value="">— nikto, iba oddelenie —</option>' + people.map((s) => `<option value="${s.id}" ${s.id === f.assignee_id ? 'selected' : ''}>${h(s.name)}</option>`).join('');
  };
  if ($('#fs-assign')) { fillAssignees(); $('#fs-dept').onchange = fillAssignees; }
  $('#fs-take')?.addEventListener('click', post('take', () => ({}), 'Podanie je prevzaté.'));
  $('#fs-assign')?.addEventListener('submit', post('assign', () => ({ department_id: Number($('#fs-dept').value) || null, assignee_id: Number($('#fs-assignee').value) || null, reason: $('#fs-reason').value }), 'Pridelenie je uložené.'));
  const replyPicker = $('#fs-reply-files') ? attachmentPicker($('#fs-reply-files')) : null;
  $('#fs-receipt').onclick = guard(async () => printFilingReceipt((await api(`/api/staff/filings/${id}/receipt`)).receipt));
  $('#fs-reply')?.addEventListener('submit', guard(async () => {
    if (replyPicker.busy()) throw new Error('Počkajte, kým sa nahrajú všetky prílohy.');
    if (replyPicker.failed()) throw new Error('Niektorú prílohu sa nepodarilo nahrať. Odoberte ju alebo ju nahrajte znova.');
    await api(`/api/staff/filings/${id}/reply`, { method: 'POST', body: { text: $('#fs-reply-text').value, file_ids: replyPicker.ids() } });
    toast('Odpoveď je odoslaná.'); await refresh();
  }));
  $('#fs-status')?.addEventListener('submit', post('status', () => ({ status: $('#fs-st').value, reason: $('#fs-st-reason').value }), 'Stav je zmenený.'));
  $('#fs-note').addEventListener('submit', post('note', () => ({ text: $('#fs-note-text').value }), 'Poznámka je pridaná.'));
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
