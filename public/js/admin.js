'use strict';
const TABS = [
  ['queue', 'Dnes na prepážke', 'user', ['admin', 'employee']],
  ['filings', 'Podateľňa', 'doc', ['admin', 'employee', 'mayor', 'deputy']], // poslanec iba ako zástupca starostu
  ['calendar', 'Kalendár objednávok', 'calendar', ['admin', 'employee']],
  ['services', 'Služby na objednanie', 'list', ['admin', 'employee']],
  ['hours', 'Pracovný čas', 'clock', ['admin', 'employee']],
  ['attendance', 'Dochádzka', 'calendar', ['admin', 'employee', 'mayor', 'deputy']], // starosta a zástupca vlastnú dochádzku nemajú; prehľad a doplnené záznamy áno
  ['overview', 'Prehľad', 'grid', ['admin', 'editor']],
  ['documents', 'Dokumenty', 'doc', ['admin', 'editor']],
  ['news', 'Aktuality', 'news', ['admin', 'editor']],
  ['mail', 'Poslať mail', 'bell', ['admin', 'employee', 'editor', 'mayor']],
  ['waste', 'Odpady', 'trash', ['admin', 'employee', 'mayor', 'deputy']], // poslanec iba ako zástupca starostu
  ['reports', 'Reporty', 'grid', ['admin', 'mayor', 'deputy']], // súhrnné čísla; poslanci ich majú aj v Zastupiteľstve
  ['bins', 'Nádoby a poplatky', 'coin', ['admin', 'employee']],
  ['users', 'Používatelia a role', 'users', ['admin']],
  ['contacts', 'Kontakty a oddelenia', 'phone', ['admin']],
  ['cameras', 'Kamery a doprava', 'cam', ['admin']],
  ['backups', 'Zálohy', 'db', ['admin']],
  ['audit', 'Auditný log', 'shield', ['admin']],
  ['settings', 'Nastavenia obce', 'cog', ['admin']],
];
let CATS = [];
const main = () => $('#admin-main');

document.addEventListener('DOMContentLoaded', async () => {
  await initCommon();
  const u = session.user;
  if (!u) { location.replace('/prihlasenie'); return; }
  if (session.restricted) { location.replace('/zabezpecenie'); return; }
  if (u.role === 'citizen') { location.replace('/ucet'); return; }
  if (u.role === 'deputy' && !u.deputyMayor) { location.replace('/zastupitelstvo'); return; } // starosta a zástupca majú iba svoje záložky
  const lead = document.createElement('div'); lead.className = 'small muted'; lead.textContent = `${u.name} · ${{ admin: 'administrátor', editor: 'redaktor', employee: 'zamestnanec', mayor: 'starosta', deputy: 'zástupca starostu' }[u.role]}${u.title ? ' · ' + u.title : ''}`;
  CATS = (await api('/api/settings')).categories;
  const tabs = TABS.filter((t) => t[3].includes(u.role) && (u.role !== 'deputy' || (u.deputyMayor && ['waste', 'filings', 'reports', 'attendance'].includes(t[0]))));
  $('#admin-nav').innerHTML = tabs.map(([id, label, icon]) => `<button role="tab" data-tab="${id}" aria-selected="false">${I[icon]}${label}</button>`).join('')
    + (u.council ? `<a class="nav-link" href="/zastupitelstvo">${I.users}Zastupiteľstvo</a>` : '')
    + `<a class="nav-link" href="/zabezpecenie">${I.shield}Zabezpečenie (2FA)</a><button id="logout-btn">${I.lock}Odhlásiť sa</button>`;
  $('#admin-nav').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) show(b.dataset.tab); });
  $('#admin-nav').prepend(lead); lead.classList.add('admin-who');
  $('#logout-btn').onclick = async () => { await api('/api/auth/logout', { method: 'POST' }); location.href = '/'; };
  show(tabs.some((t) => t[0] === location.hash.slice(1)) ? location.hash.slice(1) : tabs[0][0]);
  addEventListener('hashchange', () => { const t = location.hash.slice(1); if (tabs.some((x) => x[0] === t) && !$(`[data-tab="${t}"][aria-selected="true"]`)) show(t); });
});

