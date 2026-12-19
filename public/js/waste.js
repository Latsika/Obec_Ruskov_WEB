'use strict';
// Stránka Odpady: súčty za obec (rok, mesiac, posledný zber) a pre prihláseného občana jeho vážený odpad.
const W = { mode: 'year', year: null, month: null, types: [] };
const TYPE_COLORS = { komunalny: '#5b6470', plast: 'var(--gold)', papier: 'var(--blue)', sklo: 'var(--green)', bio: '#8a6a3b' };
const MONTHS = ['január', 'február', 'marec', 'apríl', 'máj', 'jún', 'júl', 'august', 'september', 'október', 'november', 'december'];
const fmtKg = (kg) => (kg === null || kg === undefined ? '—' : kg >= 10000 ? `${fmtNum(Math.round(kg / 100) / 10)} t` : `${fmtNum(Math.round(kg))} kg`);
const fmtD = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('sk-SK', { day: 'numeric', month: 'long', year: 'numeric' });
const typeName = (code) => W.types.find((t) => t.code === code)?.name || code;

document.addEventListener('DOMContentLoaded', async () => {
  await initCommon();
  const first = await api('/api/waste/summary');
  W.types = first.types; W.year = first.year;
  W.month = first.last.length ? Number(first.last.map((r) => r.date).sort().at(-1).slice(5, 7)) : 1;
  $('#w-year').innerHTML = (first.years.length ? first.years : [first.year]).map((y) => `<option>${y}</option>`).join('');
  $('#w-month').innerHTML = MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join('');
  $('#w-month').value = W.month;
  $$('.waste-controls [data-mode]').forEach((b) => b.addEventListener('click', () => {
    W.mode = b.dataset.mode;
    $$('.waste-controls [data-mode]').forEach((x) => x.setAttribute('aria-pressed', x === b));
    load();
  }));
  $('#w-year').addEventListener('change', () => { W.year = Number($('#w-year').value); load(); });
  $('#w-month').addEventListener('change', () => { W.month = Number($('#w-month').value); load(); });
  load();
  $('#pair-form').addEventListener('submit', (e) => { e.preventDefault(); checkPairCode(); });
  $('#pair').addEventListener('click', onPairClick);
});

async function load() {
  $('#w-year-field').hidden = W.mode === 'last'; $('#w-month-field').hidden = W.mode !== 'month';
  const qs = new URLSearchParams({ year: W.year, ...(W.mode === 'month' ? { month: W.month } : {}) });
  try {
    const [s, mine, fee] = await Promise.all([api('/api/waste/summary?' + qs), session.user ? api('/api/waste/mine?' + qs).catch(() => null) : null,
      session.user ? api('/api/waste/my-fee?year=' + (W.mode === 'last' ? new Date().getFullYear() : W.year)).catch(() => null) : null]);
    renderTotals(s); renderChart(s); renderMine(mine); renderFee(fee, mine); renderPair(fee);
    $('#w-note').textContent = `Súčet z menej ako ${s.minBins} nádob sa nezobrazuje (—), aby sa z neho nedala vyčítať jedna domácnosť.`;
  } catch (e) { $('#w-totals').innerHTML = `<div class="form-error">${h(e.message)}</div>`; }
}
// ---------- párovanie kódom z obecného úradu (iba občianske kontá)
function renderPair(myFee) {
  const box = $('#pair');
  box.hidden = session.user?.role !== 'citizen';
  if (box.hidden || !myFee) return;
  const owners = myFee.owners;
  $('#pair-owners').innerHTML = owners.length ? `<h4>Spárovaní platitelia</h4><ul class="block-sm">${owners.map((o) => `<li>${h(o.name)}${o.address ? ` <span class="muted small">${h(o.address)}</span>` : ''}
      <button class="btn btn-ghost btn-sm" type="button" data-unpair="${o.id}" data-name="${h(o.name)}">Odpojiť sa</button></li>`).join('')}</ul>` : '';
}
async function checkPairCode() {
  try {
    const r = await api('/api/waste/pair', { method: 'POST', body: { code: $('#pair-code').value } });
    $('#pair-confirm').innerHTML = `<div class="result-box"><p>Kód patrí platiteľovi:</p><ul>${r.owners.map((o) => `<li><strong>${h(o.name)}</strong>${o.address ? `, ${h(o.address)}` : ''}${o.linked ? ' <span class="muted small">(už spárované)</span>' : ''}</li>`).join('')}</ul>
      <p>Spárovať s vaším kontom?</p><div class="chips"><button class="btn btn-primary" type="button" id="pair-yes">Áno, spárovať</button><button class="btn btn-ghost" type="button" id="pair-no">Zrušiť</button></div></div>`;
  } catch (e) { $('#pair-confirm').innerHTML = `<div class="form-error">${h(e.message)}</div>`; }
}
async function onPairClick(e) {
  try {
    if (e.target.closest('#pair-no')) { $('#pair-confirm').innerHTML = ''; return; }
    if (e.target.closest('#pair-yes')) {
      await api('/api/waste/pair', { method: 'POST', body: { code: $('#pair-code').value, confirm: true } });
      $('#pair-confirm').innerHTML = ''; $('#pair-code').value = '';
      toast('Konto je spárované. Nižšie vidíte svoje nádoby a poplatok.'); load();
      return;
    }
    const un = e.target.closest('[data-unpair]');
    if (un && confirm(`Odpojiť sa od platiteľa ${un.dataset.name}? Prestanete vidieť jeho nádoby a poplatok. Znova sa spárujete kódom z úradu.`)) {
      await api('/api/waste/my-owners/' + un.dataset.unpair, { method: 'DELETE' });
      toast('Ste odpojený od platiteľa.'); load();
    }
  } catch (ex) { toast(ex.message, true); }
}
const periodLabel = () => (W.mode === 'month' ? `${MONTHS[W.month - 1]} ${W.year}` : W.mode === 'year' ? `rok ${W.year}` : 'posledný zber');

