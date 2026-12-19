'use strict';
// Záložka „Nádoby a poplatky“ (admin, zamestnanec): platitelia – občan (meno, priezvisko, st./ml., číslo domu, ulica),
// podnikateľ – FO a firma – PO (obchodné meno, IČO, DIČ, IČ DPH, sídlo, prevádzka; každá prevádzka samostatne),
// karta majiteľa – spárované kontá, nádoby, výpočet za rok, zaplatená suma, preplatok alebo nedoplatok; ceny na rok;
// všetky nádoby. Majiteľov, nádoby a spárovanie spravuje admin aj zamestnanec; čip vymieňa iba admin.
// Ceny majú kategórie podľa typu platiteľa; podnikatelia predvolene platia ako občania.
const eur = (cents) => (cents / 100).toLocaleString('sk-SK', { style: 'currency', currency: 'EUR' });
const e4ToInput = (e4) => (e4 === null || e4 === undefined ? '' : String(e4 / 10000).replace('.', ','));
const centsToInput = (c) => (c === null || c === undefined ? '' : (c / 100).toFixed(2).replace('.', ','));
const BIN_SIZES = [110, 120, 240, 1100];

// Riadok s výsledkom: vypočítané – zaplatené = nedoplatok / preplatok
function balanceHtml(fee) {
  if (fee.balance_cents === null) return '<span class="muted">zaplatená suma nie je zadaná</span>';
  if (fee.balance_cents > 0) return `<strong class="bad">Nedoplatok ${eur(fee.balance_cents)}</strong>`;
  if (fee.balance_cents < 0) return `<strong class="ok">Preplatok ${eur(-fee.balance_cents)}</strong>`;
  return '<strong class="ok">Vyrovnané</strong>';
}
function feeTableHtml(fee, { canReplace }) {
  if (!fee.lines.length) return '<div class="empty">Majiteľ nemá priradenú žiadnu nádobu.</div>';
  const sizeCell = (l) => `<select data-size="${h(l.code)}" aria-label="Veľkosť nádoby ${h(l.code)}"><option value="">— nezadaná —</option>${BIN_SIZES.map((s) => `<option value="${s}" ${l.size_l === s ? 'selected' : ''}>${s} l</option>`).join('')}</select>`;
  // číslo čipu: prvé zadanie priamo v políčku (uloží sa pri zmene), existujúci čip iba cez výmenu (admin)
  const chipCell = (l) => {
    if (!l.chip_no) return `<input data-chip="${h(l.code)}" value="" maxlength="40" placeholder="nezadané" aria-label="Číslo čipu nádoby ${h(l.code)}">`;
    return `<span class="mono">${h(l.chip_no)}</span>${canReplace ? ` <button class="btn btn-ghost btn-sm" type="button" data-replace="${h(l.code)}" data-old="${h(l.chip_no)}">Vymeniť čip</button>` : ''}`;
  };
  return `<div class="table-wrap"><table class="table"><thead><tr><th>Nádoba</th><th>Veľkosť</th><th>Číslo čipu</th><th>Vývozy</th><th>Manipulácia</th><th>Správa čipu</th><th>Hmotnosť</th><th>Spolu</th><th></th></tr></thead><tbody>
    ${fee.lines.map((l) => `<tr><td class="mono">${h(l.code)}</td><td>${sizeCell(l)}</td><td>${chipCell(l)}</td><td>${l.collections}</td><td>${eur(l.handling_cents)}${l.missingSize ? ' <small class="bad">bez veľkosti</small>' : ''}</td><td>${eur(l.chip_cents)}</td><td>${fmtNum(l.kg)} kg · ${eur(l.kg_cents)}</td><td><strong>${eur(l.total_cents)}</strong></td>
      <td><button class="btn btn-ghost btn-sm" type="button" data-remove="${h(l.code)}">Odobrať</button></td></tr>`).join('')}
    </tbody></table></div>`;
}

