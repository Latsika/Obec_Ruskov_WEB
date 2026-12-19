'use strict';
// Záložka „Nádoby a poplatky“ (admin, zamestnanec): majitelia nádob (meno, priezvisko, st./ml., číslo domu, ulica),
// karta majiteľa – spárované kontá, nádoby, výpočet za rok, zaplatená suma, preplatok alebo nedoplatok; ceny na rok;
// všetky nádoby. Majiteľov, nádoby a spárovanie spravuje admin aj zamestnanec; čip vymieňa iba admin.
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

// Formulár majiteľa (nový aj úprava). Oficiálna adresa je iba číslo domu (Ruskov 123), ulica je neoficiálny názov.
function ownerFormHtml(o = {}) {
  const suffix = (v) => `<option value="${v}" ${(o.name_suffix || '') === v ? 'selected' : ''}>${v || '—'}</option>`;
  return `<form class="panel stack block-sm" id="ow-form">
    <h4>${o.id ? 'Upraviť údaje majiteľa' : 'Nový majiteľ nádoby'}</h4>
    <div class="form-grid">
      <div class="field"><label for="ow-first">Meno</label><input id="ow-first" required maxlength="60" value="${h(o.first_name || '')}"></div>
      <div class="field"><label for="ow-last">Priezvisko</label><input id="ow-last" required maxlength="60" value="${h(o.last_name || '')}"></div>
      <div class="field"><label for="ow-suffix">Rozlíšenie (st./ml.)</label><select id="ow-suffix">${['', 'st.', 'ml.'].map(suffix).join('')}</select></div>
      <div class="field"><label for="ow-house">Číslo domu (Ruskov …)</label><input id="ow-house" required maxlength="12" placeholder="123" value="${h(o.house_no || '')}"></div>
      <div class="field"><label for="ow-street">Ulica (nepovinné, neoficiálny názov)</label><input id="ow-street" maxlength="80" value="${h(o.street || '')}"></div>
    </div>
    <p class="hint">Ak na rovnakom čísle domu býva osoba s rovnakým menom, vyberte rozlíšenie st. (starší) alebo ml. (mladší).</p>
    <div class="chips"><button class="btn btn-primary">Uložiť</button><button class="btn btn-ghost" type="button" id="ow-cancel">Zrušiť</button></div>
  </form>`;
}
const readOwnerForm = () => ({ first_name: $('#ow-first').value.trim(), last_name: $('#ow-last').value.trim(), name_suffix: $('#ow-suffix').value || null,
  house_no: $('#ow-house').value.trim(), street: $('#ow-street').value.trim() });

