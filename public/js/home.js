'use strict';
const COLORS = ['var(--green)', 'var(--gold)', 'var(--blue)', '#9a5bb5'];
const state = { category: '', q: '', year: '' };
let showAll = false;

document.addEventListener('DOMContentLoaded', async () => {
  $$('[data-icon]').forEach((el) => { el.innerHTML = I[el.dataset.icon] || ''; });
  $('#hero-search-ico').innerHTML = I.search;
  await initCommon();
  initDocs(); loadDepartments(); loadStats(); loadCameras(); initTraffic(); loadNews(); loadToday();
});

// ---------- Dnes v obci ----------
async function loadToday() {
  $('#today-date').textContent = new Date().toLocaleDateString('sk-SK', { weekday: 'long', day: 'numeric', month: 'long' });
  try {
    const s = await api('/api/settings'); const d = new Date().getDay();
    $('#today-hours').textContent = s.office_hours[d] ? s.office_hours[d] : 'Dnes zatvorené';
  } catch {}
}

// ---------- Dokumenty ----------
async function initDocs() {
  const s = await api('/api/settings');
  const cats = $('#doc-cats');
  cats.innerHTML = ['', ...s.categories].map((c) => `<button class="chip" data-cat="${h(c)}" aria-pressed="${c === ''}">${h(c || 'Všetko')}</button>`).join('');
  cats.addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) setCategory(b.dataset.cat); });
  const y = new Date().getFullYear();
  $('#doc-year').innerHTML += [y, y - 1, y - 2, y - 3].map((v) => `<option>${v}</option>`).join('');
  $('#doc-year').onchange = (e) => { state.year = e.target.value; loadDocs(); };
  let t; $('#doc-q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value.trim(); loadDocs(); }, 200); });
  $$('.service[data-cat]').forEach((a) => a.addEventListener('click', () => setCategory(a.dataset.cat)));
  $$('.hero .chip').forEach((c) => c.addEventListener('click', () => { setCategory(c.dataset.q); $('#dokumenty').scrollIntoView(); }));
  $('#hero-search').addEventListener('submit', (e) => { e.preventDefault(); openPalette($('#hero-q').value); });
  loadDocs();
}
function setCategory(c) {
  state.category = c; showAll = false;
  $$('#doc-cats .chip').forEach((b) => b.setAttribute('aria-pressed', b.dataset.cat === c));
  loadDocs();
}
async function loadDocs() {
  const p = new URLSearchParams(Object.entries(state).filter(([, v]) => v));
  const list = $('#doc-list');
  try {
    const { documents } = await api('/api/documents?' + p);
    $('#doc-count').textContent = `${documents.length} ${documents.length === 1 ? 'dokument' : documents.length < 5 && documents.length ? 'dokumenty' : 'dokumentov'}`;
    const shown = showAll ? documents : documents.slice(0, 8);
    list.innerHTML = shown.length ? shown.map((d) => `
      <article class="doc">
        <div class="type" aria-hidden="true">${h(d.filename.split('.').pop().toUpperCase())}</div>
        <div><h3>${h(d.title)}</h3>
          <div class="meta"><span>${h(d.category)}</span><span>${fmtDate(d.published_at)}</span><span>${fmtBytes(d.size)}</span>
            ${d.amount_eur != null ? `<span><strong>${fmtEur(d.amount_eur)}</strong></span>` : ''}
            ${d.counterparty ? `<span>${h(d.counterparty)}</span>` : ''}
            ${d.visibility === 'citizens' ? '<span class="badge lock">Len pre občanov</span>' : ''}
            <span class="hash mono" title="SHA-256: ${h(d.sha256)}">#${h(d.sha256.slice(0, 10))}</span></div>
          ${d.description ? `<p class="small muted">${h(d.description)}</p>` : ''}</div>
        <a class="btn btn-ghost btn-sm" href="/api/documents/${h(d.id)}/download" download>Stiahnuť</a>
      </article>`).join('') + (documents.length > shown.length ? `<div class="more-row"><button class="btn btn-ghost" id="more-docs">Zobraziť všetkých ${documents.length}</button></div>` : '') : '<div class="empty">Pre zvolený filter sme nenašli žiadne dokumenty.</div>';
    $('#more-docs')?.addEventListener('click', () => { showAll = true; loadDocs(); });
  } catch (e) { list.innerHTML = `<div class="empty">${h(e.message)}</div>`; }
}