// Párovací list: vytlačí sa iba list (štýl .print-letter), kód sa zobrazí iba pri vytvorení.
function printPairLetter(r) {
  const fmt = (sqlUtc) => new Date(sqlUtc.replace(' ', 'T') + 'Z').toLocaleDateString('sk-SK');
  let el = document.querySelector('body > .print-letter');
  if (!el) { el = document.createElement('div'); el.className = 'print-letter'; document.body.append(el); }
  el.innerHTML = `<h2>Obec Ruskov – párovací list</h2>
    <p>Platiteľ za odpad:</p><ul>${r.owners.map((o) => `<li><strong>${h(o.name)}</strong>${o.address ? `, ${h(o.address)}` : ''}</li>`).join('')}</ul>
    ${r.ico ? `<p>Kód platí pre všetky prevádzky s IČO ${h(r.ico)}.</p>` : ''}
    <p>Váš párovací kód:</p><div class="pair-code">${h(r.code)}</div>
    <p>Kód platí do ${fmt(r.expires_at)} a môže ho použiť každý člen domácnosti alebo firmy (najviac 5 kont).</p>
    <h3>Ako na to</h3><ol><li>Na webe obce si vytvorte konto alebo sa prihláste.</li><li>Otvorte stránku <strong>Odpady</strong> a kliknite na <em>Mám kód z obecného úradu</em>.</li>
    <li>Zadajte kód a potvrďte spárovanie. Potom uvidíte nádoby, váženia a poplatok.</li></ol>
    <p>List si odložte a nikomu cudziemu ho nedávajte. Pri strate vám obecný úrad vydá nový kód a tento prestane platiť.</p>`;
  document.body.classList.add('printing-letter');
  window.addEventListener('afterprint', () => document.body.classList.remove('printing-letter'), { once: true });
  window.print();
}

const CHIP_REASONS = { lost: 'stratený', damaged: 'poškodený', other: 'iný' };
const fmtDateTime = (sqlUtc) => new Date(sqlUtc.replace(' ', 'T') + 'Z').toLocaleDateString('sk-SK');

// Formulár výmeny čipu (iba admin): starý čip sa natrvalo zablokuje, údaje ostanú pri nádobe.
function chipReplaceFormHtml(code, oldChip) {
  return `<form class="panel stack block-sm" id="cr-form">
    <h4>Výmena čipu · nádoba <span class="mono">${h(code)}</span></h4>
    <p class="small">Starý čip <span class="mono">${h(oldChip)}</span> sa natrvalo zablokuje. Váženia, poplatky a priradenie ostanú pri nádobe.</p>
    <div class="form-grid">
      <div class="field"><label for="cr-chip">Nové číslo čipu</label><input id="cr-chip" required maxlength="40"></div>
      <div class="field"><label for="cr-reason">Dôvod</label><select id="cr-reason" required><option value="">— vyberte —</option>${Object.entries(CHIP_REASONS).map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></div>
      <div class="field"><label for="cr-note">Poznámka (nepovinné)</label><input id="cr-note" maxlength="200"></div>
    </div>
    <div class="chips"><button class="btn btn-primary">Vymeniť čip</button><button class="btn btn-ghost" type="button" id="cr-cancel">Zrušiť</button></div>
  </form>`;
}

