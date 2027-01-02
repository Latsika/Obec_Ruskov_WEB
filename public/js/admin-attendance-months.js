'use strict';
// Záložka „Dochádzka“, etapa D: mesačný výkaz, nadčasy, chýbajúci čas, uzávierka, preplatenie (lib/attendance-months.js).
// Zamestnanec vidí a potvrdzuje svoj mesiac; starosta a zástupca schvaľujú, vracajú a otvárajú; poverené osoby
// rozhodujú o nadčasoch a vysvetľujú chýbajúci čas; mzdová agenda preplatí nadčas a exportuje CSV.
const MONTH_NAMES = ['január', 'február', 'marec', 'apríl', 'máj', 'jún', 'júl', 'august', 'september', 'október', 'november', 'december'];
const monthLabel = (m) => `${MONTH_NAMES[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
const monthShift = (m, n) => { const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const prevMonth = () => monthShift(new Date().toISOString().slice(0, 7), -1);
const monthBadge = (r) => `<span class="badge ${r.status === 'approved' ? '' : r.status === 'confirmed' ? 'lock' : 'soon'}">${h(r.status_label)}</span>`;
const eurStr = (cents) => (cents / 100).toLocaleString('sk-SK', { minimumFractionDigits: 2 }) + ' €';

/** Prints one element (the browser offers Save as PDF), reusing the print rules of the reports. */
function attPrint(el) {
  const other = document.getElementById('report-out'); if (other && other !== el) other.removeAttribute('id');
  const oldId = el.id; el.id = 'report-out';
  document.body.classList.add('printing-report');
  addEventListener('afterprint', () => { document.body.classList.remove('printing-report'); el.id = oldId; }, { once: true });
  window.print();
}

/** Report of one month: totals, what blocks the closing, kinds of time and the days. Actions only where allowed. */
function monthReportHtml(r, opt = {}) {
  const s = r.summary;
  const act = (d) => {
    const b = [];
    if (opt.decide && d.overtime && (d.overtime.approved == null || d.overtime.stale)) b.push(`<button class="btn btn-primary btn-sm" type="button" data-ot="${d.date}">${d.overtime.candidate ? 'Nadčas' : 'Zrušiť rozhodnutie'}</button>`);
    else if (opt.decide && d.overtime && r.status === 'open') b.push(`<button class="btn btn-ghost btn-sm" type="button" data-ot="${d.date}">Zmeniť</button>`);
    if (opt.explain && d.missing && !d.missing.note) b.push(`<button class="btn btn-ghost btn-sm" type="button" data-miss="${d.date}">Vysvetliť</button>`);
    return b.join(' ');
  };
  const otCell = (d) => {
    if (!d.overtime) return '';
    if (d.overtime.stale && !d.overtime.candidate) return '<span class="badge soon">nesedí</span>';
    if (d.overtime.approved == null) return `<span class="badge soon">${attHours(d.overtime.candidate)} čaká</span>`;
    return `${attHours(d.overtime.approved)}${d.overtime.approved < d.overtime.candidate ? ` <span class="small muted">z ${attHours(d.overtime.candidate)}</span>` : ''}${d.overtime.note ? `<br><span class="small muted">${h(d.overtime.note)}</span>` : ''}`;
  };
  const rows = r.days.filter((d) => d.plan || d.worked || d.items.length || d.events.length).map((d) => `<tr${d.invalid ? ' class="row-warn"' : ''}>
    <td>${attDate(d.date)} <span class="small muted">${ATT_DAYS[d.weekday].slice(0, 2)}</span>${d.holiday ? `<br><span class="small muted">${h(d.holiday)}</span>` : ''}</td>
    <td>${d.plan ? attHours(d.plan) : '—'}</td>
    <td class="small">${d.events.map((e) => `${h((e.reason && (ATT_REASON_SHORT[e.reason] || e.label)) || ATT_KIND_SHORT[e.kind] || e.kind)} ${h(e.time)}`).join('<br>') || '—'}${d.invalid ? '<br><span class="badge soon">nesedí</span>' : ''}</td>
    <td>${d.worked ? attHours(d.worked) : '—'}</td>
    <td class="small">${d.items.map((i) => `${h(i.label)} ${attHours(i.minutes)}`).join('<br>') || '—'}</td>
    <td>${otCell(d)}</td>
    <td>${d.missing ? `${attHours(d.missing.minutes)}${d.missing.note ? `<br><span class="small muted">${h(d.missing.note)}</span>` : ' <span class="badge soon">vysvetliť</span>'}` : ''}</td>
    <td class="small">${d.meal === 'listky' ? 'lístok' : d.meal === 'prispevok' ? 'príspevok' : ''}</td>
    ${opt.decide || opt.explain ? `<td>${act(d)}</td>` : ''}</tr>`).join('');
  return `<h3>${h(r.name)} – ${monthLabel(r.month)} ${monthBadge(r)}</h3>
    ${r.confirmed_for ? `<p class="small"><span class="badge lock">potvrdené za zamestnanca</span> ${h(r.confirmed_for.by)}: ${h(r.confirmed_for.note)}</p>` : ''}
    ${r.approved_by ? `<p class="small muted">Schválil(a) ${h(r.approved_by)}.</p>` : ''}${r.note ? `<p class="small muted">Poznámka k vráteniu alebo otvoreniu: ${h(r.note)}</p>` : ''}
    <div class="stats block-sm">
      <div class="stat"><span>Fond pracovného času</span><b>${attHours(s.fund)}</b><span>${s.week_mismatch ? `rozvrh ${attHours(s.schedule_week_minutes)} týždenne, úväzok ${attHours(s.weekly_minutes)}` : 'podľa rozvrhu, bez sviatkov'}</span></div>
      <div class="stat"><span>Odpracované</span><b>${attHours(s.worked)}</b><span>rozdiel ${s.difference >= 0 ? '+' : '−'}${attHours(Math.abs(s.difference))}</span></div>
      <div class="stat"><span>Nadčas</span><b>${attHours(s.overtime_approved)}</b><span>${s.overtime_pending ? `čaká ${attHours(s.overtime_pending)} · ` : ''}zostatok ${attHours(s.overtime_balance)}</span></div>
      <div class="stat"><span>Stravné</span><b>${s.meals.listky + s.meals.prispevok} d.</b><span>${mealText(s.meals)}</span></div>
      <div class="stat"><span>Dovolenka</span><b>${String(s.vacation_days).replace('.', ',')} d.</b><span>${s.vacation_left == null ? 'nárok nezadaný' : `zostáva ${String(s.vacation_left).replace('.', ',')} d. v roku`}</span></div>
    </div>
    ${s.week_mismatch ? '<p class="result-box warn small block-sm">Rozvrh zamestnanca sa nezhoduje s týždenným úväzkom. Fond je podľa rozvrhu – skontrolujte nastavenia.</p>' : ''}
    ${r.blockers.length ? `<div class="result-box warn small block-sm"><strong>Pred uzavretím treba vyriešiť:</strong><ul>${r.blockers.map((b) => `<li>${h(b.text)}</li>`).join('')}</ul></div>` : ''}
    ${r.overtime_old?.length ? `<div class="result-box warn small block-sm"><strong>Nadčas starší ako 4 mesiace bez vyrovnania:</strong> ${r.overtime_old.map((o) => `${monthLabel(o.month)} ${o.hours} h`).join(', ')}. Dohodnite náhradné voľno alebo preplatenie (§ 121 Zákonníka práce).</div>` : ''}
    <h4 class="block-sm">Druhy času</h4>
    <p class="small">${r.kinds.map((k) => `${h(k.kind)}: ${k.days ? `${String(k.days).replace('.', ',')} d. / ` : ''}${h(k.hours)} h`).join(' · ') || '—'}</p>
    ${r.payouts?.length ? `<p class="small">Preplatený nadčas: ${r.payouts.map((p) => `${h(p.hours)} h${p.note ? ` (${h(p.note)})` : ''}`).join(', ')}</p>` : ''}
    <div class="table-wrap block-sm"><table><thead><tr><th>Deň</th><th>Plán</th><th>Kiosk</th><th>Odpracované</th><th>Druh času</th><th>Nadčas</th><th>Chýba</th><th>Stravné</th>${opt.decide || opt.explain ? '<th></th>' : ''}</tr></thead>
      <tbody>${rows || '<tr><td colspan="9" class="empty">V tomto mesiaci nič.</td></tr>'}</tbody></table></div>`;
}
/** "lístky 20 · príspevok 1 · 154,35 €"; without a rate the amount is not shown. */
function mealText(m) {
  const parts = [m.listky ? `lístky ${m.listky}` : '', m.prispevok ? `príspevok ${m.prispevok}` : ''].filter(Boolean);
  if (!parts.length) return 'žiadne';
  return `${parts.join(' · ')} · ${m.cents ? eurStr(m.cents) : 'sadzba nezadaná'}`;
}
const ATT_KIND_SHORT = { in: 'príchod', out: 'odchod', trip_out: 'služobne von', trip_in: 'návrat' };
const ATT_REASON_SHORT = { doctor: 'k lekárovi', ocr: 'OČR', other: 'osobný odchod' };

function monthNav(m) {
  return `<div class="chips"><button class="btn btn-ghost btn-sm" type="button" data-month="${monthShift(m, -1)}" aria-label="Predchádzajúci mesiac">‹</button>
    <strong>${monthLabel(m)}</strong><button class="btn btn-ghost btn-sm" type="button" data-month="${monthShift(m, 1)}" aria-label="Nasledujúci mesiac">›</button></div>`;
}

// ------------------------------------------------------------------ the employee's own month
let ATT_MY_MONTH = null;
async function attMonthMine(box) {
  const fresh = box.cloneNode(false); box.replaceWith(fresh); box = fresh;
  const m = ATT_MY_MONTH || prevMonth();
  const { report: r } = await api(`/api/attendance/months/mine?month=${m}`);
  box.innerHTML = `<h2 class="block-sm">Môj mesačný výkaz</h2>
    <p class="small muted">Po skončení mesiaca výkaz skontrolujte a potvrďte. Schvaľuje ho starosta alebo zástupca starostu; potom je mesiac uzavretý a zmeniť ho možno až po jeho znovuotvorení.</p>
    ${monthNav(m)}<div class="block-sm" id="att-my-month">${monthReportHtml(r)}</div>
    <div class="chips block-sm">${r.status === 'open' ? `<button class="btn btn-primary btn-sm" type="button" id="att-confirm" ${r.blockers.length ? 'disabled' : ''}>Potvrdiť mesiac</button>` : ''}
      <button class="btn btn-ghost btn-sm" type="button" id="att-my-print">Tlačiť / uložiť ako PDF</button></div>`;
  box.addEventListener('click', guard(async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.month) { ATT_MY_MONTH = t.dataset.month; attMonthMine(box); }
    else if (t.id === 'att-my-print') attPrint($('#att-my-month', box));
    else if (t.id === 'att-confirm' && confirm(`Potvrdiť výkaz za ${monthLabel(m)}? Potom ho už sami nezmeníte.`)) {
      await api('/api/attendance/months/mine/confirm', { method: 'POST', body: { month: m } }); toast('Mesiac je potvrdený a čaká na schválenie.'); attMonthMine(box);
    }
  }));
}

// ------------------------------------------------------------------ everyone (leadership, delegated persons, admin)
let ATT_MONTH = null;
async function attMonths(box) {
  const fresh = box.cloneNode(false); box.replaceWith(fresh); box = fresh;
  const m = ATT_MONTH || prevMonth();
  const o = await api(`/api/attendance/months?month=${m}`);
  const old = o.people.filter((p) => p.overtime_old.length);
  box.innerHTML = `<h2 class="block-sm">Mesačné výkazy</h2>
    <p class="small muted">Zamestnanec potvrdí mesiac, starosta alebo zástupca ho schváli. O nadčase rozhoduje starosta, zástupca alebo poverená osoba; chýbajúci čas vysvetľuje osoba so schvaľovaním. Všetko ide do nemenného registra dochádzky.</p>
    ${o.can_set_start ? `<form class="inline block-sm" id="att-start" novalidate><div class="field"><label for="att-start-date">Dochádzka sa eviduje od</label><input type="date" id="att-start-date" value="${h(o.start_date)}" required></div><button class="btn btn-ghost btn-sm">Uložiť</button></form>` : `<p class="small muted">Dochádzka sa eviduje od ${attDate(o.start_date)}.</p>`}
    ${monthNav(m)}
    ${old.length ? `<div class="result-box warn small block-sm"><strong>Nadčas starší ako 4 mesiace bez vyrovnania:</strong> ${old.map((p) => `${h(p.name)} (${p.overtime_old.map((x) => `${monthLabel(x.month)} ${x.hours} h`).join(', ')})`).join('; ')}</div>` : ''}
    <div class="table-wrap block-sm" id="att-months-table"><table><thead><tr><th>Zamestnanec</th><th>Stav</th><th>Fond</th><th>Odpracované</th><th>Nadčas</th><th>Stravné</th><th>Na vyriešenie</th><th></th></tr></thead><tbody>
      ${o.people.map((p) => `<tr><td>${h(p.name)}</td><td>${monthBadge(p)}</td><td>${attHours(p.summary.fund)}</td><td>${attHours(p.summary.worked)}</td>
        <td>${attHours(p.summary.overtime_approved)}${p.summary.overtime_pending ? ` <span class="badge soon">čaká ${attHours(p.summary.overtime_pending)}</span>` : ''}</td>
        <td>${p.summary.meals.listky + p.summary.meals.prispevok} d.</td><td>${p.blockers ? `<span class="badge soon">${p.blockers}</span>` : '—'}</td>
        <td><button class="btn btn-ghost btn-sm" type="button" data-detail="${p.user_id}">Detail</button></td></tr>`).join('') || '<tr><td colspan="8" class="empty">Žiadni zamestnanci.</td></tr>'}
    </tbody></table></div>
    <div class="chips block-sm"><a class="btn btn-ghost btn-sm" href="/api/attendance/months/export?month=${m}&type=summary" download>CSV – súhrn</a>
      <a class="btn btn-ghost btn-sm" href="/api/attendance/months/export?month=${m}&type=days" download>CSV – po dňoch</a>
      <button class="btn btn-ghost btn-sm" type="button" id="att-sum-print">Tlačiť súhrn úradu</button></div>
    <div id="att-month-detail"></div>`;
  $('#att-start', box)?.addEventListener('submit', guard(async () => {
    await api('/api/attendance/start-date', { method: 'PUT', body: { date: $('#att-start-date', box).value } }); toast('Uložené. Dni pred týmto dátumom sa do výkazov nepočítajú.'); attMonths(box);
  }));
  box.addEventListener('click', guard(async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.month) { ATT_MONTH = t.dataset.month; attMonths(box); }
    else if (t.dataset.detail) attMonthDetail($('#att-month-detail', box), Number(t.dataset.detail), m, () => attMonths(box));
    else if (t.id === 'att-sum-print') attPrint($('#att-months-table', box));
  }));
}

/** Detail of one employee's month with the decisions the user may take. */
async function attMonthDetail(host, userId, month, refreshList) {
  const fresh = host.cloneNode(false); host.replaceWith(fresh); host = fresh;
  const d = await api(`/api/attendance/months/${userId}/${month}`);
  const r = d.report; const open = r.status === 'open';
  host.innerHTML = `<div class="panel block-sm"><div id="att-detail-print">${monthReportHtml(r, { decide: d.can_decide && open, explain: d.can_explain && open })}</div>
    <div class="chips block-sm">
      ${d.can_confirm_for && open ? '<button class="btn btn-ghost btn-sm" type="button" data-act="confirm">Potvrdiť za zamestnanca</button>' : ''}
      ${d.can_approve && r.status === 'confirmed' ? '<button class="btn btn-primary btn-sm" type="button" data-act="approve">Schváliť mesiac</button><button class="btn btn-ghost btn-sm" type="button" data-act="return">Vrátiť zamestnancovi</button>' : ''}
      ${d.can_approve && r.status !== 'open' ? '<button class="btn btn-ghost btn-sm" type="button" data-act="reopen">Znova otvoriť</button>' : ''}
      <button class="btn btn-ghost btn-sm" type="button" data-act="print">Tlačiť / uložiť ako PDF</button></div>
    ${d.can_payout && open ? `<form class="inline block-sm" id="att-payout" novalidate><div class="field"><label for="att-pay-hours">Preplatiť nadčas (h)</label><input id="att-pay-hours" inputmode="decimal" size="5" required></div>
      <div class="field"><label for="att-pay-note">Poznámka</label><input id="att-pay-note" maxlength="300"></div><button class="btn btn-primary btn-sm">Preplatiť vo výplate za ${monthLabel(month)}</button></form>
      <p class="small muted">Zostatok nadčasov: ${attHours(r.summary.overtime_balance)}. Preplatenie sa odpočíta od najstaršieho nadčasu.</p>` : ''}</div>`;
  const reload = async () => { await attMonthDetail(host, userId, month, refreshList); refreshList && refreshList(); };
  $('#att-payout', host)?.addEventListener('submit', guard(async () => {
    await api('/api/attendance/payouts', { method: 'POST', body: { user_id: userId, month, hours: $('#att-pay-hours', host).value, note: $('#att-pay-note', host).value } });
    toast('Preplatenie je zapísané.'); reload();
  }));
  host.addEventListener('click', guard(async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.ot) {
      const day = r.days.find((x) => x.date === t.dataset.ot);
      const cand = day.overtime.candidate;
      if (!cand) { if (!confirm('Čas dňa sa zmenil a rozhodnutie o nadčase už nesedí. Zrušiť ho?')) return;
        await api(`/api/attendance/overtime/${userId}/${day.date}`, { method: 'POST', body: {} }); toast('Rozhodnutie je zrušené.'); return reload(); }
      const ans = prompt(`Nadčas ${attDate(day.date)}: koľko hodín schváliť? (0 až ${String(cand / 60).replace('.', ',')}; 0 = zamietnuť)`, String(cand / 60).replace('.', ','));
      if (ans === null) return;
      const minutes = Math.round(Number(ans.replace(',', '.')) * 60);
      let note = '';
      if (minutes < cand) { note = prompt('Dôvod (zamestnanec ho uvidí):'); if (note === null) return; }
      await api(`/api/attendance/overtime/${userId}/${day.date}`, { method: 'POST', body: { minutes, note } }); toast('Rozhodnutie je uložené.'); reload();
    } else if (t.dataset.miss) {
      const note = prompt(`Chýbajúci čas ${attDate(t.dataset.miss)}: prečo chýba? (napr. dohodnutý skorší odchod). Ak išlo o neprítomnosť alebo zabudnutý záznam, doplňte radšej ten.`);
      if (note === null) return;
      await api(`/api/attendance/shortfalls/${userId}/${t.dataset.miss}`, { method: 'POST', body: { note } }); toast('Vysvetlenie je uložené.'); reload();
    } else if (t.dataset.act === 'print') attPrint($('#att-detail-print', host));
    else if (t.dataset.act === 'confirm') {
      const note = prompt('Prečo potvrdzujete mesiac za zamestnanca? (napr. PN od 3. 11.; zamestnanec dostane upozornenie)');
      if (note === null) return;
      await api(`/api/attendance/months/${userId}/${month}/confirm`, { method: 'POST', body: { note } }); toast('Mesiac je potvrdený za zamestnanca.'); reload();
    }
    else if (t.dataset.act === 'approve' && confirm('Schváliť mesiac? Výkaz sa uzamkne.')) {
      await api(`/api/attendance/months/${userId}/${month}/approve`, { method: 'POST' }); toast('Mesiac je schválený.'); reload();
    } else if (t.dataset.act === 'return' || t.dataset.act === 'reopen') {
      const note = prompt(t.dataset.act === 'return' ? 'Prečo výkaz vraciate? (zamestnanec to uvidí)' : 'Prečo mesiac znova otvárate? (zapíše sa do registra)');
      if (note === null) return;
      await api(`/api/attendance/months/${userId}/${month}/${t.dataset.act}`, { method: 'POST', body: { note } }); toast('Mesiac je otvorený.'); reload();
    }
  }));
  host.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
