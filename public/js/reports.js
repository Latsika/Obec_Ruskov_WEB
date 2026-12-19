'use strict';
// Reports for the mayor, the deputy mayor, council members and the admin: aggregate numbers only.
// Used by the admin page (tab "Reporty") and by the Zastupiteľstvo page (view "Reporty").
const REPORT_READERS = ['admin', 'mayor', 'deputy'];

async function renderReports(root, { heading = 'h1' } = {}) {
  const { kinds } = await api('/api/reports');
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Bratislava' });
  const monthStart = today.slice(0, 8) + '01';
  const yearStart = today.slice(0, 5) + '01-01';
  root.innerHTML = `<${heading}>Reporty</${heading}>
    <p class="muted">Súhrnné čísla za zvolené obdobie, bez osobných údajov občanov. Report si môžete vytlačiť alebo uložiť ako PDF (Tlačiť → Uložiť ako PDF) a stiahnuť do Excelu (CSV).</p>
    <form class="panel report-form" id="rep-form">
      <div class="form-grid">
        <div class="field"><label for="rep-kind">Report</label><select id="rep-kind">${kinds.map((k) => `<option value="${k.id}">${h(k.title)}</option>`).join('')}</select></div>
        <div class="field"><label for="rep-from">Od</label><input type="date" id="rep-from" value="${monthStart}" required></div>
        <div class="field"><label for="rep-to">Do</label><input type="date" id="rep-to" value="${today}" required></div>
      </div>
      <div class="chips" role="group" aria-label="Rýchly výber obdobia">
        <button type="button" class="chip" data-range="month">Tento mesiac</button>
        <button type="button" class="chip" data-range="prev">Minulý mesiac</button>
        <button type="button" class="chip" data-range="year">Tento rok</button>
        <button type="button" class="chip" data-range="lastyear">Minulý rok</button>
      </div>
      <div class="inline"><button class="btn btn-primary">Zobraziť report</button>
        <button type="button" class="btn btn-ghost" id="rep-print" disabled>Tlačiť / PDF</button>
        <a class="btn btn-ghost" id="rep-csv" aria-disabled="true">Stiahnuť CSV</a></div>
    </form>
    <div id="report-out" aria-live="polite"></div>`;
  const kind = root.querySelector('#rep-kind'); const from = root.querySelector('#rep-from'); const to = root.querySelector('#rep-to');
  const csv = root.querySelector('#rep-csv'); const print = root.querySelector('#rep-print'); const out = root.querySelector('#report-out');
  const ranges = {
    month: () => [monthStart, today],
    prev: () => { const d = new Date(monthStart + 'T12:00:00Z'); d.setUTCDate(0); const end = d.toISOString().slice(0, 10); return [end.slice(0, 8) + '01', end]; },
    year: () => [yearStart, today],
    lastyear: () => { const y = +today.slice(0, 4) - 1; return [`${y}-01-01`, `${y}-12-31`]; },
  };
  root.querySelector('.chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-range]'); if (!b) return;
    [from.value, to.value] = ranges[b.dataset.range](); show();
  });
  const query = () => `from=${encodeURIComponent(from.value)}&to=${encodeURIComponent(to.value)}`;
  async function show() {
    out.innerHTML = '<p class="muted">Načítavam…</p>';
    try {
      const r = await api(`/api/reports/${encodeURIComponent(kind.value)}?${query()}`);
      out.innerHTML = reportHtml(r);
      csv.href = `/api/reports/${encodeURIComponent(kind.value)}?${query()}&format=csv`; csv.removeAttribute('aria-disabled');
      print.disabled = false;
    } catch (ex) {
      out.innerHTML = `<div class="form-error">${h(ex.message)}</div>`;
      csv.removeAttribute('href'); csv.setAttribute('aria-disabled', 'true'); print.disabled = true;
    }
  }
  root.querySelector('#rep-form').addEventListener('submit', (e) => { e.preventDefault(); show(); });
  kind.addEventListener('change', show);
  print.addEventListener('click', () => {
    document.body.classList.add('printing-report');
    const done = () => { document.body.classList.remove('printing-report'); removeEventListener('afterprint', done); };
    addEventListener('afterprint', done); print.blur(); window.print();
  });
  show();
}

function reportHtml(r) {
  const cell = (v) => (v === null || v === undefined || v === '' ? '–' : h(String(v)));
  const sections = r.sections.map((s) => {
    const note = s.note ? `<p class="small muted">${h(s.note)}</p>` : '';
    if (s.kind === 'stats') {
      return `<section class="report-section"><h3>${h(s.title)}</h3><div class="stats">${s.items.map(([k, v]) => `<div class="stat"><span>${h(k)}</span><b>${cell(v)}</b></div>`).join('')}</div>${note}</section>`;
    }
    const body = s.rows.length ? s.rows.map((row) => `<tr>${row.map((v, i) => (i ? `<td class="num">${cell(v)}</td>` : `<th scope="row">${cell(v)}</th>`)).join('')}</tr>`).join('')
      : `<tr><td colspan="${s.cols.length}" class="muted">Za toto obdobie nie sú žiadne údaje.</td></tr>`;
    return `<section class="report-section"><h3>${h(s.title)}</h3><div class="table-wrap"><table class="report-table">
      <thead><tr>${s.cols.map((c) => `<th scope="col">${h(c)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>${note}</section>`;
  }).join('');
  const stamp = new Date(r.generatedAt).toLocaleString('sk-SK', { timeZone: 'Europe/Bratislava' });
  return `<article class="report-doc"><header class="report-head"><h2>${h(r.title)}</h2>
    <p class="small">Obec Ruskov · obdobie ${fmtDay(r.from)} – ${fmtDay(r.to)} (${r.days} dní) · vytvorené ${h(stamp)}</p></header>${sections}
    <p class="small muted">Súhrnné údaje bez osobných údajov občanov.</p></article>`;
}
