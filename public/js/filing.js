'use strict';
// Elektronická podateľňa pre občana: nové podanie (s výberom oddelenia alebo „pridelí úrad“) a Moje podania so stavom a doplnením.
const KIND_SK = { created: 'Podanie', taken: 'Prevzaté', assigned: 'Pridelené', moved: 'Posunuté', status: 'Zmena stavu', reply: 'Odpoveď úradu', citizen_reply: 'Vaše doplnenie', note: 'Poznámka' };
const fmtDateTime = (s) => new Date(String(s).replace(' ', 'T') + 'Z').toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

document.addEventListener('DOMContentLoaded', async () => {
  await initCommon();
  const app = $('#filing-app');
  if (!session.user) {
    app.innerHTML = `<section class="panel stack"><h3>Prihláste sa</h3>
      <p>Podateľňa slúži na úradné veci. Podanie môže poslať iba prihlásený používateľ s overeným e-mailom, aby úrad vedel, kto žiada, a mohol vám odpovedať. Konto si založíte za pár minút.</p>
      <p>Na poruchu, neporiadok, nápad alebo pochvalu prihlásenie netreba: <a href="/podnet">podajte podnet</a>, aj anonymne.</p>
      <p><a class="btn btn-primary" href="/prihlasenie">Prihlásiť sa alebo zaregistrovať</a></p></section>`;
    return;
  }
  const { departments } = await api('/api/filings/form');
  app.innerHTML = `<form class="panel stack" id="fl-form" novalidate>
      <h3>Nové podanie</h3>
      <div class="form-error" id="fl-error" role="alert" hidden></div>
      <div class="field"><label for="fl-dept">Kam to podávate</label>
        <select id="fl-dept"><option value="">Neviem – nech to úrad pridelí</option>${departments.map((d) => `<option value="${d.id}">${h(d.name)}</option>`).join('')}</select>
        <p class="hint">Ak si nie ste istí, nechajte prvú možnosť. Úrad podanie pridelí správnemu oddeleniu.</p></div>
      <div class="field"><label for="fl-subject">Predmet</label><input id="fl-subject" maxlength="150" required placeholder="napr. Žiadosť o potvrdenie o trvalom pobyte"></div>
      <div class="field"><label for="fl-body">Text podania</label><textarea id="fl-body" rows="7" maxlength="10000" required></textarea><p class="hint"><span id="fl-count">0</span> / 10000</p></div>
      <div id="fl-files"></div>
      <p class="small muted">Formálne podania s právnym účinkom (napr. správne konanie, dane, stavebné veci) podávajte cez <a href="https://www.slovensko.sk" rel="noopener">slovensko.sk</a> s elektronickým podpisom.</p>
      <div><button class="btn btn-primary">Odoslať podanie</button></div>
    </form>
    <section class="block-sm" id="moje"><h2>Moje podania</h2><div id="fl-list"></div></section>
    <div id="fl-detail"></div>`;
  $('#fl-body').addEventListener('input', (e) => { $('#fl-count').textContent = e.target.value.length; });
  const picker = attachmentPicker($('#fl-files'));
  $('#fl-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#fl-error'); err.hidden = true;
    try {
      if (picker.busy()) throw new Error('Počkajte, kým sa nahrajú všetky prílohy.');
      if (picker.failed()) throw new Error('Niektorú prílohu sa nepodarilo nahrať. Odoberte ju alebo ju nahrajte znova.');
      const { filing } = await api('/api/filings', { method: 'POST', body: { department_id: $('#fl-dept').value || null, subject: $('#fl-subject').value, body: $('#fl-body').value, file_ids: picker.ids() } });
      e.target.reset(); $('#fl-count').textContent = '0'; picker.reset();
      toast(`Podanie ${filing.code} je odoslané. Potvrdenie o prijatí nájdete v konte a v e-maile.`);
      await loadList(); openDetail(filing.code);
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  });
  await loadList();
  const code = decodeURIComponent(location.hash.slice(1));
  if (/^POD-\d{4}-\d{4,}$/.test(code)) openDetail(code);
});

