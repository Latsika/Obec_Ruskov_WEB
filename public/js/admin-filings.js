'use strict';
// Záložka „Podateľňa“: spoločný zoznam, moje oddelenia, pridelené mne. Prevzatie, pridelenie, posunutie, stav, odpoveď, poznámka,
// zmena lehoty; prehľad pre vedenie a export pre registratúru (CSV).
const FILING_KIND = { created: 'Podanie', taken: 'Prevzaté', assigned: 'Pridelené', moved: 'Posunuté', status: 'Zmena stavu', reply: 'Odpoveď občanovi', citizen_reply: 'Doplnenie od občana', note: 'Interná poznámka' };
const FILING = { box: 'pool', closed: false, meta: null };
const filingTime = (s) => new Date(String(s).replace(' ', 'T') + 'Z').toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

VIEWS.filings = async function () {
  FILING.meta = await api('/api/staff/filings/meta');
  const lead = session.user.role === 'mayor' || session.user.deputyMayor;
  const overview = lead || session.user.role === 'admin';
  const today = new Date().toLocaleDateString('sv-SE');
  main().innerHTML = `<h1>Podateľňa</h1>
    <p class="muted">${lead ? 'Vidíte všetky podania a môžete ich prideliť zamestnancovi alebo oddeleniu. Podania pre Vedenie obce vybavujete sami.' : 'Podania bez oddelenia sú v spoločnom zozname – prevezmite si ich alebo ich posuňte správnemu oddeleniu.'}</p>
    <div class="section-head">
      <div class="seg" role="group" aria-label="Zoznam">
        <button type="button" data-box="pool">Spoločný zoznam</button>
        <button type="button" data-box="departments">Moje oddelenia</button>
        <button type="button" data-box="mine">Pridelené mne</button>
        <button type="button" data-box="all">Všetky, ktoré vidím</button>
        ${overview ? '<button type="button" data-box="overview">Prehľad</button>' : ''}
      </div>
      <label class="check"><input type="checkbox" id="fs-closed"> Uzavreté</label>
    </div>
    <details class="block-sm"><summary>Export pre registratúru (CSV)</summary>
      <div class="form-grid">
        <div class="field"><label for="fs-ex-from">Prijaté od</label><input type="date" id="fs-ex-from" value="${today.slice(0, 4)}-01-01"></div>
        <div class="field"><label for="fs-ex-to">Prijaté do</label><input type="date" id="fs-ex-to" value="${today}"></div>
      </div>
      <p class="hint">Súbor obsahuje podania, ktoré vidíte, vrátane uzavretých. Otvoríte ho v Exceli.</p>
      <p><a class="btn btn-ghost btn-sm" id="fs-ex-link" download>Stiahnuť CSV</a></p>
    </details>
    <div id="fs-list"><p class="muted">Načítavam…</p></div>
    <div id="fs-detail"></div>`;
  main().addEventListener('click', (e) => {
    const b = e.target.closest('[data-box]'); if (b) { FILING.box = b.dataset.box; loadFilings(); }
    const r = e.target.closest('[data-filing]'); if (r) openFiling(Number(r.dataset.filing));
  });
  $('#fs-closed').onchange = (e) => { FILING.closed = e.target.checked; loadFilings(); };
  const exportLink = () => { $('#fs-ex-link').href = `/api/staff/filings/export?from=${encodeURIComponent($('#fs-ex-from').value)}&to=${encodeURIComponent($('#fs-ex-to').value)}`; };
  $('#fs-ex-from').onchange = exportLink; $('#fs-ex-to').onchange = exportLink; exportLink();
  await loadFilings();
};

