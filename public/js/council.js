'use strict';
// Priestor Zastupiteľstvo: diskusie, zasadnutia, členovia.
const C = { view: 'threads', threads: [], current: null, members: [], categories: [], filter: '', cat: '', timer: null };
const RSVP = { yes: 'Prídem', no: 'Neprídem', excused: 'Ospravedlňujem sa' };

document.addEventListener('DOMContentLoaded', async () => {
  await initCommon();
  if (!session.user) { location.replace('/prihlasenie?next=/zastupitelstvo'); return; }
  if (session.restricted) { location.replace('/zabezpecenie'); return; }
  if (!session.user.council) { $('#council-main').innerHTML = '<div class="empty">Tento priestor je určený poslancom, starostovi a poverenému úradu.</div>'; return; }
  const m = await api('/api/council/members'); C.members = m.members; C.categories = m.categories;
  api('/api/council/podnety').then((r) => { const n = r.podnety.filter((p) => p.status === 'prijaty').length; $('#podnety-count').hidden = !n; $('#podnety-count').textContent = n; }).catch(() => {});
  if (session.user.role === 'mayor') { const a = document.createElement('a'); a.href = '/admin#mail'; a.className = 'btn btn-ghost btn-sm'; a.textContent = 'Poslať mail'; $('.council-head .seg').after(a); }
  if (session.user.role === 'mayor' || session.user.deputyMayor) { const a = document.createElement('a'); a.href = '/admin#waste'; a.className = 'btn btn-ghost btn-sm'; a.textContent = 'Odpady – nahrať údaje'; $('.council-head .seg').after(a); }
  if (REPORT_READERS.includes(session.user.role)) $('.council-head [data-view="reports"]').hidden = false;
  $$('.council-head [data-view]').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));
  route(); addEventListener('hashchange', route);
  setInterval(() => { if (!document.hidden && C.view === 'threads') refresh(); }, 20_000);
});