function renderTotals(s) {
  $('#w-title').textContent = `Obec spolu · ${periodLabel()}`;
  if (W.mode === 'last') {
    $('#w-totals').innerHTML = s.last.length ? W.types.map((t) => { const r = s.last.find((x) => x.type === t.code); return r
      ? `<div class="stat"><span>${h(t.name)}</span><b>${fmtKg(r.kg)}</b><span>${h(fmtD(r.date))}</span></div>` : ''; }).join('') : '<div class="empty">Zatiaľ žiadne váženia.</div>';
    return;
  }
  const sum = s.totals.reduce((a, r) => a + (r.kg || 0), 0);
  $('#w-totals').innerHTML = s.totals.length
    ? `<div class="stat"><span>Spolu</span><b>${fmtKg(sum)}</b><span>${h(periodLabel())}</span></div>` + W.types.map((t) => { const r = s.totals.find((x) => x.type === t.code);
      return r ? `<div class="stat"><span>${h(t.name)}</span><b>${fmtKg(r.kg)}</b><span>${sum && r.kg ? Math.round(r.kg / sum * 100) + ' % z celku' : ''}</span></div>` : ''; }).join('')
    : `<div class="empty">Za ${h(periodLabel())} nie sú žiadne váženia.</div>`;
}

// Skladaný stĺpcový graf podľa mesiacov zvoleného roka (SVG bez knižníc). Zvolený mesiac je zvýraznený.
function renderChart(s) {
  $('#w-chart-box').hidden = W.mode === 'last';
  if (W.mode === 'last') return;
  $('#w-chart-title').textContent = `Odpad podľa mesiacov · ${W.year}`;
  const svg = $('#w-chart'); const Wd = 720, H = 300, P = { l: 52, r: 10, t: 14, b: 28 };
  svg.setAttribute('viewBox', `0 0 ${Wd} ${H}`);
  const types = W.types.filter((t) => s.byMonth.some((r) => r.type === t.code));
  const val = (m, t) => s.byMonth.find((r) => r.month === m && r.type === t)?.kg || 0;
  const totals = Array.from({ length: 12 }, (_, i) => types.reduce((a, t) => a + val(i + 1, t.code), 0));
  const step = Math.max(...totals) > 20000 ? 10000 : 1000;
  const max = Math.ceil(Math.max(1, ...totals) / step) * step;
  const bw = (Wd - P.l - P.r) / 12; const y = (v) => H - P.b - v / max * (H - P.t - P.b);
  let out = '';
  for (let i = 0; i <= 4; i++) { const v = max / 4 * i; out += `<line class="grid" x1="${P.l}" x2="${Wd - P.r}" y1="${y(v)}" y2="${y(v)}"/><text x="${P.l - 8}" y="${y(v) + 4}" text-anchor="end">${h(fmtKg(v))}</text>`; }
  for (let m = 1; m <= 12; m++) {
    let acc = 0; const x = P.l + (m - 1) * bw + bw * .18; const w = bw * .64;
    const dim = W.mode === 'month' && m !== W.month ? ' opacity=".35"' : '';
    for (const t of types) { const v = val(m, t.code); if (!v) continue;
      out += `<rect x="${x}" y="${y(acc + v)}" width="${w}" height="${Math.max(0, y(acc) - y(acc + v))}" rx="2" fill="${TYPE_COLORS[t.code] || 'var(--ink-2)'}"${dim} data-tip="${h(t.name)} · ${MONTHS[m - 1]}: ${h(fmtKg(v))}"/>`; acc += v; }
    out += `<text x="${x + w / 2}" y="${H - 8}" text-anchor="middle">${MONTHS[m - 1].slice(0, 3)}</text>`;
  }
  svg.innerHTML = out;
  $('#w-legend').innerHTML = types.map((t) => `<span><i data-t="${t.code}"></i>${h(t.name)}</span>`).join('');
  $$('#w-legend i').forEach((i) => { i.style.background = TYPE_COLORS[i.dataset.t] || 'var(--ink-2)'; });
  const tip = $('#tooltip');
  svg.onmousemove = (ev) => { const r = ev.target.closest('rect'); if (!r) { tip.style.opacity = 0; return; } tip.textContent = r.dataset.tip; tip.style.left = ev.clientX + 12 + 'px'; tip.style.top = ev.clientY - 30 + 'px'; tip.style.opacity = 1; };
  svg.onmouseleave = () => { tip.style.opacity = 0; };
}