// ---------- Transparentnosť ----------
function countUp(el, to, fmt = fmtNum) {
  const start = performance.now(); const dur = 900;
  const step = (t) => { const k = Math.min((t - start) / dur, 1); el.textContent = fmt(Math.round(to * (1 - Math.pow(1 - k, 3)))); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
async function loadStats() {
  const s = await api('/api/stats');
  const io = new IntersectionObserver((entries) => entries.forEach((en) => {
    if (!en.isIntersecting) return; io.disconnect();
    countUp($('#st-total'), s.total); countUp($('#st-contracts'), s.byCategory['Zmluvy'] || 0);
    countUp($('#st-invoices'), (s.byCategory['Faktúry'] || 0) + (s.byCategory['Objednávky'] || 0)); countUp($('#st-citizens'), s.citizens);
    const max = Math.max(1, ...Object.values(s.sumsThisYear));
    $$('.bar-fill').forEach((b) => { b.style.width = (b.dataset.v / max * 100) + '%'; });
  }), { threshold: .3 });
  io.observe($('#transparentnost'));
  const sums = Object.entries(s.sumsThisYear);
  $('#spend-bars').innerHTML = sums.length ? sums.map(([k, v]) => `<div class="bar-row"><span>${h(k)}</span><div class="bar-track"><div class="bar-fill" data-v="${v}"></div></div><span class="v">${fmtEur(v)}</span></div>`).join('')
    : '<p class="muted small">Zatiaľ bez zverejnených súm.</p>';
  if (s.lastDocument) $('#today-doc').textContent = s.lastDocument.title;
  const { documents } = await api('/api/documents?limit=40');
  $('#ledger').innerHTML = documents.filter((d) => d.amount_eur != null).slice(0, 6).map((d) =>
    `<tr><td><a href="/api/documents/${h(d.id)}/download">${h(d.title)}</a><br><small class="muted">${fmtDate(d.published_at)}</small></td><td>${h(d.counterparty || '—')}</td><td class="num">${fmtEur(d.amount_eur)}</td></tr>`).join('');
}

// ---------- Kamery ----------
async function loadCameras() {
  const { cameras } = await api('/api/cameras');
  const box = $('#cams');
  box.innerHTML = cameras.map((c) => `<button class="cam" data-id="${c.id}" data-name="${h(c.name)}" aria-label="Zväčšiť kameru ${h(c.name)}">
      <img src="/api/cameras/${c.id}/snapshot?t=${Date.now()}" alt="Záber z kamery ${h(c.name)}" loading="lazy">
      <span class="live"><i></i>LIVE</span>${c.counts_traffic ? '<span class="badge tag">Počíta dopravu</span>' : ''}
      <span class="cam-label"><b>${h(c.name)}</b>${h(c.location)}</span></button>`).join('') || '<div class="empty">Žiadne verejné kamery.</div>';
  const dlg = $('#cam-dialog'); let timer;
  box.addEventListener('click', (e) => {
    const b = e.target.closest('.cam'); if (!b) return;
    $('#cam-title').textContent = b.dataset.name;
    const refresh = () => { $('#cam-img').src = `/api/cameras/${b.dataset.id}/snapshot?t=${Date.now()}`; };
    $('#cam-img').alt = 'Záber z kamery ' + b.dataset.name; refresh(); timer = setInterval(refresh, 1000); dlg.showModal();
  });
  dlg.addEventListener('close', () => clearInterval(timer));
  $('#cam-close').onclick = () => dlg.close();
  setInterval(() => { if (document.hidden) return; $$('.cam img', box).forEach((img) => { img.src = img.src.replace(/t=\d+/, 't=' + Date.now()); }); }, 5000);
}

// ---------- Doprava ----------
function initTraffic() {
  $$('#doprava .seg button').forEach((b) => b.addEventListener('click', () => {
    $$('#doprava .seg button').forEach((x) => x.setAttribute('aria-pressed', x === b)); loadTraffic(+b.dataset.days);
  }));
  loadTraffic(7);
}
async function loadTraffic(days) {
  const data = await api('/api/traffic?days=' + days);
  const entries = [...new Set(data.daily.map((r) => r.entry))];
  const dayKeys = [...new Set(data.daily.map((r) => r.day))].sort();
  const val = (e, d) => { const r = data.daily.find((x) => x.entry === e && x.day === d); return r ? r.cars + r.trucks : 0; };
  // Skladaný stĺpcový graf (SVG, bez knižníc)
  const svg = $('#traffic-chart'); const W = 720, H = 300, P = { l: 44, r: 10, t: 14, b: 28 };
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const totals = dayKeys.map((d) => entries.reduce((s, e) => s + val(e, d), 0));
  const max = Math.ceil(Math.max(1, ...totals) / 500) * 500;
  const bw = (W - P.l - P.r) / dayKeys.length; const y = (v) => H - P.b - v / max * (H - P.t - P.b);
  let out = '';
  for (let i = 0; i <= 4; i++) { const v = max / 4 * i; out += `<line class="grid" x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}"/><text x="${P.l - 8}" y="${y(v) + 4}" text-anchor="end">${fmtNum(v)}</text>`; }
  dayKeys.forEach((d, i) => {
    let acc = 0; const x = P.l + i * bw + bw * .18; const w = bw * .64;
    entries.forEach((e, k) => { const v = val(e, d); out += `<rect x="${x}" y="${y(acc + v)}" width="${w}" height="${Math.max(0, y(acc) - y(acc + v))}" rx="2" fill="${COLORS[k % 4]}" data-tip="${h(e)} · ${new Date(d).toLocaleDateString('sk-SK')}: ${fmtNum(v)}"/>`; acc += v; });
    if (dayKeys.length <= 10 || i % Math.ceil(dayKeys.length / 10) === 0) out += `<text x="${x + w / 2}" y="${H - 8}" text-anchor="middle">${new Date(d).toLocaleDateString('sk-SK', { day: 'numeric', month: 'numeric' })}</text>`;
  });
  svg.innerHTML = out;
  $('#traffic-legend').innerHTML = entries.map((e, k) => `<span><i data-c="${k}"></i>${h(e)}</span>`).join('');
  $$('#traffic-legend i').forEach((i) => { i.style.background = COLORS[i.dataset.c % 4]; });
  const tip = $('#tooltip');
  svg.onmousemove = (ev) => { const r = ev.target.closest('rect'); if (!r) { tip.style.opacity = 0; return; } tip.textContent = r.dataset.tip; tip.style.left = ev.clientX + 12 + 'px'; tip.style.top = ev.clientY - 30 + 'px'; tip.style.opacity = 1; };
  svg.onmouseleave = () => { tip.style.opacity = 0; };
  $('#traffic-entries').innerHTML = entries.map((e) => {
    const rows = data.daily.filter((r) => r.entry === e); const cars = rows.reduce((s, r) => s + r.cars, 0); const trucks = rows.reduce((s, r) => s + r.trucks, 0);
    return `<div class="entry"><div><strong>${h(e)}</strong><br><small class="muted">z toho nákladné ${fmtNum(trucks)}</small></div><b>${fmtNum(cars + trucks)}</b></div>`;
  }).join('');
  // Dnešný priebeh pre kartu „Dnes v obci“
  const t = data.today; const sum = t.reduce((s, r) => s + r.v, 0);
  $('#today-traffic').textContent = fmtNum(sum);
  const m = Math.max(1, ...t.map((r) => r.v));
  const pts = Array.from({ length: 24 }, (_, i) => { const r = t.find((x) => x.h === i); return r ? `${i * 10},${42 - r.v / m * 38}` : null; }).filter(Boolean).join(' ');
  $('#today-spark').innerHTML = `<polyline points="${pts}" fill="none" stroke="var(--green)" stroke-width="2" stroke-linejoin="round"/>`;
}

// ---------- Aktuality ----------
async function loadNews() {
  const { news } = await api('/api/news');
  $('#news').innerHTML = news.map((n) => `<article><span class="badge">${h(n.tag)}</span> <time datetime="${h(n.published_at)}">${fmtDate(n.published_at)}</time><h3>${h(n.title)}</h3><p>${h(n.body)}</p></article>`).join('');
}

// ---------- Oddelenia úradu ----------
async function loadDepartments() {
  const { departments } = await api('/api/departments');
  const contacts = await api('/api/contacts').then((r) => r.contacts).catch(() => []); // kontakty sú doplnok – ich chyba nezablokuje oddelenia
  const tabs = $('#dept-tabs'); const panel = $('#dept-panel');
  const contactsOf = (d) => {
    const list = contacts.filter((c) => c.departments.some((x) => x.id === d.id));
    return list.length ? `<h4 class="kicker">Kontakty</h4><div class="dept-contacts">${list.map((c) => contactCard(c)).join('')}</div><p class="small"><a href="/kontakty">Všetky kontakty na úrad →</a></p>` : '';
  };
  const show = (slug, scroll = false) => {
    const d = departments.find((x) => x.slug === slug) || departments[0];
    $$('.dept-tab', tabs).forEach((t) => t.setAttribute('aria-selected', t.dataset.slug === d.slug));
    const staffName = (id) => d.staff.find((s) => s.id === id)?.name || '';
    panel.innerHTML = `<div class="dept-panel">
      <div class="panel"><h3>${h(d.name)}</h3><p class="muted">${h(d.description)}</p>
        <ul class="agenda">${d.agenda.map((a) => `<li>${I.check}<span>${h(a)}</span></li>`).join('')}</ul>
        ${contactsOf(d)}
        <h4 class="kicker">Kto vás obslúži (objednanie termínu)</h4>
        <div class="people">${d.staff.map((p) => `<a class="person" href="/objednat?employee=${p.id}">${avatar(p)}<span><strong>${h(p.name)}</strong><small>${h(p.title || '')}</small></span></a>`).join('') || '<span class="muted small">Zatiaľ bez priradených zamestnancov.</span>'}</div>
        ${d.doc_category ? `<p class="small"><a href="#dokumenty" data-cat-link="${h(d.doc_category)}">Súvisiace dokumenty a tlačivá →</a></p>` : ''}
      </div>
      <div class="panel"><h3>Objednajte sa</h3><p class="small muted">Kliknite na službu a vyberte si termín.</p>
        <div class="svc-list">${d.services.map((s) => `<a class="svc-row" href="/objednat?service=${s.id}"><span><strong>${h(s.name)}</strong><small>${h(s.staff.map(staffName).join(', '))}${s.price_note ? ' · ' + h(s.price_note) : ''}</small></span><span class="dur">${I.clock}${s.duration_min} min</span></a>`).join('') || '<div class="empty">Služby pripravujeme.</div>'}</div>
        <p><a class="btn btn-primary" href="/objednat?dept=${h(d.slug)}">Všetky termíny oddelenia</a></p>
      </div></div>`;
    $('[data-cat-link]', panel)?.addEventListener('click', (e) => setCategory(e.currentTarget.dataset.catLink));
    if (scroll) $('#oddelenia').scrollIntoView();
  };
  tabs.innerHTML = departments.map((d) => `<button class="dept-tab" role="tab" data-slug="${h(d.slug)}">${I[d.icon] || I.doc}${h(d.name)}</button>`).join('');
  tabs.addEventListener('click', (e) => { const b = e.target.closest('.dept-tab'); if (b) { show(b.dataset.slug); history.replaceState(null, '', '#' + b.dataset.slug); } });
  const fromHash = () => { const slug = location.hash.slice(1); if (departments.some((d) => d.slug === slug)) show(slug, true); };
  show(departments[0]?.slug); fromHash();
  addEventListener('hashchange', fromHash);
}