function chipHistoryHtml(rows) {
  if (!rows || !rows.length) return '';
  return `<div class="stack block-sm"><h4>História čipov</h4><div class="table-wrap"><table class="table"><thead><tr><th>Dátum</th><th>Nádoba</th><th>Starý čip (zablokovaný)</th><th>Dôvod</th><th>Poznámka</th><th>Nový čip</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${fmtDateTime(r.created_at)}</td><td class="mono">${h(r.bin_code)}</td><td class="mono">${h(r.chip_no)}</td><td>${CHIP_REASONS[r.reason] || h(r.reason)}</td><td>${r.note ? h(r.note) : '<span class="muted">—</span>'}</td><td class="mono">${h(r.replaced_by)}</td></tr>`).join('')}
    </tbody></table></div></div>`;
}

// Formulár platiteľa (nový aj úprava). Polia sa zobrazia podľa typu; oficiálna adresa je iba číslo domu (Ruskov 123),
// ulica je neoficiálny názov. Pri podnikateľovi a firme je číslo domu miesto nádob (prevádzka) v Ruskove.
const OWNER_TYPES = { person: 'Občan', business_fo: 'Podnikateľ – fyzická osoba', business_po: 'Firma – právnická osoba' };
function ownerFormHtml(o = {}) {
  const type = o.owner_type || 'person';
  const suffix = (v) => `<option value="${v}" ${(o.name_suffix || '') === v ? 'selected' : ''}>${v || '—'}</option>`;
  const field = (id, label, value, attrs = '', forTypes = '') => `<div class="field" ${forTypes ? `data-for="${forTypes}"` : ''}><label for="${id}">${label}</label><input id="${id}" value="${h(value || '')}" ${attrs}></div>`;
  return `<form class="panel stack block-sm" id="ow-form">
    <h4>${o.id ? 'Upraviť údaje platiteľa' : 'Nový platiteľ (majiteľ nádoby)'}</h4>
    <div class="field"><label for="ow-type">Typ platiteľa</label><select id="ow-type">${Object.entries(OWNER_TYPES).map(([v, t]) => `<option value="${v}" ${type === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
    <div class="form-grid">
      ${field('ow-company', 'Obchodné meno', o.company_name, 'maxlength="120"', 'business_fo business_po')}
      ${field('ow-ico', 'IČO', o.ico, 'maxlength="10" inputmode="numeric" placeholder="8 číslic"', 'business_fo business_po')}
      ${field('ow-dic', 'DIČ (nepovinné)', o.dic, 'maxlength="12" inputmode="numeric"', 'business_fo business_po')}
      ${field('ow-icdph', 'IČ DPH (nepovinné)', o.ic_dph, 'maxlength="14" placeholder="SK…"', 'business_fo business_po')}
      ${field('ow-seat', 'Sídlo (celá adresa)', o.seat, 'maxlength="200"', 'business_fo business_po')}
      ${field('ow-premises', 'Názov prevádzky (nepovinné)', o.premises, 'maxlength="120" placeholder="napr. Potraviny"', 'business_fo business_po')}
      ${field('ow-contact', 'Kontaktná osoba (nepovinné)', o.contact_person, 'maxlength="120"', 'business_po')}
      ${field('ow-first', 'Meno', o.first_name, 'maxlength="60"', 'person business_fo')}
      ${field('ow-last', 'Priezvisko', o.last_name, 'maxlength="60"', 'person business_fo')}
      <div class="field" data-for="person"><label for="ow-suffix">Rozlíšenie (st./ml.)</label><select id="ow-suffix">${['', 'st.', 'ml.'].map(suffix).join('')}</select></div>
      ${field('ow-house', '<span data-for="person">Číslo domu (Ruskov …)</span><span data-for="business_fo business_po">Miesto nádob – číslo domu v Ruskove</span>', o.house_no, 'required maxlength="12" placeholder="123"')}
      ${field('ow-street', 'Ulica (nepovinné, neoficiálny názov)', o.street, 'maxlength="80"')}
    </div>
    <p class="hint" data-for="person">Ak na rovnakom čísle domu býva osoba s rovnakým menom, vyberte rozlíšenie st. (starší) alebo ml. (mladší).</p>
    <p class="hint" data-for="business_fo business_po">Každá prevádzka v Ruskove sa zakladá samostatne (iné číslo domu alebo iný názov prevádzky). Konto podnikateľa sa dá spárovať so všetkými jeho prevádzkami.</p>
    <div class="chips"><button class="btn btn-primary">Uložiť</button><button class="btn btn-ghost" type="button" id="ow-cancel">Zrušiť</button></div>
  </form>`;
}
// Zobrazí iba polia pre zvolený typ platiteľa; povinné polia sa nastavia podľa typu.
function applyOwnerType(form) {
  const type = form.querySelector('#ow-type').value;
  form.querySelectorAll('[data-for]').forEach((el) => { el.hidden = !el.dataset.for.split(' ').includes(type); });
  const required = { person: ['ow-first', 'ow-last'], business_fo: ['ow-first', 'ow-last', 'ow-company', 'ow-ico', 'ow-seat'], business_po: ['ow-company', 'ow-ico', 'ow-seat'] }[type];
  ['ow-first', 'ow-last', 'ow-company', 'ow-ico', 'ow-seat'].forEach((id) => { form.querySelector('#' + id).required = required.includes(id); });
}
function bindOwnerForm(form) {
  applyOwnerType(form);
  form.querySelector('#ow-type').addEventListener('change', () => applyOwnerType(form));
}
const readOwnerForm = () => {
  const v = (id) => $('#' + id).value.trim();
  return { owner_type: v('ow-type'), first_name: v('ow-first'), last_name: v('ow-last'), name_suffix: v('ow-suffix') || null,
    company_name: v('ow-company'), ico: v('ow-ico'), dic: v('ow-dic'), ic_dph: v('ow-icdph'), seat: v('ow-seat'),
    premises: v('ow-premises'), contact_person: v('ow-contact'), house_no: v('ow-house'), street: v('ow-street') };
};

VIEWS.bins = async function () {
  const isAdmin = session.user.role === 'admin';
  const thisYear = new Date().getFullYear();
  const years = [thisYear + 1, thisYear, thisYear - 1, thisYear - 2];
  const yearOpts = (sel) => years.map((y) => `<option ${y === sel ? 'selected' : ''}>${y}</option>`).join('');
  main().innerHTML = `<h1>Nádoby a poplatky</h1>
    <p class="muted">Výpočet je dočasný, kým obec nedodá vzorec: za každú nádobu počet vývozov × cena za manipuláciu podľa veľkosti + ročný poplatok za čip, k tomu odvážené kg × cena za kg a prípadný ročný paušál. Ceny sa berú podľa typu platiteľa. Spárované konto vidí ten istý výpočet na stránke Odpady.</p>
    <section class="panel stack block-sm">
      <div class="section-head"><h3>Platitelia (majitelia nádob)</h3><button class="btn btn-primary btn-sm" type="button" id="ow-new-btn">Nový platiteľ</button></div>
      <div id="ow-new"></div>
      <div class="field"><label for="ow-q">Hľadať platiteľa</label><input id="ow-q" type="search" placeholder="meno, obchodné meno, IČO, číslo domu, ulica, nádoba alebo čip"></div>
      <div id="ow-list"></div>
      <details class="block-sm"><summary>Import platiteľov z CSV (Excel)</summary>
        <form class="stack block-sm" id="oi-form">
          <p class="small">Excel: <em>Uložiť ako → CSV (oddelené bodkočiarkou)</em>. Stĺpce: <code>typ;meno;priezvisko;st_ml;cislo_domu;ulica;obchodne_meno;ico;dic;ic_dph;sidlo;prevadzka;kontaktna_osoba</code>. Typ je občan, podnikateľ alebo firma (prázdny = občan). <a href="/files/platitelia-vzor.csv" download>Stiahnuť vzor</a></p>
          <div class="inline"><div class="field"><label for="oi-file">Súbor CSV</label><input id="oi-file" type="file" accept=".csv,text/csv" required></div>
            <label class="check"><input type="checkbox" id="oi-dry" checked> Iba skontrolovať (nič neuložiť)</label>
            <button class="btn btn-primary" id="oi-btn">Nahrať</button></div>
          <div id="oi-result"></div>
        </form>
      </details>
    </section>
    <section class="panel stack block-sm" id="bc-section" hidden>
      <div class="section-head"><h3>Karta platiteľa</h3><div class="field"><label for="bc-year">Rok</label><select id="bc-year">${yearOpts(thisYear)}</select></div></div>
      <div id="bc-card"></div>
    </section>
    <form class="panel stack block-sm" id="pr-form">
      <div class="section-head"><h3>Ceny</h3><div class="chips"><div class="field"><label for="pr-cat">Kategória</label><select id="pr-cat"><option value="person">Občan</option><option value="business_fo">Podnikateľ – fyzická osoba</option><option value="business_po">Firma – právnická osoba</option></select></div>
        <div class="field"><label for="pr-year">Rok</label><select id="pr-year">${yearOpts(thisYear)}</select></div></div></div>
      <label class="check" id="pr-same-wrap" hidden><input type="checkbox" id="pr-same"> Rovnaké ako pre občanov</label>
      <div class="form-grid" id="pr-fields"></div>
      <p class="hint">Sumy v eurách, napr. 1,20. Prázdne pole = cena nie je zadaná (počíta sa 0 €). Každá zmena sa zapíše do auditu.</p>
      <div><button class="btn btn-primary">Uložiť ceny</button></div>
    </form>
    <section class="panel stack">
      <h3>Všetky nádoby</h3>
      <div class="field"><label for="wb-q">Hľadať nádobu, čip alebo platiteľa</label><input id="wb-q" type="search" placeholder="číslo nádoby, číslo čipu, meno, obchodné meno, IČO alebo číslo domu"></div>
      <div id="wb-list"></div>
    </section>`;

  const CARD = { id: null };
  const refresh = () => { if (CARD.id) showOwner(CARD.id); loadOwners(); loadBins(); };

  // ---------- ceny
  // pri kategórii podnikateľov a zaškrtnutom „Rovnaké ako pre občanov“ sú polia vypnuté (platia ceny občanov)
  const applySame = () => { const same = !$('#pr-same-wrap').hidden && $('#pr-same').checked; $$('#pr-fields [data-item]').forEach((i) => { i.disabled = same; }); };
  const loadPrices = async () => {
    const category = $('#pr-cat').value;
    const p = await api('/api/waste/prices?' + new URLSearchParams({ year: $('#pr-year').value, category }));
    $('#pr-same-wrap').hidden = category === 'person';
    $('#pr-same').checked = !p.own;
    $('#pr-fields').innerHTML = p.items.map((i) => `<div class="field"><label for="pr-${i.item}">${h(i.label)}</label><input id="pr-${i.item}" data-item="${i.item}" inputmode="decimal" value="${e4ToInput(i.price_e4)}" placeholder="nezadaná"></div>`).join('');
    applySame();
  };
  $('#pr-year').addEventListener('change', guard(loadPrices));
  $('#pr-cat').addEventListener('change', guard(loadPrices));
  $('#pr-same').addEventListener('change', applySame);
  $('#pr-form').addEventListener('submit', guard(async () => {
    const category = $('#pr-cat').value; const own = category === 'person' || !$('#pr-same').checked;
    const prices = own ? Object.fromEntries($$('#pr-fields [data-item]').map((i) => [i.dataset.item, i.value.trim()])) : {};
    await api('/api/waste/prices', { method: 'PUT', body: { year: Number($('#pr-year').value), category, own, prices } });
    toast(`Ceny na rok ${$('#pr-year').value} (${$('#pr-cat').selectedOptions[0].textContent}) sú uložené.`);
    if (CARD.id) showOwner(CARD.id);
  }));

  // ---------- majitelia: zoznam a nový majiteľ
  async function loadOwners() {
    const { owners } = await api('/api/waste/owners?' + new URLSearchParams({ q: $('#ow-q').value }));
    $('#ow-list').innerHTML = owners.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Platiteľ</th><th>Typ</th><th>Adresa</th><th>Nádoby</th><th>Spárované kontá</th></tr></thead><tbody>
      ${owners.map((o) => `<tr><td><button class="link-btn" type="button" data-owner="${o.id}">${h(o.name)}</button>${o.ico ? `<br><small class="muted">IČO ${h(o.ico)}</small>` : ''}</td><td>${h(o.type_label)}</td><td>${o.address ? h(o.address) : '<span class="bad">doplniť adresu</span>'}</td><td>${o.bins}</td><td>${o.accounts}</td></tr>`).join('')}</tbody></table></div>
      ${owners.length === 200 ? '<p class="hint">Zobrazených prvých 200. Spresnite hľadanie.</p>' : ''}` : '<div class="empty">Žiadny platiteľ sa nenašiel.</div>';
  }
  let tOwners; $('#ow-q').addEventListener('input', () => { clearTimeout(tOwners); tOwners = setTimeout(guard(loadOwners), 250); });
  $('#ow-new-btn').addEventListener('click', () => {
    $('#ow-new').innerHTML = ownerFormHtml();
    bindOwnerForm($('#ow-form'));
    $('#ow-form').addEventListener('submit', guard(async () => {
      const r = await api('/api/waste/owners', { method: 'POST', body: readOwnerForm() });
      toast(r.warning || 'Platiteľ je založený.', !!r.warning);
      $('#ow-new').innerHTML = ''; await loadOwners(); await showOwner(r.id);
    }));
    $('#ow-type').focus();
  });
  $('#ow-new').addEventListener('click', (e) => { if (e.target.closest('#ow-cancel')) $('#ow-new').innerHTML = ''; });

  // ---------- import platiteľov z CSV (najprv kontrola, potom uloženie)
  $('#oi-form').addEventListener('submit', guard(async () => {
    const file = $('#oi-file').files[0]; if (!file) throw new Error('Vyberte súbor.');
    if (file.size > 2 * 1024 * 1024) throw new Error('Súbor je väčší ako 2 MB.');
    const dry = $('#oi-dry').checked; $('#oi-btn').disabled = true;
    try {
      const r = await api('/api/waste/owners/import' + (dry ? '?dry=1' : ''), { method: 'POST', raw: await file.arrayBuffer(), headers: { 'Content-Type': 'text/csv' } });
      const list = (items, key) => items.map((e) => `<li>riadok ${e.line}: ${h(e[key])}</li>`).join('');
      $('#oi-result').innerHTML = `<div class="result-box ${r.rowsRejected ? 'warn' : ''}"><strong>${dry ? 'Kontrola (nič sa neuložilo)' : 'Nahraté'}:</strong> nových platiteľov ${fmtNum(r.rowsNew)}, odmietnutých riadkov ${fmtNum(r.rowsRejected)}.
        ${r.errors.length ? `<ul class="small">${list(r.errors, 'error')}</ul>` : ''}${r.warnings.length ? `<p class="small">Upozornenia:</p><ul class="small">${list(r.warnings, 'warning')}</ul>` : ''}
        ${dry && r.rowsNew ? '<p class="small">Ak je všetko v poriadku, zrušte „Iba skontrolovať“ a nahrajte súbor znova.</p>' : ''}</div>`;
      if (!dry) { toast('Platitelia sú nahratí.'); loadOwners(); }
    } finally { $('#oi-btn').disabled = false; }
  }));

  // ---------- karta majiteľa
  async function showOwner(id) {
    CARD.id = id;
    const year = Number($('#bc-year').value);
    const r = await api(`/api/waste/owners/${id}?year=${year}`);
    const { owner, accounts, fee } = r;
    $('#bc-section').hidden = false;
    $('#bc-card').innerHTML = `<div class="stack block-sm">
      <div class="section-head"><div><strong>${h(owner.name)}</strong> <span class="muted small">· ${h(owner.type_label)}</span><br>${owner.address ? `<span class="muted small">${owner.owner_type === 'person' ? '' : 'Miesto nádob: '}${h(owner.address)}</span>` : '<span class="bad small">Adresa nie je zadaná – doplňte číslo domu.</span>'}
        ${owner.owner_type === 'person' ? '' : `<br><span class="small">${owner.owner_type === 'business_fo' ? `${h(owner.first_name)} ${h(owner.last_name)} · ` : ''}IČO ${h(owner.ico)}${owner.dic ? ` · DIČ ${h(owner.dic)}` : ''}${owner.ic_dph ? ` · IČ DPH ${h(owner.ic_dph)}` : ''}<br>Sídlo: ${h(owner.seat)}${owner.contact_person ? ` · kontakt: ${h(owner.contact_person)}` : ''}</span>`}</div>
        <button class="btn btn-ghost btn-sm" type="button" id="bc-edit-btn">Upraviť údaje</button></div>
      <div id="bc-edit"></div>
      <div class="stack block-sm"><h4>Spárované kontá</h4>
        ${accounts.length ? `<ul class="block-sm">${accounts.map((a) => `<li>${h(a.name)} <span class="muted small">${h(a.email)}</span> <button class="btn btn-ghost btn-sm" type="button" data-unlink="${a.id}" data-name="${h(a.name)}">Odpojiť</button></li>`).join('')}</ul>`
          : '<p class="small muted">Žiadne konto nie je spárované. Platiteľ zatiaľ nevidí váženia ani poplatok na webe.</p>'}
        <div class="chips">${r.pairCode ? `<span class="small">Párovací kód vytvorený ${fmtDateTime(r.pairCode.created_at)}, platí do ${fmtDateTime(r.pairCode.expires_at)}${r.pairCode.allPremises ? ' (všetky prevádzky s rovnakým IČO)' : ''}.</span>` : '<span class="small muted">Párovací kód zatiaľ nebol vytvorený.</span>'}
          <button class="btn btn-ghost btn-sm" type="button" id="bc-code-btn">${r.pairCode ? 'Vytvoriť nový párovací list' : 'Vytvoriť párovací list'}</button></div>
        <div id="bc-code"></div>
        ${r.suggestions.length ? `<div class="result-box"><p class="small"><strong>Možné kontá</strong> (zhoda údajov z registrácie – spárujte, iba ak ide o tú istú osobu alebo firmu):</p><ul class="block-sm">${r.suggestions.map((s) => `<li>${h(s.name)} <span class="muted small">${h(s.email)} · ${h(s.reason)}</span> <button class="btn btn-ghost btn-sm" type="button" data-suggest="${h(s.email)}" data-name="${h(s.name)}">Spárovať</button></li>`).join('')}</ul></div>` : ''}
        <form class="inline" id="bc-link"><div class="field"><label for="bc-link-email">Spárovať konto – e-mail overeného konta</label><input id="bc-link-email" type="email" required></div><button class="btn btn-primary">Spárovať</button></form>
      </div>
      ${fee.pricesSet ? '' : `<div class="result-box warn">Ceny na rok ${year} nie sú zadané, výpočet je 0 €. Zadajte ich nižšie v časti Ceny.</div>`}
      ${owner.owner_type !== 'person' && !fee.ownPrices ? `<p class="small muted">Pre túto kategóriu platia na rok ${year} ceny ako pre občanov.</p>` : ''}
      ${feeTableHtml(fee, { canReplace: isAdmin })}
      <div id="bc-replace"></div>
      ${chipHistoryHtml(r.chipHistory)}
      <form class="inline" id="bc-add"><div class="field"><label for="bc-code">Pridať nádobu – číslo</label><input id="bc-code" required maxlength="40" placeholder="RU-0042"></div>
        <div class="field"><label for="bc-chip">Číslo čipu</label><input id="bc-chip" required maxlength="40"></div>
        <div class="field"><label for="bc-size">Veľkosť</label><select id="bc-size" required><option value="">— vyberte —</option>${BIN_SIZES.map((s) => `<option value="${s}">${s} l</option>`).join('')}</select></div><button class="btn btn-primary">Pridať nádobu</button></form>
      <div class="stats">
        <div class="stat"><span>Vypočítaná suma ${year}</span><b>${eur(fee.total_cents)}</b><span>${fee.lines.length} ${fee.lines.length === 1 ? 'nádoba' : 'nádoby'}${fee.flat_cents ? ` + paušál ${eur(fee.flat_cents)}` : ''}</span></div>
        <div class="stat"><span>Zaplatené za ${year}</span><b>${fee.paid_cents === null ? '—' : eur(fee.paid_cents)}</b><span>${balanceHtml(fee)}</span></div>
      </div>
      <form class="inline" id="bc-pay"><div class="field"><label for="bc-paid">Zaplatená suma za ${year} (€)</label><input id="bc-paid" inputmode="decimal" value="${centsToInput(fee.paid_cents)}" placeholder="napr. 120,00"></div><button class="btn btn-primary">Uložiť platbu</button></form>
    </div>`;
    $('#bc-pay').addEventListener('submit', guard(async () => {
      await api('/api/waste/payments', { method: 'PUT', body: { owner_id: owner.id, year, paid: $('#bc-paid').value.trim() } });
      toast('Zaplatená suma je uložená.'); showOwner(owner.id);
    }));
    $('#bc-link').addEventListener('submit', guard(async () => {
      await api(`/api/waste/owners/${owner.id}/accounts`, { method: 'POST', body: { email: $('#bc-link-email').value.trim() } });
      toast('Konto je spárované. Občan teraz vidí nádoby a poplatok na stránke Odpady.'); refresh();
    }));
    $('#bc-add').addEventListener('submit', guard(async () => {
      const code = $('#bc-code').value.trim().toUpperCase();
      await api('/api/waste/bins/' + encodeURIComponent(code), { method: 'PUT', body: { owner_id: owner.id, chip_no: $('#bc-chip').value.trim(), size_l: Number($('#bc-size').value) } });
      toast(`Nádoba ${code} je priradená.`); refresh();
    }));
    $('#bc-card').onchange = guard(async (e) => {
      const c = e.target.closest('[data-chip]');
      if (c) {
        await api('/api/waste/bins/' + encodeURIComponent(c.dataset.chip), { method: 'PUT', body: { chip_no: c.value.trim() || null } });
        toast('Číslo čipu je uložené.'); refresh();
        return;
      }
      const s = e.target.closest('[data-size]'); if (!s) return;
      await api('/api/waste/bins/' + encodeURIComponent(s.dataset.size), { method: 'PUT', body: { size_l: s.value ? Number(s.value) : null } });
      toast('Veľkosť nádoby je uložená.'); showOwner(owner.id);
    });
    $('#bc-card').onclick = guard(async (e) => {
      if (e.target.closest('#cr-cancel')) { $('#bc-replace').innerHTML = ''; return; }
      if (e.target.closest('#bc-print')) { printPairLetter(CARD.code); return; }
      if (e.target.closest('#bc-code-btn')) {
        if (r.pairCode && !confirm('Vytvoriť nový kód? Doterajší kód prestane platiť (už spárované kontá ostanú spárované).')) return;
        CARD.code = await api(`/api/waste/owners/${owner.id}/pair-code`, { method: 'POST' });
        r.pairCode = { expires_at: CARD.code.expires_at }; // ďalšie vytvorenie už vyžiada potvrdenie
        $('#bc-code').innerHTML = `<div class="result-box"><p>Nový párovací kód: <strong class="mono">${h(CARD.code.code)}</strong>. Kód sa zobrazuje iba teraz – vytlačte list a odovzdajte ho platiteľovi.</p>
          <button class="btn btn-primary btn-sm" type="button" id="bc-print">Vytlačiť párovací list</button></div>`;
        return;
      }
      if (e.target.closest('#ow-cancel')) { $('#bc-edit').innerHTML = ''; return; }
      if (e.target.closest('#bc-edit-btn')) {
        $('#bc-edit').innerHTML = ownerFormHtml(owner);
        bindOwnerForm($('#bc-edit #ow-form'));
        $('#bc-edit #ow-form').addEventListener('submit', guard(async () => {
          const res = await api(`/api/waste/owners/${owner.id}`, { method: 'PUT', body: readOwnerForm() });
          toast(res.warning || 'Údaje platiteľa sú uložené.', !!res.warning); refresh();
        }));
        return;
      }
      const rep = e.target.closest('[data-replace]');
      if (rep) {
        const code = rep.dataset.replace;
        $('#bc-replace').innerHTML = chipReplaceFormHtml(code, rep.dataset.old);
        $('#cr-form').addEventListener('submit', guard(async () => {
          await api('/api/waste/bins/' + encodeURIComponent(code) + '/chip-replace', { method: 'POST', body: { chip_no: $('#cr-chip').value.trim(), reason: $('#cr-reason').value, note: $('#cr-note').value.trim() } });
          toast(`Čip nádoby ${code} je vymenený.`); refresh();
        }));
        $('#cr-chip').focus();
        return;
      }
      const sg = e.target.closest('[data-suggest]');
      if (sg) {
        if (!confirm(`Spárovať konto ${sg.dataset.name} (${sg.dataset.suggest}) s platiteľom ${owner.name}?`)) return;
        await api(`/api/waste/owners/${owner.id}/accounts`, { method: 'POST', body: { email: sg.dataset.suggest } });
        toast('Konto je spárované.'); refresh();
        return;
      }
      const un = e.target.closest('[data-unlink]');
      if (un) {
        if (!confirm(`Odpojiť konto ${un.dataset.name} od majiteľa? Občan prestane vidieť nádoby a poplatok.`)) return;
        await api(`/api/waste/owners/${owner.id}/accounts/${un.dataset.unlink}`, { method: 'DELETE' });
        toast('Konto je odpojené.'); refresh();
        return;
      }
      const b = e.target.closest('[data-remove]'); if (!b || !confirm(`Odobrať nádobu ${b.dataset.remove} majiteľovi? Spárované kontá prestanú vidieť jej váženia.`)) return;
      await api('/api/waste/bins/' + encodeURIComponent(b.dataset.remove), { method: 'PUT', body: { owner_id: null } });
      toast('Nádoba je odobratá.'); refresh();
    });
  }
  $('#bc-year').addEventListener('change', () => { if (CARD.id) guard(() => showOwner(CARD.id))(); });
  const openOwner = guard(async (e) => {
    const b = e.target.closest('[data-owner]'); if (!b) return;
    await showOwner(Number(b.dataset.owner)); $('#bc-section').scrollIntoView({ block: 'start' });
  });
  $('#ow-list').addEventListener('click', openOwner);

  // ---------- všetky nádoby
  async function loadBins() {
    const { bins } = await api('/api/waste/admin?' + new URLSearchParams({ q: $('#wb-q').value }));
    $('#wb-list').innerHTML = bins.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Nádoba</th><th>Veľkosť</th><th>Číslo čipu</th><th>Platiteľ</th><th>Posledné váženie</th></tr></thead><tbody>
      ${bins.map((b) => `<tr><td class="mono">${h(b.code)}</td><td>${b.size_l ? b.size_l + ' l' : '<span class="muted">—</span>'}</td><td>${b.chip_no ? `<span class="mono">${h(b.chip_no)}</span>` : b.owner ? '<span class="bad">nezadané</span>' : '<span class="muted">—</span>'}</td><td>${b.owner ? `<button class="link-btn" type="button" data-owner="${b.owner_id}">${h(b.owner)}</button>${b.address ? `<br><small class="muted">${h(b.address)}</small>` : ''}` : '<span class="muted">nepriradená</span>'}</td><td>${b.last_date ? new Date(b.last_date + 'T12:00:00').toLocaleDateString('sk-SK') : '—'}</td></tr>`).join('')}</tbody></table></div>
      ${bins.length === 200 ? '<p class="hint">Zobrazených prvých 200. Spresnite hľadanie.</p>' : ''}` : '<div class="empty">Nič sa nenašlo.</div>';
  }
  let tBins; $('#wb-q').addEventListener('input', () => { clearTimeout(tBins); tBins = setTimeout(guard(loadBins), 250); });
  $('#wb-list').addEventListener('click', openOwner);

  await Promise.all([loadOwners(), loadBins(), loadPrices()]);
};
