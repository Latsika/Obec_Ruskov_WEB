'use strict';
// Záložka „Odpady“: nahratie CSV s váženiami (admin, zamestnanec, starosta, zástupca starostu) a história nahratí.
// Nádoby a poplatky sú v admin-bins.js.
VIEWS.waste = async function () {
  const a = await api('/api/waste/admin');
  const fmtDt = (s) => new Date(s.replace(' ', 'T') + 'Z').toLocaleString('sk-SK');
  main().innerHTML = `<h1>Odpady</h1>
    <p class="muted">Váženia nádob z vývozu. Verejne sa zobrazujú iba súčty za obec na stránke <a href="/odpady">Odpady</a>; občan vidí váženia svojej nádoby.</p>
    <div class="stats">
      <div class="stat"><span>Nádoby</span><b>${fmtNum(a.stats.bins)}</b><span>${fmtNum(a.stats.assigned)} priradených občanom</span></div>
      <div class="stat"><span>Váženia</span><b>${fmtNum(a.stats.weighings)}</b><span>${a.stats.last_date ? 'posledné ' + new Date(a.stats.last_date + 'T12:00:00').toLocaleDateString('sk-SK') : 'zatiaľ žiadne'}</span></div>
    </div>
    <form class="panel stack block-sm" id="wu-form">
      <h3>Nahrať váženia (CSV z Excelu)</h3>
      <p class="small">Stĺpce v prvom riadku: <span class="mono">datum; cislo_nadoby; druh; hmotnost_kg</span>. Excel: <em>Uložiť ako → CSV (oddelené bodkočiarkou)</em>. Dátum <span class="mono">1. 12. 2026</span> alebo <span class="mono">2026-12-01</span>, hmotnosť v kg (aj s desatinnou čiarkou). Druhy: ${a.types.map((t) => h(t.name)).join(', ')}.</p>
      <p class="small">Rovnaká nádoba, deň a druh sa pri opätovnom nahratí prepíše, takže ten istý súbor môžete nahrať aj dvakrát. Nové čísla nádob sa založia samy.</p>
      <div class="field"><label for="wu-file">Súbor CSV (najviac 5 MB)</label><input id="wu-file" type="file" accept=".csv,text/csv" required></div>
      <div class="field"><label class="check"><input type="checkbox" id="wu-dry"> Iba skontrolovať, nič neuložiť</label></div>
      <div class="chips"><button class="btn btn-primary" id="wu-btn">Nahrať</button><a class="btn btn-ghost" href="/files/odpady-vzor.csv" download>Stiahnuť vzor CSV</a></div>
      <div id="wu-result" role="status"></div>
    </form>
    <section class="panel stack block-sm">
      <h3>Príjem údajov priamo od firmy (API)</h3>
      <p class="small">${a.apiEnabled ? '<span class="ok">Zapnutý.</span>' : '<span class="muted">Vypnutý.</span>'} Firma by posielala váženia na <span class="mono">POST /api/waste/ingest</span> s hlavičkou <span class="mono">Authorization: Bearer …</span> a telom <span class="mono">{ "records": [{ "date", "bin", "type", "kg" }] }</span>. Zapína sa nastavením <span class="mono">WASTE_INGEST_TOKEN</span> v .env, keď bude známe, čo firma ponúka.</p>
    </section>
    <section class="panel stack block-sm">
      <h3>História nahratí</h3>
      ${a.imports.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Kedy</th><th>Zdroj</th><th>Súbor</th><th>Kto</th><th>Nové</th><th>Prepísané</th><th>Odmietnuté</th></tr></thead><tbody>
        ${a.imports.map((i) => `<tr><td>${h(fmtDt(i.created_at))}</td><td>${h({ csv: 'CSV', api: 'API firmy', demo: 'ukážka' }[i.source] || i.source)}</td><td>${h(i.filename || '')}</td><td>${h(i.user || '—')}</td><td>${fmtNum(i.rows_new)}</td><td>${fmtNum(i.rows_updated)}</td><td class="${i.rows_rejected ? 'bad' : ''}">${fmtNum(i.rows_rejected)}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">Zatiaľ nič.</div>'}
    </section>
    ${['admin', 'employee'].includes(session.user.role) ? '<p class="small muted">Nádoby, ich veľkosti, priradenie občanom, ceny a zaplatené sumy sú v záložke <a href="#bins">Nádoby a poplatky</a>.</p>' : ''}`;

  $('#wu-form').addEventListener('submit', guard(async () => {
    const file = $('#wu-file').files[0]; if (!file) throw new Error('Vyberte súbor.');
    if (file.size > 5 * 1024 * 1024) throw new Error('Súbor je väčší ako 5 MB.');
    const dry = $('#wu-dry').checked; $('#wu-btn').disabled = true;
    try {
      const r = await api(`/api/waste/import?${new URLSearchParams({ name: file.name, ...(dry ? { dry: '1' } : {}) })}`, { method: 'POST', raw: await file.arrayBuffer(), headers: { 'Content-Type': 'text/csv' } });
      $('#wu-result').innerHTML = `<div class="result-box ${r.rowsRejected ? 'warn' : ''}"><strong>${dry ? 'Kontrola (nič sa neuložilo)' : 'Nahraté'}:</strong> nové ${fmtNum(r.rowsNew)}, prepísané ${fmtNum(r.rowsUpdated)}, odmietnuté ${fmtNum(r.rowsRejected)}${r.newBins ? `, nové nádoby ${fmtNum(r.newBins)}` : ''}.
        ${r.errors.length ? `<ul class="small">${r.errors.map((e) => `<li>riadok ${e.line}: ${h(e.error)}</li>`).join('')}</ul>${r.rowsRejected > r.errors.length ? `<p class="small">… a ďalších ${r.rowsRejected - r.errors.length}.</p>` : ''}` : ''}</div>`;
      toast(dry ? 'Kontrola hotová.' : 'Váženia sú nahraté.');
      if (!dry) setTimeout(() => show('waste'), 2500);
    } finally { $('#wu-btn').disabled = false; }
  }));

};