function show(tab) {
  history.replaceState(null, '', '#' + tab);
  $$('#admin-nav [data-tab]').forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === tab));
  $('#admin-nav [aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  const old = main(); const fresh = old.cloneNode(false); old.replaceWith(fresh); // zahodí event listenery predošlej záložky
  fresh.innerHTML = '<p class="muted">Načítavam…</p>';
  VIEWS[tab]().catch((e) => { main().innerHTML = `<div class="form-error">${h(e.message)}</div>`; });
}
const guard = (fn) => async (e) => { if (e?.type === 'submit') e.preventDefault(); try { await fn(e); } catch (ex) { toast(ex.message, true); } };

const VIEWS = {
  async reports() { await renderReports(main()); },
  async overview() {
    const o = await api('/api/admin/overview');
    const roles = Object.fromEntries(o.users.map((r) => [r.role, r.c]));
    const lb = o.lastBackup;
    main().innerHTML = `<h1>Prehľad</h1><p class="muted">Stav systému a bezpečnosti.</p>
      <div class="stats">
        <div class="stat"><span>Dokumenty</span><b>${fmtNum(o.documents.c)}</b><span>${fmtBytes(o.documents.bytes)} na disku</span></div>
        <div class="stat"><span>Občania</span><b>${fmtNum(roles.citizen || 0)}</b><span>${roles.admin || 0} admin · ${roles.editor || 0} redaktor</span></div>
        <div class="stat"><span>Posledná záloha</span><b class="${lb ? 'ok' : 'bad'}">${lb ? new Date(lb.createdAt).toLocaleDateString('sk-SK') : 'žiadna'}</b><span>${lb ? new Date(lb.createdAt).toLocaleTimeString('sk-SK') + ' · ' + o.backupCount + ' záloh' : 'Spustite zálohu!'}</span></div>
        <div class="stat"><span>Nadchádzajúce objednávky</span><b>${fmtNum(o.bookingsUpcoming)}</b><span>na všetkých oddeleniach</span></div>
        <div class="stat"><span>Neúspešné prihlásenia (24 h)</span><b class="${o.failedLogins24h > 20 ? 'bad' : ''}">${o.failedLogins24h}</b><span>Incidenty integrity: <strong class="${o.integrityIncidents ? 'bad' : 'ok'}">${o.integrityIncidents}</strong></span></div>
      </div>
      <div class="notice">${I.shield}<div><strong>Bezpečnostný kontrolný zoznam pred spustením:</strong> HTTPS (Let's Encrypt), <span class="mono">NODE_ENV=production</span>, nastaviť <span class="mono">BACKUP_MIRROR_DIR</span> na iné úložisko a <span class="mono">BACKUP_ENCRYPTION_KEY</span>, zmeniť heslo administrátora, otestovať obnovu zo zálohy.</div></div>`;
  },

  async documents() {
    const { documents } = await api('/api/documents?limit=500');
    main().innerHTML = `<h1>Dokumenty</h1>
      <form class="panel" id="up-form"><h3>Zverejniť dokument</h3>
        <div class="drop" id="drop" tabindex="0">Pretiahnite súbor sem alebo <u>vyberte zo zariadenia</u><br><small>PDF, DOCX, XLSX, ODT, ODS, PNG, JPG · max. 25 MB</small><input type="file" id="file" hidden accept=".pdf,.docx,.xlsx,.odt,.ods,.png,.jpg,.jpeg"></div>
        <p class="small" id="file-name"></p>
        <div class="form-grid">
          <div class="field"><label for="d-title">Názov</label><input id="d-title" required></div>
          <div class="field"><label for="d-cat">Kategória</label><select id="d-cat">${CATS.map((c) => `<option>${h(c)}</option>`).join('')}</select></div>
          <div class="field"><label for="d-date">Dátum zverejnenia</label><input id="d-date" type="date"></div>
          <div class="field"><label for="d-vis">Viditeľnosť</label><select id="d-vis"><option value="public">Verejný</option><option value="citizens">Len prihlásení občania</option></select></div>
          <div class="field"><label for="d-amount">Suma (€) – pri zmluvách/faktúrach</label><input id="d-amount" inputmode="decimal"></div>
          <div class="field"><label for="d-cp">Zmluvná strana</label><input id="d-cp"></div>
        </div>
        <div class="field"><label for="d-desc">Popis</label><textarea id="d-desc" rows="2"></textarea></div>
        <button class="btn btn-primary">Zverejniť</button></form>
      <h3 class="block-sm">Zverejnené (${documents.length})</h3>
      <div class="table-wrap"><table class="table"><thead><tr><th>Názov</th><th>Kategória</th><th>Zverejnené</th><th>Veľkosť</th><th>SHA-256</th><th></th></tr></thead><tbody>
      ${documents.map((d) => `<tr><td>${h(d.title)} ${d.visibility === 'citizens' ? '<span class="badge lock">občania</span>' : ''}</td><td>${h(d.category)}</td><td>${fmtDate(d.published_at)}</td><td>${fmtBytes(d.size)}</td><td class="mono" title="${h(d.sha256)}">${h(d.sha256.slice(0, 12))}…</td>
        <td><button class="btn btn-danger btn-sm" data-del="${h(d.id)}">Stiahnuť zo zverejnenia</button></td></tr>`).join('')}</tbody></table></div>`;
    let file = null;
    const drop = $('#drop'); const input = $('#file');
    const pick = (f) => { file = f; $('#file-name').textContent = f ? `Vybraný súbor: ${f.name} (${fmtBytes(f.size)})` : ''; if (f && !$('#d-title').value) $('#d-title').value = f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '); };
    drop.onclick = () => input.click(); drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') input.click(); };
    input.onchange = () => pick(input.files[0]);
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => pick(e.dataTransfer.files[0]));
    $('#up-form').addEventListener('submit', guard(async () => {
      if (!file) throw new Error('Vyberte súbor.');
      const p = new URLSearchParams({ title: $('#d-title').value, category: $('#d-cat').value, visibility: $('#d-vis').value, filename: file.name,
        description: $('#d-desc').value, amount: $('#d-amount').value, counterparty: $('#d-cp').value, published: $('#d-date').value });
      const r = await api('/api/admin/documents?' + p, { method: 'POST', raw: file, headers: { 'Content-Type': 'application/octet-stream' } });
      toast('Zverejnené. SHA-256: ' + r.sha256.slice(0, 16) + '…'); show('documents');
    }));
    main().addEventListener('click', guard(async (e) => {
      const id = e.target.closest('[data-del]')?.dataset.del; if (!id) return;
      if (!confirm('Stiahnuť dokument zo zverejnenia? Súbor ostane archivovaný v zálohách.')) return;
      await api('/api/admin/documents/' + id, { method: 'DELETE' }); toast('Dokument stiahnutý.'); show('documents');
    }));
  },

  async news() {
    const { news } = await api('/api/news');
    main().innerHTML = `<h1>Aktuality</h1>
      <form class="panel" id="news-form"><div class="form-grid"><div class="field"><label for="n-title">Nadpis</label><input id="n-title" required></div>
        <div class="field"><label for="n-tag">Štítok</label><select id="n-tag"><option>Oznam</option><option>Pozvánka</option><option>Doprava</option><option>Digitalizácia</option><option>Krízové</option></select></div></div>
        <div class="field"><label for="n-body">Text</label><textarea id="n-body" rows="4" required></textarea></div><button class="btn btn-primary">Uverejniť</button></form>
      <div class="table-wrap block-sm"><table class="table"><thead><tr><th>Dátum</th><th>Nadpis</th><th>Štítok</th><th></th></tr></thead><tbody>
      ${news.map((n) => `<tr><td>${fmtDate(n.published_at)}</td><td>${h(n.title)}</td><td>${h(n.tag)}</td><td><button class="btn btn-danger btn-sm" data-del="${n.id}">Zmazať</button></td></tr>`).join('')}</tbody></table></div>`;
    $('#news-form').addEventListener('submit', guard(async () => {
      await api('/api/admin/news', { method: 'POST', body: { title: $('#n-title').value, tag: $('#n-tag').value, body: $('#n-body').value } }); toast('Uverejnené.'); show('news');
    }));
    main().addEventListener('click', guard(async (e) => {
      const id = e.target.closest('[data-del]')?.dataset.del; if (!id || !confirm('Zmazať aktualitu?')) return;
      await api('/api/admin/news/' + id, { method: 'DELETE' }); show('news');
    }));
  },

  async users() {
    const { users, departments } = await api('/api/admin/users');
    const roleSel = (u) => `<select data-role="${u.id}" aria-label="Rola" ${u.id === session.user.id ? 'disabled' : ''}>${[['citizen', 'Občan'], ['employee', 'Zamestnanec'], ['editor', 'Redaktor'], ['deputy', 'Poslanec'], ['mayor', 'Starosta'], ['admin', 'Administrátor']].map(([v, t]) => `<option value="${v}" ${u.role === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
    // Zamestnanec a admin môžu mať viac oddelení, pozícia je pri každom oddelení. Ostatní majú iba všeobecnú pozíciu.
    const isStaffRole = (u) => ['employee', 'admin'].includes(u.role);
    const deptName = (id) => departments.find((d) => d.id === id)?.name || '?';
    const deptCell = (u) => isStaffRole(u)
      ? `${u.departments.map((d) => `<div>${h(deptName(d.department_id))}${d.title ? ` <small class="muted">· ${h(d.title)}</small>` : ''}</div>`).join('') || '<span class="muted">bez oddelenia</span>'}
         <button class="btn btn-ghost btn-sm" data-depts="${u.id}">Upraviť oddelenia</button>`
      : `<input data-title="${u.id}" value="${h(u.title || '')}" placeholder="napr. poslanec OZ" aria-label="Pozícia">${u.role === 'deputy' ? `<label class="check small"><input type="checkbox" data-deputymayor="${u.id}" ${u.deputy_mayor ? 'checked' : ''}> zástupca starostu (nahráva údaje o odpadoch)</label>` : ''}`;
    main().innerHTML = `<h1>Používatelia a role</h1>
      <form class="panel" id="inv-form"><h3>Pozvať poslanca, starostu alebo zamestnanca</h3>
        <p class="small muted">Vytvorí účet a aktivačný odkaz platný 72 hodín. Odkaz pošlite osobe e-mailom (súkromným alebo obecným) alebo SMS. Pri aktivácii si nastaví heslo a povinné dvojfaktorové overenie (odtlačok/Face ID alebo aplikácia). Pre existujúci e-mail vygeneruje nový aktivačný odkaz (obnova prístupu).</p>
        <div class="form-grid"><div class="field"><label for="iv-name">Meno a priezvisko</label><input id="iv-name"></div><div class="field"><label for="iv-email">E-mail</label><input id="iv-email" type="email" required></div>
          <div class="field"><label for="iv-role">Rola</label><select id="iv-role"><option value="deputy">Poslanec</option><option value="mayor">Starosta</option><option value="employee">Zamestnanec</option><option value="editor">Redaktor</option><option value="admin">Administrátor</option></select></div>
          <div class="field" id="iv-dept-field" hidden><label for="iv-dept">Oddelenie</label><select id="iv-dept"><option value="">— bez oddelenia —</option>${departments.map((d) => `<option value="${d.id}">${h(d.name)}</option>`).join('')}</select><p class="hint">Ďalšie oddelenia pridáte tlačidlom Upraviť oddelenia.</p></div>
          <div class="field"><label for="iv-title">Pozícia</label><input id="iv-title" placeholder="poslanec OZ"></div></div>
        <div class="field"><label class="check"><input type="checkbox" id="iv-council"> Prístup do priestoru Zastupiteľstvo (pre zamestnancov úradu)</label></div>
        <button class="btn btn-primary">Vytvoriť pozvánku</button><pre class="mono" id="iv-out" hidden></pre></form>
      <p class="muted block-sm"><strong>Poslanec</strong> a <strong>Starosta</strong> – priestor Zastupiteľstvo, povinné 2FA. <strong>Občan</strong> – objednávky, dokumenty pre občanov, vlastné konto. <strong>Zamestnanec</strong> – kalendár, služby a pracovný čas <em>iba na svojich oddeleniach</em> (môže ich mať viac). <strong>Redaktor</strong> – dokumenty a aktuality. <strong>Administrátor</strong> – všetko. Zmena roly odhlási používateľa zo všetkých zariadení.</p>
      <div class="table-wrap"><table class="table"><thead><tr><th>Meno</th><th>E-mail</th><th>Rola</th><th>Oddelenia a pozícia</th><th>Zastup.</th><th>2FA</th><th>Stav</th><th>Registrácia</th><th>Posledné prihlásenie</th></tr></thead><tbody>
      ${users.map((u) => `<tr><td>${h(u.name)}</td><td>${h(u.email)}</td><td>${roleSel(u)}</td><td>${deptCell(u)}</td>
        <td>${['admin', 'mayor', 'deputy'].includes(u.role) ? '<span class="ok">áno</span>' : `<input type="checkbox" data-council="${u.id}" ${u.council_access ? 'checked' : ''} aria-label="Prístup do Zastupiteľstva">`}</td>
        <td>${u.pending_invite ? '<span class="badge soon">čaká na aktiváciu</span>' : u.totp_enabled || u.passkeys ? `<span class="ok">${[u.passkeys ? `🔑 ${u.passkeys}` : '', u.totp_enabled ? '📱' : ''].join(' ')}</span>${u.id !== session.user.id ? ` <button class="btn btn-ghost btn-sm" data-reset="${u.id}">Reset</button>` : ''}` : (['admin', 'mayor', 'deputy'].includes(u.role) || u.council_access ? '<span class="bad">chýba!</span>' : '<span class="muted">—</span>')}</td>
        <td>${u.id === session.user.id ? '<span class="ok">vy</span>' : `<button class="btn btn-sm ${u.active ? 'btn-ghost' : 'btn-danger'}" data-active="${u.id}" data-v="${u.active ? 0 : 1}">${u.active ? 'Aktívny – zablokovať' : 'Zablokovaný – povoliť'}</button>`}</td>
        <td>${fmtDate(u.created_at)}</td><td>${u.last_login_at ? fmtDate(u.last_login_at) : '—'}</td></tr>`).join('')}</tbody></table></div>`;
    main().addEventListener('change', guard(async (e) => {
      const t = e.target;
      if (t.dataset.role) { await api('/api/admin/users/' + t.dataset.role, { method: 'PATCH', body: { role: t.value } }); toast(t.value === 'employee' ? 'Rola zmenená. Teraz priraďte oddelenia.' : 'Rola zmenená.'); show('users'); }
      if (t.dataset.title) { await api('/api/admin/users/' + t.dataset.title, { method: 'PATCH', body: { title: t.value } }); toast('Pozícia uložená.'); }
      if (t.dataset.deputymayor) { await api('/api/admin/users/' + t.dataset.deputymayor, { method: 'PATCH', body: { deputy_mayor: t.checked } }); toast(t.checked ? 'Nastavený ako zástupca starostu.' : 'Už nie je zástupca starostu.'); }
      if (t.dataset.council) { await api('/api/admin/users/' + t.dataset.council, { method: 'PATCH', body: { council_access: t.checked } }); toast(t.checked ? 'Prístup udelený – pri ďalšom prihlásení musí mať 2FA.' : 'Prístup odobratý.'); show('users'); }
    }));
    // oddelenie majú iba zamestnanci a administrátori (rovnako ako na serveri)
    const hasDept = () => ['employee', 'admin'].includes($('#iv-role').value);
    $('#iv-role').addEventListener('change', () => { $('#iv-dept-field').hidden = !hasDept(); $('#iv-title').placeholder = hasDept() ? 'matrikárka' : 'poslanec OZ'; });
    $('#inv-form').addEventListener('submit', guard(async () => {
      const r = await api('/api/admin/invites', { method: 'POST', body: { name: $('#iv-name').value, email: $('#iv-email').value, role: $('#iv-role').value, department_id: hasDept() ? Number($('#iv-dept').value) || null : null, title: $('#iv-title').value, council_access: $('#iv-council').checked } });
      const out = $('#iv-out'); out.hidden = false;
      out.textContent = `Aktivačný odkaz pre ${r.user.name} (${r.user.email}), platí ${r.expires}:\n\n${r.link}\n\nOdkaz je jednorazový. Pošlite ho iba tejto osobe.`;
      navigator.clipboard?.writeText(r.link).then(() => toast('Odkaz skopírovaný do schránky.'), () => {});
    }));
    // Okno „Oddelenia“: zaškrtnuté oddelenia a pozícia pri každom. Po uložení ukáže termíny, ktoré treba presunúť na kolegu.
    const departmentsDialog = (u) => {
      const has = new Map(u.departments.map((d) => [d.department_id, d.title || '']));
      const d = openDialog(`<div class="dialog-head"><h3>Oddelenia – ${h(u.name)}</h3><button class="icon-btn" data-close aria-label="Zavrieť">✕</button></div>
        <form class="dialog-body" id="ud-form"><p class="small muted">Zamestnanec vidí kalendár, rad a služby všetkých zaškrtnutých oddelení. Pracovný čas má jeden, takže sa termíny neprekrývajú.</p>
          ${departments.map((dp) => `<div class="field"><label class="check"><input type="checkbox" data-ud="${dp.id}" ${has.has(dp.id) ? 'checked' : ''}> ${h(dp.name)}</label>
            <input data-ud-title="${dp.id}" value="${h(has.get(dp.id) || '')}" placeholder="pozícia, napr. matrikárka" aria-label="Pozícia – ${h(dp.name)}" ${has.has(dp.id) ? '' : 'disabled'}></div>`).join('')}
          <button class="btn btn-primary">Uložiť oddelenia</button></form>`);
      d.addEventListener('change', (e) => { const id = e.target.dataset.ud; if (id) $(`[data-ud-title="${id}"]`, d).disabled = !e.target.checked; });
      $('#ud-form', d).addEventListener('submit', guard(async () => {
        const body = { departments: $$('[data-ud]', d).filter((c) => c.checked).map((c) => ({ department_id: +c.dataset.ud, title: $(`[data-ud-title="${c.dataset.ud}"]`, d).value })) };
        const r = await api(`/api/admin/users/${u.id}/departments`, { method: 'PUT', body });
        if (!r.toReassign.length) { d.close(); toast('Oddelenia uložené.'); show('users'); return; }
        $('.dialog-body', d).outerHTML = `<div class="dialog-body"><div class="notice">${I.info}<div><strong>Oddelenia uložené.</strong> ${h(u.name)} už nevybavuje služby odobratých oddelení, no tieto budúce termíny ostali zapísané na neho. Presuňte ich na kolegu (v kalendári ich zrušte a zapíšte znova) alebo ich vybaví on:</div></div>
          <ul class="block-sm">${r.toReassign.map((b) => `<li>${h(fmtDay(b.date))} ${h(b.start)} – ${h(b.service)} <small class="muted">(${h(b.department)}, ${h(b.code)})</small></li>`).join('')}</ul></div>`;
        d.addEventListener('close', () => show('users'));
      }));
    };

    main().addEventListener('click', guard(async (e) => {
      const dp = e.target.closest('[data-depts]');
      if (dp) { departmentsDialog(users.find((x) => x.id === +dp.dataset.depts)); return; }
      const rs = e.target.closest('[data-reset]');
      if (rs && confirm('Zrušiť používateľovi všetky 2FA zariadenia? Pri ďalšom prihlásení si ich musí nastaviť znova.')) { await api(`/api/admin/users/${rs.dataset.reset}/reset-mfa`, { method: 'POST' }); toast('2FA zresetované.'); show('users'); return; }
      const b = e.target.closest('[data-active]'); if (!b) return;
      await api('/api/admin/users/' + b.dataset.active, { method: 'PATCH', body: { active: b.dataset.v === '1' } }); show('users');
    }));
  },

  async cameras() {
    const [{ cameras }, s] = await Promise.all([api('/api/cameras'), api('/api/settings')]);
    main().innerHTML = `<h1>Kamery a doprava</h1>
      <div class="table-wrap"><table class="table"><thead><tr><th>Názov</th><th>Umiestnenie</th><th>Verejná</th><th>Počíta dopravu</th><th>Stream</th><th></th></tr></thead><tbody>
      ${cameras.map((c) => `<tr><td>${h(c.name)}</td><td>${h(c.location)}</td><td>${c.is_public ? 'áno' : 'nie'}</td><td>${c.counts_traffic ? h(c.entry || 'áno') : '—'}</td><td class="mono">${h(c.stream_url || '— (ukážka)')}</td><td><button class="btn btn-danger btn-sm" data-off="${c.id}">Vypnúť</button></td></tr>`).join('')}</tbody></table></div>
      <div class="split">
        <form class="panel" id="cam-form"><h3>Pridať kameru</h3>
          <div class="field"><label for="c-name">Názov</label><input id="c-name" required></div>
          <div class="field"><label for="c-loc">Umiestnenie</label><input id="c-loc" required></div>
          <div class="field"><label for="c-url">Adresa streamu (RTSP/HLS)</label><input id="c-url" placeholder="rtsp://10.0.0.21:554/stream2"><p class="hint">Neverejná adresa v internej sieti. Na web ide cez MediaMTX/NVR – nikdy priamo.</p></div>
          <div class="field"><label class="check"><input type="checkbox" id="c-pub" checked> Zobraziť verejne na webe</label></div>
          <div class="field"><label class="check"><input type="checkbox" id="c-traffic"> Počíta dopravu na vstupe</label></div>
          <div class="field"><label for="c-entry">Vstup</label><select id="c-entry"><option value="">—</option>${s.traffic_entries.map((e) => `<option>${h(e)}</option>`).join('')}</select></div>
          <button class="btn btn-primary">Pridať</button></form>
        <form class="panel" id="dev-form"><h3>Token pre počítacie zariadenie</h3>
          <p class="small muted">Zariadenie na vstupe (kamera s AI detekciou alebo mini-PC) posiela každú hodinu počty na <span class="mono">POST /api/traffic/ingest</span> s hlavičkou <span class="mono">Authorization: Bearer …</span></p>
          <div class="field"><label for="dv-entry">Vstup</label><select id="dv-entry">${s.traffic_entries.map((e) => `<option>${h(e)}</option>`).join('')}</select></div>
          <div class="field"><label for="dv-name">Názov zariadenia</label><input id="dv-name" placeholder="Kamera Západ – edge"></div>
          <button class="btn btn-primary">Vygenerovať token</button><pre class="mono" id="dv-out" hidden></pre></form>
      </div>`;
    $('#cam-form').addEventListener('submit', guard(async () => {
      await api('/api/admin/cameras', { method: 'POST', body: { name: $('#c-name').value, location: $('#c-loc').value, stream_url: $('#c-url').value, is_public: $('#c-pub').checked, counts_traffic: $('#c-traffic').checked, entry: $('#c-entry').value } });
      toast('Kamera pridaná.'); show('cameras');
    }));
    $('#dev-form').addEventListener('submit', guard(async () => {
      const r = await api('/api/admin/devices', { method: 'POST', body: { entry: $('#dv-entry').value, name: $('#dv-name').value } });
      const out = $('#dv-out'); out.hidden = false;
      out.textContent = `${r.note}\n\n${r.token}\n\ncurl -X POST http://localhost:3000/api/traffic/ingest \\\n  -H "Authorization: Bearer ${r.token}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"cars": 42, "trucks": 3}'`;
    }));
    main().addEventListener('click', guard(async (e) => {
      const id = e.target.closest('[data-off]')?.dataset.off; if (!id || !confirm('Vypnúť kameru?')) return;
      await api('/api/admin/cameras/' + id, { method: 'DELETE' }); show('cameras');
    }));
  },

  async backups() {
    const b = await api('/api/admin/backups');
    main().innerHTML = `<h1>Zálohy</h1>
      <div class="stats">
        <div class="stat"><span>Automatická záloha</span><b>${h(b.schedule)}</b><span>každý deň</span></div>
        <div class="stat"><span>Druhé úložisko (zrkadlo)</span><b class="${b.mirror ? 'ok' : 'bad'}">${b.mirror ? 'áno' : 'nie'}</b><span>${b.mirror ? (b.encrypted ? 'šifrované AES-256-GCM' : 'NEšifrované') : 'nastavte BACKUP_MIRROR_DIR'}</span></div>
        <div class="stat"><span>Rotácia</span><b>GFS</b><span>7 denných · 5 týždenných · 12 mesačných</span></div>
      </div>
      <p class="block-sm"><button class="btn btn-primary" id="bk-now">Zálohovať teraz</button></p>
      <div class="table-wrap"><table class="table"><thead><tr><th>Záloha</th><th>Dôvod</th><th>Súbory</th><th>Veľkosť</th><th>Zrkadlo</th><th>Overenie</th></tr></thead><tbody>
      ${b.backups.map((x) => x.broken ? `<tr><td class="mono">${h(x.id)}</td><td colspan="5" class="bad">Poškodený manifest</td></tr>` :
        `<tr><td>${new Date(x.createdAt).toLocaleString('sk-SK')}</td><td>${h(x.reason)}</td><td>${x.files}</td><td>${fmtBytes(x.bytes)}</td><td>${x.mirrored ? (x.encrypted ? '🔒 šifrované' : 'áno') : '—'}</td>
         <td><button class="btn btn-ghost btn-sm" data-verify="${h(x.id)}">Overiť integritu</button> <span data-res="${h(x.id)}"></span></td></tr>`).join('')}</tbody></table></div>
      <div class="notice">${I.info}<div><strong>Obnova:</strong> zastavte server a spustite <span class="mono">npm run restore -- &lt;ID zálohy&gt;</span>. Aktuálny stav sa pred obnovou automaticky odloží. Obnovu otestujte aspoň raz za štvrťrok.</div></div>`;
    $('#bk-now').onclick = guard(async (e) => { e.target.disabled = true; const r = await api('/api/admin/backups', { method: 'POST' }); toast(`Záloha hotová (${r.files} súborov).`); show('backups'); });
    main().addEventListener('click', guard(async (e) => {
      const id = e.target.closest('[data-verify]')?.dataset.verify; if (!id) return;
      const r = await api(`/api/admin/backups/${encodeURIComponent(id)}/verify`, { method: 'POST' });
      const el = $(`[data-res="${CSS.escape(id)}"]`); el.className = r.ok ? 'ok' : 'bad';
      el.textContent = r.ok ? `✓ ${r.checked} súborov v poriadku` : `✗ ${r.problems.join(', ')}`;
    }));
  },

  async audit() {
    const { audit } = await api('/api/admin/audit');
    main().innerHTML = `<h1>Auditný log</h1><p class="muted">Kto čo kedy urobil. IP adresy sú skrátené (GDPR), záznamy sa mažú automaticky po uplynutí retenčnej lehoty.</p>
      <div class="table-wrap"><table class="table"><thead><tr><th>Čas (UTC)</th><th>Používateľ</th><th>Akcia</th><th>Detail</th><th>IP</th></tr></thead><tbody>
      ${audit.map((a) => `<tr><td>${h(a.ts)}</td><td>${h(a.email || '—')}</td><td><span class="badge ${/fail|violation/.test(a.action) ? 'soon' : ''}">${h(a.action)}</span></td><td>${h(a.detail)}</td><td class="mono">${h(a.ip)}</td></tr>`).join('')}</tbody></table></div>`;
  },

  async settings() {
    const s = await api('/api/settings');
    const days = { 1: 'Pondelok', 2: 'Utorok', 3: 'Streda', 4: 'Štvrtok', 5: 'Piatok' };
    main().innerHTML = `<h1>Nastavenia obce</h1><form class="panel" id="set-form">
      <div class="form-grid">${[['municipality', 'Názov'], ['address', 'Adresa úradu'], ['phone', 'Telefón'], ['email', 'E-mail'], ['ico', 'IČO']].map(([k, l]) => `<div class="field"><label for="s-${k}">${l}</label><input id="s-${k}" value="${h(s[k])}"></div>`).join('')}</div>
      <h3>Úradné hodiny</h3><div class="form-grid">${Object.entries(days).map(([d, n]) => `<div class="field"><label for="oh-${d}">${n}</label><input id="oh-${d}" value="${h(s.office_hours[d])}"></div>`).join('')}</div>
      <button class="btn btn-primary">Uložiť</button></form>`;
    $('#set-form').addEventListener('submit', guard(async () => {
      const body = { office_hours: {} };
      for (const k of ['municipality', 'address', 'phone', 'email', 'ico']) body[k] = $('#s-' + k).value;
      for (const d of Object.keys(days)) body.office_hours[d] = $('#oh-' + d).value;
      await api('/api/admin/settings', { method: 'PUT', body }); toast('Uložené.');
    }));
  },
};