function route() {
  const hsh = location.hash;
  if (hsh === '#zasadnutia') go('meetings', false);
  else if (hsh === '#podnety' || /^#p\d+$/.test(hsh)) go('podnety', false, /^#p\d+$/.test(hsh) ? +hsh.slice(2) : null);
  else if (hsh === '#zaznamy') go('ledger', false);
  else if (hsh === '#clenovia') go('members', false);
  else if (hsh === '#reporty' && REPORT_READERS.includes(session.user.role)) go('reports', false);
  else go('threads', false, /^#t\d+$/.test(hsh) ? +hsh.slice(2) : null);
}
function go(view, push = true, threadId = null) {
  C.view = view;
  $$('.council-head [data-view]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.view === view));
  if (push) history.replaceState(null, '', { meetings: '#zasadnutia', members: '#clenovia', podnety: '#podnety', ledger: '#zaznamy', reports: '#reporty' }[view] || '#');
  ({ threads: () => showThreads(threadId), meetings: showMeetings, members: showMembers, podnety: () => showPodnety(threadId), ledger: showLedger, reports: () => renderReports($('#council-main'), { heading: 'h2' }).catch((e) => { $('#council-main').innerHTML = `<div class="form-error">${h(e.message)}</div>`; }) })[view]();
}
const ago = (s) => { const d = new Date(s.replace(' ', 'T') + 'Z'); const m = (Date.now() - d) / 60e3;
  return m < 1 ? 'teraz' : m < 60 ? `pred ${Math.floor(m)} min` : m < 1440 ? d.toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('sk-SK', { day: 'numeric', month: 'numeric' }); };

// ------------------------------------------------------------ diskusie
async function showThreads(openId) {
  $('#council-main').innerHTML = `<div class="chat" id="chat">
    <aside class="chat-list"><div class="chat-tools"><input type="search" id="th-q" placeholder="Hľadať tému…" aria-label="Hľadať tému"><button class="btn btn-primary btn-sm" id="th-new">+ Nová téma</button></div>
      <div class="chips chat-cats"><button class="chip" data-cat="" aria-pressed="true">Všetko</button>${C.categories.map((c) => `<button class="chip" data-cat="${h(c)}" aria-pressed="false">${h(c)}</button>`).join('')}</div>
      <div id="th-list" class="th-list"></div></aside>
    <section class="chat-pane" id="pane"><div class="empty">Vyberte tému zo zoznamu alebo založte novú.</div></section></div>`;
  $('#th-q').oninput = (e) => { C.filter = e.target.value.toLowerCase(); drawList(); };
  $('.chat-cats').onclick = (e) => { const b = e.target.closest('[data-cat]'); if (!b) return; C.cat = b.dataset.cat; $$('.chat-cats .chip').forEach((x) => x.setAttribute('aria-pressed', x === b)); drawList(); };
  $('#th-new').onclick = newThreadDialog;
  $('#th-list').onclick = (e) => { const t = e.target.closest('[data-t]'); if (t) openThread(+t.dataset.t); };
  await refreshList();
  if (openId) openThread(openId);
}
async function refreshList() { C.threads = (await api('/api/council/threads')).threads; drawList(); }
function drawList() {
  const list = C.threads.filter((t) => (!C.cat || t.category === C.cat) && (!C.filter || t.title.toLowerCase().includes(C.filter)));
  $('#th-list').innerHTML = list.map((t) => `<button class="th ${C.current === t.id ? 'active' : ''} ${t.unread ? 'unread' : ''}" data-t="${t.id}">
      <span class="th-top"><strong>${t.pinned ? '📌 ' : ''}${h(t.title)}</strong><small>${ago(t.last_activity)}</small></span>
      <span class="th-bottom"><small>${h(t.last_author || '')}: ${h(t.last_body)}</small>${t.unread ? `<span class="pill">${t.unread}</span>` : ''}</span>
      <span class="th-meta"><span class="badge">${h(t.category)}</span>${t.closed ? ' <span class="badge soon">uzavretá</span>' : ''} <small>${t.messages} príspevkov</small></span></button>`).join('') || '<div class="empty small">Žiadne témy.</div>';
}
async function openThread(id) {
  C.current = id; history.replaceState(null, '', '#t' + id);
  $('#chat').classList.add('show-thread');
  const d = await api('/api/council/threads/' + id);
  const t = d.thread; const pane = $('#pane');
  pane.innerHTML = `<div class="pane-head"><button class="icon-btn back-btn" id="back" aria-label="Späť na zoznam">‹</button>
      <div><h2>${h(t.title)}</h2><small class="muted">${h(t.category)} · založil(a) ${h(t.author || '')}</small></div>
      ${d.canModerate ? `<div class="chips"><button class="btn btn-ghost btn-sm" data-mod="pinned" data-v="${t.pinned ? 0 : 1}">${t.pinned ? 'Odopnúť' : 'Pripnúť'}</button><button class="btn btn-ghost btn-sm" data-mod="closed" data-v="${t.closed ? 0 : 1}">${t.closed ? 'Otvoriť' : 'Uzavrieť'}</button></div>` : ''}</div>
    <div class="msgs" id="msgs">${d.messages.map((m) => `<div class="msg ${m.user_id === d.me ? 'mine' : ''}">
        ${m.user_id === d.me ? '' : avatar({ id: m.user_id || 0, name: m.author || 'Občan' })}
        <div class="bubble ${m.deleted_at ? 'withdrawn' : ''}">${m.user_id === d.me ? '' : `<div class="who"><strong>${h(m.author || (m.user_id ? 'Bývalý člen' : 'Občan'))}</strong> <small>${h(m.title || m.role_sk || (m.user_id ? '' : 'podnet z webu'))}</small></div>`}
          ${m.deleted_at ? `<em>Správa bola stiahnutá ${h(new Date(m.deleted_at.replace(' ', 'T') + 'Z').toLocaleString('sk-SK'))}.</em><details><summary>Pôvodné znenie (zachované v registri)</summary><div class="text">${h(m.withdrawn_body || '').replace(/\n/g, '<br>')}</div></details>` : `<div class="text">${h(m.body).replace(/\n/g, '<br>')}</div>`}
          ${m.file_id ? `<a class="file" href="/api/council/files/${h(m.file_id)}">${I.doc}<span>${h(m.filename)}<small>${fmtBytes(m.file_size)}</small></span></a>` : ''}
          <div class="time">${new Date(m.created_at.replace(' ', 'T') + 'Z').toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}
          ${!m.deleted_at && (m.user_id === d.me || d.canModerate) ? ` · <button class="link-btn" data-del="${m.id}">stiahnuť</button>` : ''}</div></div></div>`).join('')}</div>
    <p class="reads small muted">✓ Prečítali: ${h(d.readBy.join(', ') || '—')}${d.notRead.length ? ` · Zatiaľ nie: ${h(d.notRead.join(', '))}` : ''}</p>
    ${t.closed && !d.canModerate ? '<div class="empty small">Téma je uzavretá.</div>' : `<form class="composer" id="composer">
      <label class="visually-hidden" for="msg-body">Správa</label><textarea id="msg-body" rows="2" placeholder="Napíšte správu…" maxlength="10000"></textarea>
      <div class="composer-actions"><label class="btn btn-ghost btn-sm attach">📎 Príloha<input type="file" id="msg-file" hidden accept=".pdf,.docx,.xlsx,.odt,.ods,.png,.jpg,.jpeg"></label><span id="file-name" class="small muted"></span>
      <button class="btn btn-primary btn-sm">Odoslať</button></div></form>`}`;
  const msgs = $('#msgs'); msgs.scrollTop = msgs.scrollHeight;
  $('#back').onclick = () => { $('#chat').classList.remove('show-thread'); C.current = null; history.replaceState(null, '', '#'); refreshList(); };
  pane.onclick = async (e) => {
    const del = e.target.closest('[data-del]'); if (del && confirm('Stiahnuť správu? V evidencii zostane záznam.')) { try { await api('/api/council/messages/' + del.dataset.del, { method: 'DELETE' }); openThread(id); } catch (ex) { toast(ex.message, true); } }
    const mod = e.target.closest('[data-mod]'); if (mod) { await api('/api/council/threads/' + id, { method: 'PATCH', body: { [mod.dataset.mod]: mod.dataset.v === '1' } }); openThread(id); refreshList(); }
  };
  $('#msg-file')?.addEventListener('change', (e) => { $('#file-name').textContent = e.target.files[0]?.name || ''; });
  $('#msg-body')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#composer').requestSubmit(); });
  $('#composer')?.addEventListener('submit', async (e) => {
    e.preventDefault(); const btn = $('button.btn-primary', e.target); btn.disabled = true;
    try {
      const file_id = await upload($('#msg-file').files[0]);
      await api(`/api/council/threads/${id}/messages`, { method: 'POST', body: { body: $('#msg-body').value, file_id } });
      openThread(id); refreshList();
    } catch (ex) { toast(ex.message, true); btn.disabled = false; }
  });
  refreshList();
}
async function refresh() { if (C.current) { const sc = $('#msgs'); const atBottom = sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 40; if (atBottom && !$('#msg-body')?.value) openThread(C.current); } else refreshList(); }
async function upload(f) {
  if (!f) return null;
  return (await api('/api/council/files?filename=' + encodeURIComponent(f.name), { method: 'POST', raw: f, headers: { 'Content-Type': 'application/octet-stream' } })).id;
}
function newThreadDialog() {
  const d = document.createElement('dialog'); d.className = 'narrow';
  d.innerHTML = `<div class="dialog-head"><h3>Nová téma</h3><button class="icon-btn" data-close aria-label="Zavrieť">✕</button></div>
    <form class="dialog-body" id="nt-form"><div class="field"><label for="nt-title">Názov</label><input id="nt-title" required maxlength="160"></div>
    <div class="field"><label for="nt-cat">Kategória</label><select id="nt-cat">${C.categories.map((c) => `<option>${h(c)}</option>`).join('')}</select></div>
    <div class="field"><label for="nt-body">Text</label><textarea id="nt-body" rows="5" required></textarea></div>
    <div class="field"><label for="nt-file">Príloha (nepovinné)</label><input type="file" id="nt-file" accept=".pdf,.docx,.xlsx,.odt,.ods,.png,.jpg,.jpeg"></div>
    <button class="btn btn-primary">Založiť a upozorniť členov</button></form>`;
  document.body.append(d); d.showModal();
  $('[data-close]', d).onclick = () => d.close(); d.addEventListener('close', () => d.remove());
  $('#nt-form', d).onsubmit = async (e) => {
    e.preventDefault();
    try { const file_id = await upload($('#nt-file', d).files[0]);
      const r = await api('/api/council/threads', { method: 'POST', body: { title: $('#nt-title', d).value, category: $('#nt-cat', d).value, body: $('#nt-body', d).value, file_id } });
      d.close(); await refreshList(); openThread(r.id); } catch (ex) { toast(ex.message, true); }
  };
}

// ------------------------------------------------------------ zasadnutia
async function showMeetings() {
  const { meetings, canCreate } = await api('/api/council/meetings');
  const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const card = (m) => `<article class="meeting ${m.status}">
      <div class="m-date"><small>${h(fmtDay(m.starts_at.slice(0, 10), { month: 'short' }))}</small><b>${+m.starts_at.slice(8, 10)}</b><small>${h(m.starts_at.slice(11))}</small></div>
      <div class="m-body"><h3>${h(m.title)} ${m.status === 'cancelled' ? '<span class="badge soon">zrušené</span>' : m.status === 'done' ? '<span class="badge">uskutočnené</span>' : ''}</h3>
        <p class="small muted">${h(fmtDay(m.starts_at.slice(0, 10)))} o ${h(m.starts_at.slice(11))}${m.place ? ' · ' + h(m.place) : ''}</p>
        ${m.agenda ? `<details><summary class="small">Program</summary><p class="small agenda-text">${h(m.agenda).replace(/\n/g, '<br>')}</p></details>` : ''}
        <div class="items"><h4 class="kicker">Body programu</h4>${m.items.length ? m.items.map((it) => `<div class="item-row ${['stiahnuty', 'presunuty'].includes(it.status) ? 'out' : ''}">
            <span class="num">${it.seq}</span><div><strong class="title">${h(it.title)}</strong>${it.podnet_code ? ` <a class="badge" href="#p${it.podnet_id}">${h(it.podnet_code)}</a>` : ''}
              <br><small class="muted">${h(it.proposer_name)} · <span class="badge ${it.status === 'navrhnuty' ? 'soon' : ''}">${h(it.status_label)}</span>${it.status_reason ? ' · ' + h(it.status_reason) : ''}${it.resolution ? ' · ' + h(it.resolution) : ''}</small>
              ${it.description ? `<br><small>${h(it.description)}</small>` : ''}</div>
            <div class="chips">${m.status === 'planned' && canCreate ? `${it.status === 'navrhnuty' ? `<button class="btn btn-ghost btn-sm" data-item="${it.id}" data-to="zaradeny">Zaradiť</button>` : ''}${['zaradeny', 'navrhnuty'].includes(it.status) ? `<button class="btn btn-ghost btn-sm" data-item="${it.id}" data-to="presunuty">Presunúť</button><button class="btn btn-danger btn-sm" data-item="${it.id}" data-to="stiahnuty">Stiahnuť</button>` : ''}` : ''}
              ${m.status !== 'cancelled' && canCreate && it.status === 'zaradeny' ? `<button class="btn btn-primary btn-sm" data-item="${it.id}" data-to="prerokovany">Prerokovaný</button>` : ''}
              ${!canCreate && it.status === 'navrhnuty' && it.proposer_name === session.user.name ? `<button class="btn btn-danger btn-sm" data-item="${it.id}" data-to="stiahnuty">Stiahnuť môj návrh</button>` : ''}</div></div>`).join('') : '<p class="small muted">Zatiaľ žiadne body.</p>'}
          ${m.status === 'planned' ? `<form class="inline block-sm" data-additem="${m.id}"><div class="field"><label class="visually-hidden" for="ai-${m.id}">Nový bod</label><input id="ai-${m.id}" placeholder="${canCreate ? 'Pridať bod programu' : 'Navrhnúť bod programu'}" maxlength="200"></div><button class="btn btn-ghost btn-sm">${canCreate ? 'Pridať' : 'Navrhnúť'}</button></form>` : ''}
          <p class="hint">Body sa nedajú zmazať – iba stiahnuť alebo presunúť s odôvodnením. Každá zmena je v registri.</p></div>
        <div class="rsvp-counts small"><span class="ok">✓ ${m.counts.yes} príde</span> · <span class="bad">${m.counts.no} nepríde</span> · ${m.counts.excused} ospravedlnení · ${m.counts.none} bez odpovede</div>
        ${m.status === 'planned' ? `<div class="chips rsvp">${Object.entries(RSVP).map(([k, v]) => `<button class="chip" data-rsvp="${k}" data-m="${m.id}" aria-pressed="${m.mine === k}">${v}</button>`).join('')}</div>` : ''}
        <details><summary class="small">Kto potvrdil</summary><ul class="rsvp-list small">${m.rsvp.map((r) => `<li><span>${h(r.name)} <small class="muted">${h(r.role)}</small></span><span class="${r.answer === 'yes' ? 'ok' : r.answer ? 'bad' : 'muted'}">${r.answer ? RSVP[r.answer] : '—'}</span></li>`).join('')}</ul></details>
        <div class="chips">${m.thread_id ? `<a class="btn btn-ghost btn-sm" href="#t${m.thread_id}">Materiály a diskusia</a>` : ''}
          ${canCreate && m.status === 'planned' ? `<button class="btn btn-ghost btn-sm" data-st="done" data-m="${m.id}">Uskutočnené</button><button class="btn btn-danger btn-sm" data-st="cancelled" data-m="${m.id}">Zrušiť</button>` : ''}</div></div></article>`;
  const up = meetings.filter((m) => m.starts_at >= now && m.status === 'planned').reverse(); const past = meetings.filter((m) => !up.includes(m));
  $('#council-main').innerHTML = `${canCreate ? `<details class="panel" ${meetings.length ? '' : 'open'}><summary><strong>+ Zvolať zasadnutie</strong></summary>
      <form id="mt-form" class="block-sm"><div class="form-grid"><div class="field"><label for="mt-title">Názov</label><input id="mt-title" value="Zasadnutie obecného zastupiteľstva"></div>
      <div class="field"><label for="mt-date">Dátum</label><input type="date" id="mt-date" required></div><div class="field"><label for="mt-time">Čas</label><input type="time" id="mt-time" value="17:00" required></div>
      <div class="field"><label for="mt-place">Miesto</label><input id="mt-place" placeholder="zasadačka obecného úradu"></div></div>
      <div class="field"><label for="mt-agenda">Program</label><textarea id="mt-agenda" rows="5" placeholder="1. Otvorenie&#10;2. Kontrola uznesení&#10;3. …"></textarea></div>
      <button class="btn btn-primary">Zvolať a upozorniť členov</button></form></details>` : ''}
    <h2 class="block-sm">Nadchádzajúce</h2><div class="stack">${up.map(card).join('') || '<div class="empty">Žiadne zvolané zasadnutie.</div>'}</div>
    ${past.length ? `<h2 class="block-sm">Predchádzajúce</h2><div class="stack">${past.map(card).join('')}</div>` : ''}`;
  $('#mt-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/council/meetings', { method: 'POST', body: { title: $('#mt-title').value, date: $('#mt-date').value, time: $('#mt-time').value, place: $('#mt-place').value, agenda: $('#mt-agenda').value } });
      toast('Zasadnutie zvolané, členovia dostali upozornenie.'); showMeetings(); } catch (ex) { toast(ex.message, true); }
  });
  $('#council-main').onsubmit = async (e) => {
    const f = e.target.closest('[data-additem]'); if (!f) return; e.preventDefault();
    try { await api(`/api/council/meetings/${f.dataset.additem}/items`, { method: 'POST', body: { title: $('input', f).value } }); showMeetings(); } catch (ex) { toast(ex.message, true); }
  };
  $('#council-main').onclick = async (e) => {
    const it = e.target.closest('[data-item]');
    if (it) {
      const to = it.dataset.to; let reason = '', resolution = '';
      if (['stiahnuty', 'presunuty'].includes(to)) { reason = prompt(to === 'stiahnuty' ? 'Dôvod stiahnutia bodu (zapíše sa do registra):' : 'Dôvod presunu a na kedy:'); if (reason === null) return; }
      if (to === 'prerokovany') { resolution = prompt('Číslo uznesenia alebo výsledok (nepovinné):', '') ?? ''; }
      try { await api(`/api/council/items/${it.dataset.item}/status`, { method: 'POST', body: { status: to, reason, resolution } }); showMeetings(); } catch (ex) { toast(ex.message, true); }
      return;
    }
    const r = e.target.closest('[data-rsvp]');
    if (r) { const note = r.dataset.rsvp === 'excused' ? (prompt('Dôvod (nepovinné):') || '') : '';
      await api(`/api/council/meetings/${r.dataset.m}/rsvp`, { method: 'POST', body: { answer: r.dataset.rsvp, note } }); showMeetings(); }
    const s = e.target.closest('[data-st]');
    if (s && confirm('Zmeniť stav zasadnutia?')) { await api('/api/council/meetings/' + s.dataset.m, { method: 'PATCH', body: { status: s.dataset.st } }); showMeetings(); }
  };
}