async function loadList() {
  const { filings } = await api('/api/filings/mine');
  $('#fl-list').innerHTML = filings.length ? `<div class="table-wrap"><table><thead><tr><th>Číslo</th><th>Predmet</th><th>Oddelenie</th><th>Stav</th><th>Podané</th></tr></thead><tbody>
    ${filings.map((f) => `<tr><td><a href="#${h(f.code)}" data-code="${h(f.code)}">${h(f.code)}</a></td><td>${h(f.subject)}</td><td>${h(f.department)}</td><td><span class="badge">${h(f.status_label)}</span></td><td>${fmtDate(f.created_at)}</td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty">Zatiaľ ste nič nepodali.</div>';
  $('#fl-list').onclick = (e) => { const a = e.target.closest('[data-code]'); if (a) { e.preventDefault(); history.replaceState(null, '', '#' + a.dataset.code); openDetail(a.dataset.code); } };
}

async function openDetail(code) {
  const box = $('#fl-detail');
  try {
    const { filing: f, events } = await api(`/api/filings/mine/${encodeURIComponent(code)}`);
    const closed = ['vybavene', 'odlozene'].includes(f.status);
    box.innerHTML = `<section class="panel stack block-sm"><div class="section-head"><h3>${h(f.code)}: ${h(f.subject)}</h3><span class="badge">${h(f.status_label)}</span></div>
      <p class="small muted">Oddelenie: ${h(f.department)} · podané ${fmtDateTime(f.created_at)}</p>
      <p><button class="btn btn-ghost btn-sm" type="button" id="fl-receipt">Potvrdenie o prijatí (tlač / uložiť ako PDF)</button></p>
      <p class="pre-wrap">${h(f.body)}</p>
      <h4 class="kicker">Priebeh</h4>
      <ol class="filing-events">${events.map((ev) => `<li><span class="small muted">${fmtDateTime(ev.created_at)} · ${h(KIND_SK[ev.kind] || ev.kind)}${ev.kind === 'citizen_reply' || ev.kind === 'created' ? '' : ' · ' + h(ev.actor_name)}</span>
        <p class="pre-wrap">${h(ev.text)}${ev.detail ? '\n' + h(ev.detail) : ''}</p>${filingFilesList(ev.files)}</li>`).join('')}</ol>
      ${closed ? '<p class="small muted">Podanie je uzavreté. Ak potrebujete niečo ďalšie, pošlite nové podanie.</p>' : `<form class="stack" id="fl-reply"><div class="field"><label for="fl-reply-text">${f.status === 'caka_na_obcana' ? 'Doplniť podanie (úrad čaká na vašu odpoveď)' : 'Doplniť podanie'}</label><textarea id="fl-reply-text" rows="3" maxlength="5000"></textarea></div><div id="fl-reply-files"></div><div><button class="btn btn-primary btn-sm">Odoslať doplnenie</button></div></form>`}
    </section>`;
    $('#fl-receipt').onclick = async () => { try { printFilingReceipt((await api(`/api/filings/mine/${encodeURIComponent(code)}/receipt`)).receipt); } catch (ex) { toast(ex.message, true); } };
    const replyPicker = $('#fl-reply-files') ? attachmentPicker($('#fl-reply-files')) : null;
    $('#fl-reply')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        if (replyPicker.busy()) throw new Error('Počkajte, kým sa nahrajú všetky prílohy.');
        if (replyPicker.failed()) throw new Error('Niektorú prílohu sa nepodarilo nahrať. Odoberte ju alebo ju nahrajte znova.');
        await api(`/api/filings/mine/${encodeURIComponent(code)}/reply`, { method: 'POST', body: { text: $('#fl-reply-text').value, file_ids: replyPicker.ids() } }); toast('Doplnenie je odoslané.'); await loadList(); openDetail(code);
      }
      catch (ex) { toast(ex.message, true); }
    });
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (ex) { box.innerHTML = `<div class="form-error">${h(ex.message)}</div>`; }
}
