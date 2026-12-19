'use strict';
// Záložka „Nádoby a poplatky“ (admin, zamestnanec): občan podľa e-mailu – jeho nádoby, výpočet za rok, zaplatená suma,
// preplatok alebo nedoplatok; ceny na rok. Nádoby priraďuje, mení a odoberá iba admin.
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
function feeTableHtml(fee, { editable }) {
  if (!fee.lines.length) return '<div class="empty">Občan nemá priradenú žiadnu nádobu.</div>';
  const sizeCell = (l) => (editable
    ? `<select data-size="${h(l.code)}" aria-label="Veľkosť nádoby ${h(l.code)}"><option value="">— nezadaná —</option>${BIN_SIZES.map((s) => `<option value="${s}" ${l.size_l === s ? 'selected' : ''}>${s} l</option>`).join('')}</select>`
    : l.size_l ? `${l.size_l} l` : '<span class="bad">nezadaná</span>');
  // číslo čipu: prvé zadanie priamo v políčku (uloží sa pri zmene), existujúci čip iba cez výmenu; zamestnanec ho iba vidí
  const chipCell = (l) => {
    if (!editable) return l.chip_no ? `<span class="mono">${h(l.chip_no)}</span>` : '<span class="bad">nezadané</span>';
    if (l.chip_no) return `<span class="mono">${h(l.chip_no)}</span> <button class="btn btn-ghost btn-sm" type="button" data-replace="${h(l.code)}" data-old="${h(l.chip_no)}">Vymeniť čip</button>`;
    return `<input data-chip="${h(l.code)}" value="" maxlength="40" placeholder="nezadané" aria-label="Číslo čipu nádoby ${h(l.code)}">`;
  };
  return `<div class="table-wrap"><table class="table"><thead><tr><th>Nádoba</th><th>Veľkosť</th><th>Číslo čipu</th><th>Vývozy</th><th>Manipulácia</th><th>Správa čipu</th><th>Hmotnosť</th><th>Spolu</th>${editable ? '<th></th>' : ''}</tr></thead><tbody>
    ${fee.lines.map((l) => `<tr><td class="mono">${h(l.code)}</td><td>${sizeCell(l)}</td><td>${chipCell(l)}</td><td>${l.collections}</td><td>${eur(l.handling_cents)}${l.missingSize ? ' <small class="bad">bez veľkosti</small>' : ''}</td><td>${eur(l.chip_cents)}</td><td>${fmtNum(l.kg)} kg · ${eur(l.kg_cents)}</td><td><strong>${eur(l.total_cents)}</strong></td>
      ${editable ? `<td><button class="btn btn-ghost btn-sm" data-remove="${h(l.code)}">Odobrať</button></td>` : ''}</tr>`).join('')}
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

VIEWS.bins = async function () {
  const isAdmin = session.user.role === 'admin';
  const thisYear = new Date().getFullYear();
  const years = [thisYear + 1, thisYear, thisYear - 1, thisYear - 2];
  const yearOpts = (sel) => years.map((y) => `<option ${y === sel ? 'selected' : ''}>${y}</option>`).join('');
  main().innerHTML = `<h1>Nádoby a poplatky</h1>
    <p class="muted">Výpočet je dočasný, kým obec nedodá vzorec: za každú nádobu počet vývozov × cena za manipuláciu podľa veľkosti + ročný poplatok za čip, k tomu odvážené kg × cena za kg. Občan vidí ten istý výpočet na stránke Odpady.</p>
    <section class="panel stack block-sm">
      <h3>Občan</h3>
      <form class="inline" id="bc-find"><div class="field"><label for="bc-email">E-mail občana</label><input id="bc-email" type="email" required></div>
        <div class="field"><label for="bc-year">Rok</label><select id="bc-year">${yearOpts(thisYear)}</select></div><button class="btn btn-primary">Zobraziť</button></form>
      <div id="bc-card"></div>
    </section>
    <form class="panel stack block-sm" id="pr-form">
      <div class="section-head"><h3>Ceny</h3><div class="field"><label for="pr-year">Rok</label><select id="pr-year">${yearOpts(thisYear)}</select></div></div>
      <div class="form-grid" id="pr-fields"></div>
      <p class="hint">Sumy v eurách, napr. 1,20. Prázdne pole = cena nie je zadaná (počíta sa 0 €). Každá zmena sa zapíše do auditu.</p>
      <div><button class="btn btn-primary">Uložiť ceny</button></div>
    </form>
    ${isAdmin ? `<section class="panel stack">
      <h3>Všetky nádoby</h3>
      <div class="field"><label for="wb-q">Hľadať nádobu, čip alebo občana</label><input id="wb-q" type="search" placeholder="číslo nádoby, číslo čipu, meno alebo e-mail"></div>
      <div id="wb-list"></div>
    </section>` : ''}`;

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
    if (CARD.email) showCitizen();
  }));

  // ---------- občan
  const CARD = { email: '' };
  async function showCitizen() {
    const year = Number($('#bc-year').value);
    const r = await api('/api/waste/citizen?' + new URLSearchParams({ email: CARD.email, year }));
    const fee = r.fee;
    $('#bc-card').innerHTML = `<div class="stack block-sm">
      <div><strong>${h(r.user.name)}</strong> <span class="muted small">${h(r.user.email)}</span></div>
      ${fee.pricesSet ? '' : `<div class="result-box warn">Ceny na rok ${year} nie sú zadané, výpočet je 0 €. Zadajte ich nižšie v časti Ceny.</div>`}
      ${feeTableHtml(fee, { editable: isAdmin })}
      <div id="bc-replace"></div>
      ${chipHistoryHtml(r.chipHistory)}
      ${isAdmin ? `<form class="inline" id="bc-add"><div class="field"><label for="bc-code">Pridať nádobu – číslo</label><input id="bc-code" required maxlength="40" placeholder="RU-0042"></div>
        <div class="field"><label for="bc-chip">Číslo čipu</label><input id="bc-chip" required maxlength="40"></div>
        <div class="field"><label for="bc-size">Veľkosť</label><select id="bc-size" required><option value="">— vyberte —</option>${BIN_SIZES.map((s) => `<option value="${s}">${s} l</option>`).join('')}</select></div><button class="btn btn-primary">Pridať nádobu</button></form>` : ''}
      <div class="stats">
        <div class="stat"><span>Vypočítaná suma ${year}</span><b>${eur(fee.total_cents)}</b><span>${fee.lines.length} ${fee.lines.length === 1 ? 'nádoba' : 'nádoby'}</span></div>
        <div class="stat"><span>Zaplatené za ${year}</span><b>${fee.paid_cents === null ? '—' : eur(fee.paid_cents)}</b><span>${balanceHtml(fee)}</span></div>
      </div>
      <form class="inline" id="bc-pay"><div class="field"><label for="bc-paid">Zaplatená suma za ${year} (€)</label><input id="bc-paid" inputmode="decimal" value="${centsToInput(fee.paid_cents)}" placeholder="napr. 120,00"></div><button class="btn btn-primary">Uložiť platbu</button></form>
    </div>`;
    $('#bc-pay').addEventListener('submit', guard(async () => {
      await api('/api/waste/payments', { method: 'PUT', body: { user_id: r.user.id, year, paid: $('#bc-paid').value.trim() } });
      toast('Zaplatená suma je uložená.'); showCitizen();
    }));
    if (!isAdmin) return;
    $('#bc-add').addEventListener('submit', guard(async () => {
      const code = $('#bc-code').value.trim().toUpperCase();
      await api('/api/waste/bins/' + encodeURIComponent(code), { method: 'PUT', body: { email: r.user.email, chip_no: $('#bc-chip').value.trim(), size_l: Number($('#bc-size').value) } });
      toast(`Nádoba ${code} je priradená.`); showCitizen(); if ($('#wb-list')) loadBins();
    }));
    $('#bc-card').onchange = guard(async (e) => {
      const c = e.target.closest('[data-chip]');
      if (c) {
        await api('/api/waste/bins/' + encodeURIComponent(c.dataset.chip), { method: 'PUT', body: { chip_no: c.value.trim() || null } });
        toast('Číslo čipu je uložené.'); showCitizen(); if ($('#wb-list')) loadBins();
        return;
      }
      const s = e.target.closest('[data-size]'); if (!s) return;
      await api('/api/waste/bins/' + encodeURIComponent(s.dataset.size), { method: 'PUT', body: { size_l: s.value ? Number(s.value) : null } });
      toast('Veľkosť nádoby je uložená.'); showCitizen();
    });
    $('#bc-card').onclick = guard(async (e) => {
      if (e.target.closest('#cr-cancel')) { $('#bc-replace').innerHTML = ''; return; }
      const rep = e.target.closest('[data-replace]');
      if (rep) {
        const code = rep.dataset.replace;
        $('#bc-replace').innerHTML = chipReplaceFormHtml(code, rep.dataset.old);
        $('#cr-form').addEventListener('submit', guard(async () => {
          await api('/api/waste/bins/' + encodeURIComponent(code) + '/chip-replace', { method: 'POST', body: { chip_no: $('#cr-chip').value.trim(), reason: $('#cr-reason').value, note: $('#cr-note').value.trim() } });
          toast(`Čip nádoby ${code} je vymenený.`); showCitizen(); if ($('#wb-list')) loadBins();
        }));
        $('#cr-chip').focus();
        return;
      }
      const b = e.target.closest('[data-remove]'); if (!b || !confirm(`Odobrať nádobu ${b.dataset.remove} občanovi? Prestane vidieť jej váženia.`)) return;
      await api('/api/waste/bins/' + encodeURIComponent(b.dataset.remove), { method: 'PUT', body: { email: null } });
      toast('Nádoba je odobratá.'); showCitizen(); if ($('#wb-list')) loadBins();
    });
  }
  $('#bc-find').addEventListener('submit', guard(async () => { CARD.email = $('#bc-email').value.trim(); await showCitizen(); }));
  $('#bc-year').addEventListener('change', () => { if (CARD.email) guard(showCitizen)(); });

  // ---------- všetky nádoby (admin)
  async function loadBins() {
    const { bins } = await api('/api/waste/admin?' + new URLSearchParams({ q: $('#wb-q').value }));
    $('#wb-list').innerHTML = bins.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Nádoba</th><th>Veľkosť</th><th>Číslo čipu</th><th>Občan</th><th>Posledné váženie</th></tr></thead><tbody>
      ${bins.map((b) => `<tr><td class="mono">${h(b.code)}</td><td>${b.size_l ? b.size_l + ' l' : '<span class="muted">—</span>'}</td><td>${b.chip_no ? `<span class="mono">${h(b.chip_no)}</span>` : b.name ? '<span class="bad">nezadané</span>' : '<span class="muted">—</span>'}</td><td>${b.name ? `<button class="link-btn" data-open="${h(b.email)}">${h(b.name)}</button><br><small class="muted">${h(b.email)}</small>` : '<span class="muted">nepriradená</span>'}</td><td>${b.last_date ? new Date(b.last_date + 'T12:00:00').toLocaleDateString('sk-SK') : '—'}</td></tr>`).join('')}</tbody></table></div>
      ${bins.length === 200 ? '<p class="hint">Zobrazených prvých 200. Spresnite hľadanie.</p>' : ''}` : '<div class="empty">Nič sa nenašlo.</div>';
  }
  if (isAdmin) {
    let t; $('#wb-q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(guard(loadBins), 250); });
    $('#wb-list').addEventListener('click', guard(async (e) => {
      const b = e.target.closest('[data-open]'); if (!b) return;
      $('#bc-email').value = b.dataset.open; CARD.email = b.dataset.open; await showCitizen(); $('#bc-card').scrollIntoView({ block: 'start' });
    }));
    await loadBins();
  }
  await loadPrices();
};