VIEWS.bins = async function () {
  const isAdmin = session.user.role === 'admin';
  const thisYear = new Date().getFullYear();
  const years = [thisYear + 1, thisYear, thisYear - 1, thisYear - 2];
  const yearOpts = (sel) => years.map((y) => `<option ${y === sel ? 'selected' : ''}>${y}</option>`).join('');
  main().innerHTML = `<h1>Nádoby a poplatky</h1>
    <p class="muted">Výpočet je dočasný, kým obec nedodá vzorec: za každú nádobu počet vývozov × cena za manipuláciu podľa veľkosti + ročný poplatok za čip, k tomu odvážené kg × cena za kg. Občan so spárovaným kontom vidí ten istý výpočet na stránke Odpady.</p>
    <section class="panel stack block-sm">
      <div class="section-head"><h3>Majitelia nádob</h3><button class="btn btn-primary btn-sm" type="button" id="ow-new-btn">Nový majiteľ</button></div>
      <div id="ow-new"></div>
      <div class="field"><label for="ow-q">Hľadať majiteľa</label><input id="ow-q" type="search" placeholder="meno, číslo domu, ulica, nádoba alebo čip"></div>
      <div id="ow-list"></div>
    </section>
    <section class="panel stack block-sm" id="bc-section" hidden>
      <div class="section-head"><h3>Karta majiteľa</h3><div class="field"><label for="bc-year">Rok</label><select id="bc-year">${yearOpts(thisYear)}</select></div></div>
      <div id="bc-card"></div>
    </section>
    <form class="panel stack block-sm" id="pr-form">
      <div class="section-head"><h3>Ceny</h3><div class="field"><label for="pr-year">Rok</label><select id="pr-year">${yearOpts(thisYear)}</select></div></div>
      <div class="form-grid" id="pr-fields"></div>
      <p class="hint">Sumy v eurách, napr. 1,20. Prázdne pole = cena nie je zadaná (počíta sa 0 €). Každá zmena sa zapíše do auditu.</p>
      <div><button class="btn btn-primary">Uložiť ceny</button></div>
    </form>
    <section class="panel stack">
      <h3>Všetky nádoby</h3>
      <div class="field"><label for="wb-q">Hľadať nádobu, čip alebo majiteľa</label><input id="wb-q" type="search" placeholder="číslo nádoby, číslo čipu, meno alebo číslo domu"></div>
      <div id="wb-list"></div>
    </section>`;

  const CARD = { id: null };
  const refresh = () => { if (CARD.id) showOwner(CARD.id); loadOwners(); loadBins(); };

  // ---------- ceny
  const loadPrices = async () => {
    const p = await api('/api/waste/prices?year=' + $('#pr-year').value);
    $('#pr-fields').innerHTML = p.items.map((i) => `<div class="field"><label for="pr-${i.item}">${h(i.label)}</label><input id="pr-${i.item}" data-item="${i.item}" inputmode="decimal" value="${e4ToInput(i.price_e4)}" placeholder="nezadaná"></div>`).join('');
  };
  $('#pr-year').addEventListener('change', guard(loadPrices));
  $('#pr-form').addEventListener('submit', guard(async () => {
    const prices = Object.fromEntries($$('#pr-fields [data-item]').map((i) => [i.dataset.item, i.value.trim()]));
    await api('/api/waste/prices', { method: 'PUT', body: { year: Number($('#pr-year').value), prices } });
    toast(`Ceny na rok ${$('#pr-year').value} sú uložené.`);
    if (CARD.id) showOwner(CARD.id);
  }));

  // ---------- majitelia: zoznam a nový majiteľ
  async function loadOwners() {
    const { owners } = await api('/api/waste/owners?' + new URLSearchParams({ q: $('#ow-q').value }));
    $('#ow-list').innerHTML = owners.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Majiteľ</th><th>Adresa</th><th>Nádoby</th><th>Spárované kontá</th></tr></thead><tbody>
      ${owners.map((o) => `<tr><td><button class="link-btn" type="button" data-owner="${o.id}">${h(o.name)}</button></td><td>${o.address ? h(o.address) : '<span class="bad">doplniť adresu</span>'}</td><td>${o.bins}</td><td>${o.accounts}</td></tr>`).join('')}</tbody></table></div>
      ${owners.length === 200 ? '<p class="hint">Zobrazených prvých 200. Spresnite hľadanie.</p>' : ''}` : '<div class="empty">Žiadny majiteľ sa nenašiel.</div>';
  }
  let tOwners; $('#ow-q').addEventListener('input', () => { clearTimeout(tOwners); tOwners = setTimeout(guard(loadOwners), 250); });
  $('#ow-new-btn').addEventListener('click', () => {
    $('#ow-new').innerHTML = ownerFormHtml();
    $('#ow-form').addEventListener('submit', guard(async () => {
      const r = await api('/api/waste/owners', { method: 'POST', body: readOwnerForm() });
      toast(r.warning || 'Majiteľ je založený.', !!r.warning);
      $('#ow-new').innerHTML = ''; await loadOwners(); await showOwner(r.id);
    }));
    $('#ow-first').focus();
  });
  $('#ow-new').addEventListener('click', (e) => { if (e.target.closest('#ow-cancel')) $('#ow-new').innerHTML = ''; });

  // ---------- karta majiteľa
  async function showOwner(id) {
    CARD.id = id;
    const year = Number($('#bc-year').value);
    const r = await api(`/api/waste/owners/${id}?year=${year}`);
    const { owner, accounts, fee } = r;
    $('#bc-section').hidden = false;
    $('#bc-card').innerHTML = `<div class="stack block-sm">
      <div class="section-head"><div><strong>${h(owner.name)}</strong><br>${owner.address ? `<span class="muted small">${h(owner.address)}</span>` : '<span class="bad small">Adresa nie je zadaná – doplňte číslo domu.</span>'}</div>
        <button class="btn btn-ghost btn-sm" type="button" id="bc-edit-btn">Upraviť údaje</button></div>
      <div id="bc-edit"></div>
      <div class="stack block-sm"><h4>Spárované kontá</h4>
        ${accounts.length ? `<ul class="block-sm">${accounts.map((a) => `<li>${h(a.name)} <span class="muted small">${h(a.email)}</span> <button class="btn btn-ghost btn-sm" type="button" data-unlink="${a.id}" data-name="${h(a.name)}">Odpojiť</button></li>`).join('')}</ul>`
          : '<p class="small muted">Žiadne konto nie je spárované. Občan zatiaľ nevidí váženia ani poplatok na webe.</p>'}
        <form class="inline" id="bc-link"><div class="field"><label for="bc-link-email">Spárovať konto – e-mail overeného občana</label><input id="bc-link-email" type="email" required></div><button class="btn btn-primary">Spárovať</button></form>
      </div>
      ${fee.pricesSet ? '' : `<div class="result-box warn">Ceny na rok ${year} nie sú zadané, výpočet je 0 €. Zadajte ich nižšie v časti Ceny.</div>`}
      ${feeTableHtml(fee, { canReplace: isAdmin })}
      <div id="bc-replace"></div>
      ${chipHistoryHtml(r.chipHistory)}
      <form class="inline" id="bc-add"><div class="field"><label for="bc-code">Pridať nádobu – číslo</label><input id="bc-code" required maxlength="40" placeholder="RU-0042"></div>
        <div class="field"><label for="bc-chip">Číslo čipu</label><input id="bc-chip" required maxlength="40"></div>
        <div class="field"><label for="bc-size">Veľkosť</label><select id="bc-size" required><option value="">— vyberte —</option>${BIN_SIZES.map((s) => `<option value="${s}">${s} l</option>`).join('')}</select></div><button class="btn btn-primary">Pridať nádobu</button></form>
      <div class="stats">
        <div class="stat"><span>Vypočítaná suma ${year}</span><b>${eur(fee.total_cents)}</b><span>${fee.lines.length} ${fee.lines.length === 1 ? 'nádoba' : 'nádoby'}</span></div>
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
      if (e.target.closest('#ow-cancel')) { $('#bc-edit').innerHTML = ''; return; }
      if (e.target.closest('#bc-edit-btn')) {
        $('#bc-edit').innerHTML = ownerFormHtml(owner);
        $('#bc-edit #ow-form').addEventListener('submit', guard(async () => {
          const res = await api(`/api/waste/owners/${owner.id}`, { method: 'PUT', body: readOwnerForm() });
          toast(res.warning || 'Údaje majiteľa sú uložené.', !!res.warning); refresh();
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
    $('#wb-list').innerHTML = bins.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Nádoba</th><th>Veľkosť</th><th>Číslo čipu</th><th>Majiteľ</th><th>Posledné váženie</th></tr></thead><tbody>
      ${bins.map((b) => `<tr><td class="mono">${h(b.code)}</td><td>${b.size_l ? b.size_l + ' l' : '<span class="muted">—</span>'}</td><td>${b.chip_no ? `<span class="mono">${h(b.chip_no)}</span>` : b.owner ? '<span class="bad">nezadané</span>' : '<span class="muted">—</span>'}</td><td>${b.owner ? `<button class="link-btn" type="button" data-owner="${b.owner_id}">${h(b.owner)}</button>${b.address ? `<br><small class="muted">${h(b.address)}</small>` : ''}` : '<span class="muted">nepriradená</span>'}</td><td>${b.last_date ? new Date(b.last_date + 'T12:00:00').toLocaleDateString('sk-SK') : '—'}</td></tr>`).join('')}</tbody></table></div>
      ${bins.length === 200 ? '<p class="hint">Zobrazených prvých 200. Spresnite hľadanie.</p>' : ''}` : '<div class="empty">Nič sa nenašlo.</div>';
  }
  let tBins; $('#wb-q').addEventListener('input', () => { clearTimeout(tBins); tBins = setTimeout(guard(loadBins), 250); });
  $('#wb-list').addEventListener('click', openOwner);

  await Promise.all([loadOwners(), loadBins(), loadPrices()]);
};