// Môj odpad: posledný zber a celkové množstvo nádob priradených prihlásenému občanovi.
function renderMine(mine) {
  const box = $('#mine'); box.hidden = false;
  if (!session.user) {
    $('#mine-bins').textContent = '';
    $('#mine-body').innerHTML = '<p class="small">Prihláste sa a uvidíte vážený odpad svojej domácnosti: posledný zber aj celkové množstvo.</p><a class="btn btn-primary btn-sm" href="/prihlasenie?next=/odpady">Prihlásiť sa</a>';
    return;
  }
  if (!mine || !mine.bins.length) {
    $('#mine-bins').textContent = '';
    $('#mine-body').innerHTML = '<p class="small muted">K vášmu kontu zatiaľ nie sú spárované žiadne nádoby. Ak máte párovací list z obecného úradu, zadajte kód nižšie. Inak vás spáruje obecný úrad.</p>';
    return;
  }
  const binLabel = (b) => { const info = [b.size_l && `${b.size_l} l`, b.chip_no && `čip ${b.chip_no}`].filter(Boolean); return info.length ? `${b.code} (${info.join(', ')})` : b.code; };
  $('#mine-bins').textContent = `${mine.bins.length === 1 ? 'Nádoba' : 'Nádoby'} ${mine.sizes.map(binLabel).join(', ')}`;
  const sum = (rows) => rows.reduce((a, r) => a + r.kg, 0);
  const lastDate = mine.last.map((r) => r.date).sort().at(-1);
  const rows = W.types.filter((t) => mine.last.some((r) => r.type === t.code) || mine.allTime.some((r) => r.type === t.code)).map((t) => {
    const l = mine.last.find((r) => r.type === t.code); const p = mine.period.find((r) => r.type === t.code); const a = mine.allTime.find((r) => r.type === t.code);
    return `<tr><td>${h(t.name)}</td><td>${l ? `${fmtKg(l.kg)} <small class="muted">${h(fmtD(l.date))}</small>` : '—'}</td><td>${W.mode === 'last' ? '' : p ? fmtKg(p.kg) : '—'}</td><td>${a ? fmtKg(a.kg) : '—'}</td></tr>`;
  }).join('');
  const since = mine.allTime.map((r) => r.since).sort()[0];
  $('#mine-body').innerHTML = `<div class="stats">
      <div class="stat"><span>Posledný zber</span><b>${lastDate ? fmtKg(sum(mine.last.filter((r) => r.date === lastDate))) : '—'}</b><span>${lastDate ? h(fmtD(lastDate)) : ''}</span></div>
      ${W.mode === 'last' ? '' : `<div class="stat"><span>Spolu · ${h(periodLabel())}</span><b>${fmtKg(sum(mine.period))}</b><span>${mine.period.reduce((a, r) => a + r.collections, 0)} vážení</span></div>`}
      <div class="stat"><span>Celkové množstvo</span><b>${fmtKg(sum(mine.allTime))}</b><span>${since ? 'od ' + h(fmtD(since)) : ''}</span></div></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>Druh</th><th>Posledný zber</th><th>${W.mode === 'last' ? '' : h(periodLabel())}</th><th>Celkovo</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint">Údaje sú z váženia pri vývoze. Ak nesedia, kontaktujte obecný úrad.</p>`;
}