async function loadFilings() {
  $$('[data-box]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.box === FILING.box));
  $('#fs-closed').closest('label').hidden = FILING.box === 'overview';
  if (FILING.box === 'overview') return loadOverview();
  const { filings } = await api(`/api/staff/filings?box=${FILING.box}&closed=${FILING.closed ? 1 : 0}`);
  $('#fs-list').innerHTML = filings.length ? `<div class="table-wrap"><table><thead><tr><th>Číslo</th><th>Predmet</th><th>Podal(a)</th><th>Oddelenie</th><th>Vybavuje</th><th>Stav</th><th>Lehota</th></tr></thead><tbody>
    ${filings.map((f) => `<tr><td><button class="btn btn-ghost btn-sm" type="button" data-filing="${f.id}">${h(f.code)}</button></td><td>${h(f.subject)}</td><td>${h(f.citizen_name)}</td>
      <td>${h(f.department)}</td><td>${h(f.assignee || '—')}</td><td><span class="badge">${h(f.status_label)}</span></td>
      <td class="${f.overdue ? 'overdue' : ''}">${fmtDay(f.due_date, { day: 'numeric', month: 'numeric', year: 'numeric' })}${f.overdue ? ' (po lehote)' : f.due_soon ? ' (blíži sa)' : ''}</td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty">V tomto zozname nie je žiadne podanie.</div>';
}

// Prehľad pre starostu, zástupcu a administrátora: počty podľa oddelení, rozdelenie práce, podania po lehote.
async function loadOverview() {
  const o = await api('/api/staff/filings/overview');
  const day = (d) => fmtDay(d, { day: 'numeric', month: 'numeric', year: 'numeric' });
  const n = (v) => v || 0;
  $('#fs-list').innerHTML = `<div class="stats">
      <div class="stat"><span>Otvorené</span><b>${n(o.total.open)}</b></div>
      <div class="stat"><span>Neprevzaté</span><b>${n(o.total.unassigned)}</b></div>
      <div class="stat"><span>Po lehote</span><b class="${o.total.overdue ? 'overdue' : ''}">${n(o.total.overdue)}</b></div>
      <div class="stat"><span>Lehota do ${o.reminderDays} dní</span><b>${n(o.total.due_soon)}</b></div>
      <div class="stat"><span>Vybavené za 30 dní</span><b>${n(o.total.closed_30)}</b></div>
    </div>
    <h3>Podľa oddelení</h3>
    ${o.departments.length ? `<div class="table-wrap"><table><thead><tr><th>Oddelenie</th><th>Otvorené</th><th>Neprevzaté</th><th>Po lehote</th><th>Lehota do ${o.reminderDays} dní</th><th>Čaká na občana</th><th>Vybavené za 30 dní</th><th>Priemerne dní na vybavenie</th></tr></thead><tbody>
      ${o.departments.map((r) => `<tr><td>${h(r.department)}</td><td>${n(r.open)}</td><td>${n(r.unassigned)}</td><td class="${r.overdue ? 'overdue' : ''}">${n(r.overdue)}</td><td>${n(r.due_soon)}</td><td>${n(r.waiting)}</td><td>${n(r.closed_30)}</td><td>${r.avg_days ?? '—'}</td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty">Zatiaľ nie je žiadne podanie.</div>'}
    <h3>Kto čo vybavuje</h3>
    ${o.people.length ? `<div class="table-wrap"><table><thead><tr><th>Meno</th><th>Otvorené podania</th><th>Z toho po lehote</th></tr></thead><tbody>
      ${o.people.map((p) => `<tr><td>${h(p.name)}</td><td>${p.open}</td><td class="${p.overdue ? 'overdue' : ''}">${n(p.overdue)}</td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted">Nikto nemá prevzaté otvorené podanie.</p>'}
    <h3>Po lehote</h3>
    ${o.overdue.length ? `<div class="table-wrap"><table><thead><tr><th>Číslo</th><th>Predmet</th><th>Oddelenie</th><th>Vybavuje</th><th>Stav</th><th>Lehota</th></tr></thead><tbody>
      ${o.overdue.map((f) => `<tr><td><button class="btn btn-ghost btn-sm" type="button" data-filing="${f.id}">${h(f.code)}</button></td><td>${h(f.subject)}</td><td>${h(f.department)}</td><td>${h(f.assignee || '—')}</td><td>${h(f.status_label)}</td><td class="overdue">${day(f.due_date)}</td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted">Žiadne podanie nie je po lehote.</p>'}`;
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
    ${canHandle ? '' : '<p class="result-box small">Toto podanie vybavuje oddelenie, ktorému patrí. Vidíte ho len na čítanie.</p>'}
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
    ${canHandle && !closed ? `<form class="stack" id="fs-deadline"><h4>Lehota na vybavenie</h4><div class="form-grid">
      <div class="field"><label for="fs-due">Nová lehota</label><input type="date" id="fs-due" value="${h(f.due_date)}" required></div>
      <div class="field"><label for="fs-due-reason">Dôvod zmeny (zapíše sa do internej histórie)</label><input id="fs-due-reason" maxlength="1000" required placeholder="napr. čakáme na vyjadrenie inej inštitúcie"></div></div>
      <div><button class="btn btn-ghost btn-sm">Zmeniť lehotu</button></div></form>` : ''}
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
  $('#fs-deadline')?.addEventListener('submit', post('deadline', () => ({ due_date: $('#fs-due').value, reason: $('#fs-due-reason').value }), 'Lehota je zmenená.'));
  $('#fs-note').addEventListener('submit', post('note', () => ({ text: $('#fs-note-text').value }), 'Poznámka je pridaná.'));
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