// ------------------------------------------------------------ členovia
function showMembers() {
  $('#council-main').innerHTML = `<p class="muted">Členovia priestoru Zastupiteľstvo. Prístup udeľuje administrátor obce.</p>
    <div class="pick-grid">${C.members.map((m) => `<div class="pick person-pick">${avatar(m, 'lg')}<span><b>${h(m.name)}</b><br><small>${h(m.title || m.role_sk)}</small><br><small class="muted">${m.last_login_at ? 'naposledy ' + fmtDate(m.last_login_at) : 'ešte sa neprihlásil(a)'}</small></span></div>`).join('')}</div>`;
}

// ------------------------------------------------------------ podnety občanov
const P_BADGE = { prijaty: 'soon', v_rieseni: '', na_zastupitelstvo: '', vybaveny: '', odlozeny: 'soon' };
async function showPodnety(openId) {
  const { podnety, statuses, canManage } = await api('/api/council/podnety');
  const fresh = podnety.filter((p) => p.status === 'prijaty').length;
  $('#podnety-count').hidden = !fresh; $('#podnety-count').textContent = fresh;
  $('#council-main').innerHTML = `<p class="muted">Podnety z webu obce, aj anonymné. Nedajú sa zmazať ani upraviť – meniť sa dá iba stav s odôvodnením. ${canManage ? 'Kontaktné údaje vidíte iba vy (starosta, úrad).' : 'Kontaktné údaje občanov vidí iba starosta a úrad.'}</p>
    <div class="chips block-sm" id="pf-filter"><button class="chip" data-f="" aria-pressed="true">Všetky (${podnety.length})</button>${Object.entries(statuses).map(([k, v]) => `<button class="chip" data-f="${k}" aria-pressed="false">${h(v)} (${podnety.filter((p) => p.status === k).length})</button>`).join('')}</div>
    <div class="stack block-sm" id="pf-list"></div><div id="pf-detail"></div>`;
  const draw = (f) => { $('#pf-list').innerHTML = podnety.filter((p) => !f || p.status === f).map((p) => `<button class="pick podnet-row" data-p="${p.id}">
      <span class="row"><b>${h(p.code)} · ${h(p.subject)}</b><span class="badge ${P_BADGE[p.status]}">${h(p.status_label)}</span></span>
      <small>${h(p.category)}${p.location ? ' · ' + h(p.location) : ''} · ${fmtDate(p.created_at)}${p.hidden ? ' · skrytý obsah' : ''}${p.file ? ' · 📎' : ''}</small></button>`).join('') || '<div class="empty">Žiadne podnety.</div>'; };
  draw('');
  $('#pf-filter').onclick = (e) => { const b = e.target.closest('[data-f]'); if (!b) return; $$('#pf-filter .chip').forEach((x) => x.setAttribute('aria-pressed', x === b)); draw(b.dataset.f); };
  $('#pf-list').onclick = (e) => { const b = e.target.closest('[data-p]'); if (b) podnetDetail(+b.dataset.p); };
  if (openId) podnetDetail(openId);
}
async function podnetDetail(id) {
  history.replaceState(null, '', '#p' + id);
  const [{ podnet: p, history: hist, statuses, canManage }, { meetings }] = await Promise.all([api('/api/council/podnety/' + id), api('/api/council/meetings')]);
  const planned = meetings.filter((m) => m.status === 'planned');
  const d = document.createElement('dialog');
  d.innerHTML = `<div class="dialog-head"><h3>${h(p.code)} · ${h(p.subject)}</h3><button class="icon-btn" data-close aria-label="Zavrieť">✕</button></div>
    <div class="dialog-body stack">
      <p><span class="badge ${P_BADGE[p.status]}">${h(p.status_label)}</span> <span class="small muted">${h(p.category)} · prijatý ${fmtDate(p.created_at)}</span></p>
      ${p.hidden ? '<div class="notice small">Obsah je v zozname skrytý (nevhodný obsah). Pôvodné znenie zostáva zachované.</div>' : ''}
      <div class="req">${h(p.body || '').replace(/\n/g, '<br>')}${p.location ? `<br><strong>Miesto:</strong> ${h(p.location)}` : ''}</div>
      ${p.file ? `<a class="file" href="/api/council/files/${h(p.file.id)}">${I.doc}<span>${h(p.file.filename)}<small>${fmtBytes(p.file.size)}</small></span></a>` : ''}
      <p class="small">${p.contact.name !== undefined ? (p.contact.name || p.contact.email || p.contact.phone ? `<strong>Kontakt:</strong> ${h([p.contact.name, p.contact.email, p.contact.phone].filter(Boolean).join(' · '))}${p.contact.registered ? ' (registrovaný občan – dostáva upozornenia)' : ''}` : 'Anonymný podnet, bez kontaktu.') : (p.contact.anonymous ? 'Anonymný podnet.' : 'Občan zanechal kontakt (vidí ho starosta a úrad).')}</p>
      <p class="small"><a href="#t${p.thread_id}" data-close>Diskusia k podnetu →</a></p>
      ${p.public_reply ? `<div class="notice small"><div><strong>Odpoveď občanovi:</strong> ${h(p.public_reply)}</div></div>` : ''}
      ${canManage ? `<form class="stack" id="pd-status"><div class="form-grid"><div class="field"><label for="pd-st">Zmeniť stav</label><select id="pd-st">${Object.entries(statuses).map(([k, v]) => `<option value="${k}" ${k === p.status ? 'selected' : ''}>${h(v)}</option>`).join('')}</select></div>
          <div class="field"><label for="pd-reason">Odôvodnenie (vidí ho aj občan)</label><input id="pd-reason" maxlength="500"></div></div><button class="btn btn-primary btn-sm">Uložiť stav</button></form>
        <form class="stack" id="pd-reply"><div class="field"><label for="pd-reply-t">Odpoveď občanovi (zobrazí sa pri sledovaní podnetu)</label><textarea id="pd-reply-t" rows="2" maxlength="3000"></textarea></div><button class="btn btn-ghost btn-sm">Odoslať odpoveď</button></form>
        <p><button class="btn btn-ghost btn-sm" id="pd-hide">${p.hidden ? 'Zobraziť obsah v zozname' : 'Skryť nevhodný obsah'}</button></p>` : ''}
      ${planned.length ? `<form class="inline" id="pd-meet"><div class="field"><label for="pd-m">${canManage ? 'Zaradiť na zasadnutie' : 'Navrhnúť na zasadnutie'}</label><select id="pd-m">${planned.map((m) => `<option value="${m.id}">${h(m.title)} – ${h(fmtDay(m.starts_at.slice(0, 10), { day: 'numeric', month: 'numeric', year: 'numeric' }))}</option>`).join('')}</select></div><button class="btn btn-ghost btn-sm">${canManage ? 'Zaradiť' : 'Navrhnúť'}</button></form>` : '<p class="small muted">Žiadne zvolané zasadnutie, na ktoré by sa dal podnet zaradiť.</p>'}
      <h4 class="kicker">História v registri</h4>
      <ol class="timeline">${hist.map((x) => `<li><small>${new Date(x.ts).toLocaleString('sk-SK')} · ${h(x.actor_name)}</small><span>${h(x.summary)}</span></li>`).join('')}</ol>
    </div>`;
  document.body.append(d); d.showModal();
  d.addEventListener('close', () => { d.remove(); if (/^#p\d+$/.test(location.hash)) history.replaceState(null, '', '#podnety'); });
  d.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) d.close(); });
  const after = async (msg) => { toast(msg); d.close(); await showPodnety(); podnetDetail(id); };
  $('#pd-status', d)?.addEventListener('submit', async (e) => { e.preventDefault(); try { await api(`/api/council/podnety/${id}/status`, { method: 'POST', body: { status: $('#pd-st', d).value, reason: $('#pd-reason', d).value } }); after('Stav uložený a zapísaný do registra.'); } catch (ex) { toast(ex.message, true); } });
  $('#pd-reply', d)?.addEventListener('submit', async (e) => { e.preventDefault(); try { await api(`/api/council/podnety/${id}/reply`, { method: 'POST', body: { text: $('#pd-reply-t', d).value } }); after('Odpoveď zverejnená občanovi.'); } catch (ex) { toast(ex.message, true); } });
  $('#pd-hide', d)?.addEventListener('click', async () => { const reason = p.hidden ? '' : prompt('Dôvod skrytia (napr. vulgárny obsah):'); if (reason === null) return; try { await api(`/api/council/podnety/${id}/hide`, { method: 'POST', body: { hidden: !p.hidden, reason } }); after('Uložené.'); } catch (ex) { toast(ex.message, true); } });
  $('#pd-meet', d)?.addEventListener('submit', async (e) => { e.preventDefault(); try { await api(`/api/council/podnety/${id}/to-meeting`, { method: 'POST', body: { meeting_id: +$('#pd-m', d).value } }); after('Podnet je v programe zasadnutia.'); } catch (ex) { toast(ex.message, true); } });
}