// Poplatok za odpad za rok: za každého majiteľa, s ktorým je konto spárované (zvyčajne jeden) – výpočet podľa nádob,
// zaplatená suma a preplatok alebo nedoplatok.
const eur = (cents) => (cents / 100).toLocaleString('sk-SK', { style: 'currency', currency: 'EUR' });
function renderFee(myFee, mine) {
  if (!myFee || !mine || !mine.bins.length) return;
  const owners = myFee.owners.filter((o) => o.lines.length);
  for (const fee of owners) renderOwnerFee(fee, myFee.year, owners.length > 1);
}
function renderOwnerFee(fee, year, showOwner) {
  const balance = fee.balance_cents === null ? '<span class="muted">Zaplatenú sumu obec ešte nezadala.</span>'
    : fee.balance_cents > 0 ? `<strong class="bad">Nedoplatok ${eur(fee.balance_cents)}</strong>`
      : fee.balance_cents < 0 ? `<strong class="ok">Preplatok ${eur(-fee.balance_cents)}</strong>` : '<strong class="ok">Vyrovnané</strong>';
  const box = document.createElement('div'); box.className = 'stack block-sm';
  box.innerHTML = `<h4>Poplatok za odpad · ${year}${showOwner ? ` · ${h(fee.name)}${fee.address ? `, ${h(fee.address)}` : ''}` : ''}${fee.category && fee.category !== 'person' ? ` <small class="muted">(${h(fee.type_label)})</small>` : ''}</h4>
    ${fee.pricesSet ? `<div class="stats">
        <div class="stat"><span>Suma za vývozy</span><b>${eur(fee.total_cents)}</b><span>orientačný výpočet${fee.flat_cents ? `, z toho ročný paušál ${eur(fee.flat_cents)}` : ''}</span></div>
        <div class="stat"><span>Zaplatené</span><b>${fee.paid_cents === null ? '—' : eur(fee.paid_cents)}</b><span>${balance}</span></div></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Nádoba</th><th>Vývozy</th><th>Manipulácia</th><th>Správa čipu</th><th>Hmotnosť</th><th>Spolu</th></tr></thead><tbody>
        ${fee.lines.map((l) => `<tr><td>${h(l.code)}${l.size_l ? ` <small class="muted">${l.size_l} l</small>` : ''}</td><td>${l.collections}</td><td>${eur(l.handling_cents)}</td><td>${eur(l.chip_cents)}</td><td>${fmtNum(l.kg)} kg · ${eur(l.kg_cents)}</td><td><strong>${eur(l.total_cents)}</strong></td></tr>`).join('')}
      </tbody></table></div>
      <p class="hint">Orientačný výpočet: počet vývozov × cena za manipuláciu podľa veľkosti nádoby, ročný poplatok za čip, odvážené kg × cena za kg a prípadný ročný paušál. Záväznú sumu určuje obec podľa VZN.</p>`
      : `<p class="small muted">Ceny za odpad na rok ${year} obec ešte nezadala.</p>`}`;
  $('#mine-body').append(box);
}