// ------------------------------------------------------------ register záznamov
async function showLedger() {
  const { entries, head } = await api('/api/council/ledger');
  $('#council-main').innerHTML = `<div class="panel stack"><h3>Nemenný register záznamov</h3>
      <p class="small">Každá operácia v Zastupiteľstve – nový podnet, bod programu, jeho stiahnutie, správa, zmena stavu – sa zapíše sem. Záznamy sú zreťazené odtlačkami SHA-256: zmazanie alebo prepísanie čo i len jedného rozbije všetky nasledujúce. Databáza navyše mazanie podnetov, bodov programu, správ aj registra zakazuje a posledný odtlačok sa ukladá do každej zálohy.</p>
      <p class="small muted">Posledný záznam: č. ${head.seq} · <span class="mono">${h(String(head.hash).slice(0, 24))}…</span></p>
      <p><button class="btn btn-primary" id="lg-verify">${I.shield}Overiť celistvosť registra</button></p><div id="lg-result"></div></div>
    <div class="panel block-sm" id="lg-list">${entries.map(row).join('')}</div>
    ${entries.length === 100 ? '<p><button class="btn btn-ghost" id="lg-more">Staršie záznamy</button></p>' : ''}`;
  function row(e) { return `<div class="ledger-row"><span class="mono">#${e.seq}</span><span class="who small">${h(new Date(e.ts).toLocaleString('sk-SK'))}<br><strong>${h(e.actor_name)}</strong></span><span class="what">${h(e.summary)}<br><small class="mono" title="${h(e.hash)}">${h(e.action)} · ${h(e.hash.slice(0, 12))}…</small></span></div>`; }
  $('#lg-verify').onclick = async (ev) => {
    const btn = ev.currentTarget; btn.disabled = true;
    const r = await api('/api/council/ledger/verify', { method: 'POST' });
    $('#lg-result').innerHTML = `<div class="panel ${r.ok ? 'verify-ok' : 'verify-bad'}"><strong class="${r.ok ? 'ok' : 'bad'}">${r.ok ? '✓ Register je neporušený' : '✗ Zistená nezhoda'}</strong>
      <p class="small">${r.entries} záznamov, porovnané s ${r.anchors} ${r.anchors === 1 ? 'zálohou' : 'zálohami'}.${r.anchors ? '' : ' Kotvy v zálohách pribudnú s najbližšou dennou zálohou (alebo po „Zálohovať teraz“ v administrácii).'}</p>${r.problems.length ? `<ul class="small">${r.problems.map((x) => `<li>${h(x)}</li>`).join('')}</ul>` : ''}</div>`;
    btn.disabled = false;
  };
  $('#lg-more')?.addEventListener('click', async () => {
    const last = entries.at(-1)?.seq; const more = await api('/api/council/ledger?before=' + last);
    entries.push(...more.entries); $('#lg-list').insertAdjacentHTML('beforeend', more.entries.map(row).join(''));
    if (more.entries.length < 100) $('#lg-more').remove();
  });
}
