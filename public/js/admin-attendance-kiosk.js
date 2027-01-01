'use strict';
// Záložka „Dochádzka“, etapa B: kiosk na úrade.
// Zamestnanec: PIN, „Môj kód na kiosk“ (QR sa mení každých 30 s), vlastné záznamy a žiadosť o doplnenie.
// Starosta, zástupca starostu, poverené osoby a admin: kto je na úrade, záznamy zamestnanca, doplnené záznamy.
// Admin: kiosky (registrácia tabletu), zrušenie PIN, tlačená karta (výnimka), doba uchovávania záznamov.
const ATT_KINDS = { in: 'Príchod', out: 'Odchod', trip_out: 'Služobný odchod', trip_in: 'Návrat zo služobného odchodu' };
const ATT_STATUS = { requested: 'žiadosť zamestnanca', pending: 'čaká na schválenie', approved: 'schválené', rejected: 'zamietnuté' };
const attWorked = (m) => `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
const attKindOptions = (sel = '') => Object.entries(ATT_KINDS).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${h(v)}</option>`).join('');
const attThisMonth = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Bratislava' }).slice(0, 7);
let attQrTimer = null;
// Testing on a PC: Chrome on Windows cannot read QR codes with the camera, so on localhost the code can be copied
// and pasted into the kiosk's manual entry. Never shown on the public site.
const ATT_LOCAL_TEST = ['localhost', '127.0.0.1'].includes(location.hostname);

/** Table of a month: one row per day with records. */
function attDaysTable(m) {
  if (!m.days.length) return '<p class="muted">V tomto mesiaci nie sú žiadne záznamy.</p>';
  return `<div class="table-wrap"><table><thead><tr><th>Deň</th><th>Záznamy</th><th>Odpracované</th></tr></thead><tbody>
    ${m.days.map((d) => `<tr><td>${attDate(d.date)}</td>
      <td>${d.events.map((e) => `${h(e.label)} ${e.time}${e.source === 'correction' ? ' <span class="badge soon" title="Doplnený záznam">doplnené</span>' : ''}${e.offline ? ' <span class="badge" title="Zapísané na kiosku bez spojenia so serverom, odoslané neskôr">bez siete</span>' : ''}`).join(' · ')}
        ${d.state ? '' : ' <span class="badge soon">nesedí</span>'}</td><td>${attWorked(d.worked)}</td></tr>`).join('')}
    <tr><td colspan="2"><strong>Spolu</strong> <span class="small muted">(obed podľa rozvrhu sa odpočítava, služobný odchod sa započítava)</span></td><td><strong>${attWorked(m.worked)}</strong></td></tr>
  </tbody></table></div>`;
}

const attCorrectionLine = (c) => `${h(c.label)} ${attDate(c.date)} ${c.time}`;

// ---------------------------------------------------------------- zamestnanec
async function attKioskMine(box, month = attThisMonth()) {
  const fresh = box.cloneNode(false); box.replaceWith(fresh); box = fresh;
  const r = await api(`/api/attendance/my-records?month=${month}`);
  const t = r.today;
  box.innerHTML = `
    <h2 class="block-sm">Kiosk na úrade</h2>
    ${r.pin_locked ? '<p class="form-error">PIN je dočasne zablokovaný pre opakované chybné zadanie. Skúste to o 15 minút.</p>' : ''}
    ${r.pin_set ? `<p class="muted">Pri príchode a odchode otvorte „Môj kód na kiosk“, podržte mobil pred tabletom a zadajte PIN.</p>
      <div class="chips"><button class="btn btn-primary btn-sm" type="button" id="att-qr-show">Môj kód na kiosk</button>
      <button class="btn btn-ghost btn-sm" type="button" id="att-pin-change">Zmeniť PIN</button></div>`
    : '<p class="result-box small">Na zaznamenanie príchodu a odchodu si najprv nastavte PIN (4 až 6 číslic).</p>'}
    <div id="att-qr"></div>
    <div id="att-pin-box">${r.pin_set ? '' : attPinForm()}</div>
    <div class="stats block-sm">
      <div class="stat"><span>Dnes</span><b>${h(t.state_label)}</b><span>${t.events.map((e) => `${h(e.label)} ${e.time}`).join(' · ') || 'bez záznamu'}</span></div>
      <div class="stat"><span>Dnes odpracované</span><b>${attWorked(t.worked)}</b><span></span></div>
    </div>
    <div class="section-head block-sm"><h2>Moje záznamy</h2>
      <label class="small">Mesiac <input type="month" id="att-my-month" value="${h(r.month)}"></label></div>
    ${attDaysTable(r)}
    <h3 class="block-sm">Chýba záznam?</h3>
    <p class="small muted">Napríklad ste zabudli mobil. Žiadosť vybaví starosta, zástupca starostu alebo poverená osoba; o výsledku vám dáme vedieť.</p>
    <form class="stack" id="att-req-form" novalidate><div class="form-grid">
      <div class="field"><label for="att-req-date">Dátum</label><input type="date" id="att-req-date" required></div>
      <div class="field"><label for="att-req-time">Čas</label><input type="time" id="att-req-time" required></div>
      <div class="field"><label for="att-req-kind">Záznam</label><select id="att-req-kind">${attKindOptions()}</select></div>
      <div class="field"><label for="att-req-reason">Dôvod</label><input id="att-req-reason" maxlength="300" required placeholder="napr. zabudnutý mobil"></div></div>
      <div><button class="btn btn-primary btn-sm">Poslať žiadosť</button></div></form>
    ${r.requests.length ? `<ul class="small block-sm">${r.requests.map((c) => `<li>${attCorrectionLine(c)} – <strong>${ATT_STATUS[c.status]}</strong>${c.decision_note ? `: ${h(c.decision_note)}` : ''}</li>`).join('')}</ul>` : ''}`;

  const again = (m = month) => attKioskMine(box, m);
  $('#att-my-month').onchange = guard(() => again($('#att-my-month').value || attThisMonth()));
  $('#att-req-form').onsubmit = guard(async () => {
    await api('/api/attendance/requests', { method: 'POST', body: { date: $('#att-req-date').value, time: $('#att-req-time').value, kind: $('#att-req-kind').value, reason: $('#att-req-reason').value } });
    toast('Žiadosť je odoslaná.'); again();
  });
  if (r.pin_set) {
    $('#att-qr-show').onclick = guard(() => attShowQr($('#att-qr')));
    $('#att-pin-change').onclick = () => { $('#att-pin-box').innerHTML = attPinForm(); attPinWire(again); };
  } else attPinWire(again);
}

const attPinForm = () => `<form class="panel stack block-sm" id="att-pin-form" novalidate><h3>PIN na kiosk</h3>
  <p class="small muted">4 až 6 číslic, nie rovnaké číslice ani postupnosť (1234). PIN nikomu neoznamujte. Po 5 chybných pokusoch sa na 15 minút zablokuje.</p>
  <div class="form-grid">
    <div class="field"><label for="att-pin1">Nový PIN</label><input id="att-pin1" type="password" inputmode="numeric" autocomplete="off" maxlength="6" required></div>
    <div class="field"><label for="att-pin2">Zopakujte PIN</label><input id="att-pin2" type="password" inputmode="numeric" autocomplete="off" maxlength="6" required></div>
    <div class="field"><label for="att-pin-pass">Heslo do portálu</label><input id="att-pin-pass" type="password" autocomplete="current-password" required></div></div>
  <div><button class="btn btn-primary btn-sm">Uložiť PIN</button></div></form>`;
function attPinWire(done) {
  $('#att-pin-form').onsubmit = guard(async () => {
    await api('/api/attendance/pin', { method: 'PUT', body: { pin: $('#att-pin1').value, pin2: $('#att-pin2').value, password: $('#att-pin-pass').value } });
    toast('PIN je uložený.'); done();
  });
}

/** Shows the rotating code and refreshes it while it is on the screen. */
async function attShowQr(box) {
  clearTimeout(attQrTimer);
  const load = async () => {
    if (!document.body.contains(box)) return; // the view was left
    try {
      const c = await api('/api/attendance/my-code');
      box.innerHTML = `<div class="panel stack block-sm att-qr-panel"><div class="att-qr">${c.svg}</div>
        <p class="small muted">Kód platí ${c.expires_in} s a dá sa použiť raz, potom sa sám obnoví. Na kiosku zadáte PIN.</p>
        <div class="chips">${ATT_LOCAL_TEST ? '<button class="btn btn-ghost btn-sm" type="button" id="att-qr-copy">Kopírovať kód (test)</button>' : ''}
        <button class="btn btn-ghost btn-sm" type="button" id="att-qr-hide">Skryť kód</button></div></div>`;
      $('#att-qr-hide').onclick = () => { clearTimeout(attQrTimer); box.innerHTML = ''; };
      if (ATT_LOCAL_TEST) $('#att-qr-copy').onclick = guard(async () => { await navigator.clipboard.writeText(c.payload); toast('Kód je skopírovaný. Na tablete ho vložte do „Zadať kód ručne“.'); });
      attQrTimer = setTimeout(load, Math.max(1, c.expires_in) * 1000 + 300);
    } catch (e) { box.innerHTML = `<p class="form-error">${h(e.message)}</p>`; }
  };
  await load();
}

// ---------------------------------------------------------------- vedenie, poverené osoby, admin
async function attLead(box) {
  const fresh = box.cloneNode(false); box.replaceWith(fresh); box = fresh;
  const [p, c] = await Promise.all([api('/api/attendance/presence'), api('/api/attendance/corrections')]);
  const act = (x) => {
    const b = [];
    if (x.status === 'requested' && c.can_correct) b.push(`<button class="btn btn-primary btn-sm" type="button" data-fill="${x.id}">Zapísať</button>`);
    if (x.status === 'pending' && c.can_approve) b.push(`<button class="btn btn-primary btn-sm" type="button" data-approve="${x.id}">Schváliť</button>`);
    if ((x.status === 'requested' && c.can_correct) || (x.status === 'pending' && c.can_approve)) b.push(`<button class="btn btn-ghost btn-sm" type="button" data-reject="${x.id}">Zamietnuť</button>`);
    return b.join(' ');
  };
  box.innerHTML = `
    <h2 class="block-sm">Kto je teraz na úrade</h2>
    <div class="table-wrap"><table><thead><tr><th>Meno</th><th>Stav</th><th>Od</th><th>Dnes odpracované</th><th></th></tr></thead><tbody>
      ${p.people.map((x) => `<tr><td>${h(x.name)}</td><td>${x.state === 'present' ? '<span class="badge ok">v práci</span>' : x.state === 'trip' ? '<span class="badge lock">služobne mimo</span>' : x.state ? h(x.state_label) : '<span class="badge soon">nesedí</span>'}</td>
        <td>${x.since || '—'}</td><td>${attWorked(x.worked)}</td><td><button class="btn btn-ghost btn-sm" type="button" data-records="${x.id}">Záznamy</button></td></tr>`).join('') || '<tr><td colspan="5" class="empty">Žiadni zamestnanci.</td></tr>'}
    </tbody></table></div>
    <div id="att-rec"></div>

    <h2 class="block-sm">Doplnené záznamy</h2>
    <p class="small muted">Chýbajúci príchod alebo odchod dopĺňa starosta, zástupca starostu alebo poverená osoba s dôvodom. Záznam od poverenej osoby schvaľuje starosta alebo zástupca. Všetko sa zapisuje do nemenného registra dochádzky a zamestnanec dostane upozornenie.</p>
    <div class="table-wrap"><table><thead><tr><th>Zamestnanec</th><th>Záznam</th><th>Dôvod</th><th>Stav</th><th></th></tr></thead><tbody>
      ${c.open.map((x) => `<tr><td>${h(x.name)}</td><td>${attCorrectionLine(x)}</td><td>${h(x.reason)}</td>
        <td>${ATT_STATUS[x.status]}${x.entered_by ? `<br><span class="small muted">zapísal(a) ${h(x.entered_by)}</span>` : ''}</td><td>${act(x)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">Nič nečaká na vybavenie.</td></tr>'}
    </tbody></table></div>
    ${c.done.length ? `<details class="block-sm"><summary>Vybavené za posledných 30 dní (${c.done.length})</summary><ul class="small">
      ${c.done.map((x) => `<li>${h(x.name)}: ${attCorrectionLine(x)} – ${ATT_STATUS[x.status]} (${h(x.decided_by || '—')})${x.decision_note ? `: ${h(x.decision_note)}` : ''}</li>`).join('')}</ul></details>` : ''}
    ${c.can_correct ? `<form class="panel stack block-sm" id="att-cor-form" novalidate><h3 id="att-cor-title">Doplniť záznam</h3>
      <input type="hidden" id="att-cor-req">
      <div class="form-grid">
        <div class="field"><label for="att-cor-user">Zamestnanec</label><select id="att-cor-user"><option value="">Vyberte</option>${p.people.map((x) => `<option value="${x.id}">${h(x.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="att-cor-date">Dátum</label><input type="date" id="att-cor-date" required></div>
        <div class="field"><label for="att-cor-time">Čas</label><input type="time" id="att-cor-time" required></div>
        <div class="field"><label for="att-cor-kind">Záznam</label><select id="att-cor-kind">${attKindOptions()}</select></div>
        <div class="field"><label for="att-cor-reason">Dôvod, prečo zapisuje iná osoba</label><input id="att-cor-reason" maxlength="300" required></div></div>
      <p class="small muted">${c.can_approve ? 'Váš záznam platí hneď.' : 'Váš záznam schváli starosta alebo zástupca starostu.'} Doplniť sa dá najviac 31 dní dozadu.</p>
      <div class="chips"><button class="btn btn-primary btn-sm">Uložiť záznam</button><button class="btn btn-ghost btn-sm" type="button" id="att-cor-clear">Vyčistiť</button></div></form>` : ''}`;

  const reload = () => attLead(box);
  if (c.can_correct) {
    const clear = () => { $('#att-cor-req').value = ''; $('#att-cor-user').disabled = false; $('#att-cor-title').textContent = 'Doplniť záznam'; $('#att-cor-form').reset(); };
    $('#att-cor-clear').onclick = clear;
    $('#att-cor-form').onsubmit = guard(async () => {
      const req = $('#att-cor-req').value;
      await api('/api/attendance/corrections', { method: 'POST', body: { request_id: req || undefined, user_id: $('#att-cor-user').value, date: $('#att-cor-date').value, time: $('#att-cor-time').value, kind: $('#att-cor-kind').value, reason: $('#att-cor-reason').value } });
      toast(c.can_approve ? 'Záznam je doplnený.' : 'Záznam čaká na schválenie.'); reload();
    });
  }
  box.addEventListener('click', guard(async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.records) attRecords($('#att-rec'), Number(t.dataset.records), attThisMonth());
    else if (t.dataset.fill) {
      const x = c.open.find((y) => y.id === Number(t.dataset.fill));
      $('#att-cor-req').value = x.id; $('#att-cor-user').value = x.user_id; $('#att-cor-user').disabled = true;
      $('#att-cor-date').value = x.date; $('#att-cor-time').value = x.time; $('#att-cor-kind').value = x.kind; $('#att-cor-reason').value = x.reason;
      $('#att-cor-title').textContent = `Žiadosť: ${x.name}`;
      $('#att-cor-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (t.dataset.approve && confirm('Schváliť tento záznam? Zapíše sa do dochádzky.')) {
      await api(`/api/attendance/corrections/${t.dataset.approve}/decide`, { method: 'POST', body: { approve: true } });
      toast('Záznam je schválený.'); reload();
    } else if (t.dataset.reject) {
      const note = prompt('Dôvod zamietnutia (zamestnanec ho uvidí):');
      if (!note) return;
      await api(`/api/attendance/corrections/${t.dataset.reject}/decide`, { method: 'POST', body: { approve: false, note } });
      toast('Zamietnuté.'); reload();
    }
  }));
}

async function attRecords(box, userId, month) {
  const fresh = box.cloneNode(false); box.replaceWith(fresh); box = fresh;
  const r = await api(`/api/attendance/records/${userId}?month=${month}`);
  box.innerHTML = `<div class="panel stack block-sm"><div class="section-head"><h3>${h(r.employee.name)}</h3>
      <div class="chips"><label class="small">Mesiac <input type="month" id="att-rec-month" value="${h(r.month)}"></label>
      <button class="btn btn-ghost btn-sm" type="button" id="att-rec-close">Zavrieť</button></div></div>
    ${attDaysTable(r)}</div>`;
  $('#att-rec-close').onclick = () => { box.innerHTML = ''; };
  $('#att-rec-month').onchange = guard(() => attRecords(box, userId, $('#att-rec-month').value || attThisMonth()));
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------------------------------------------------------------- admin: kiosky, PIN, karty, uchovávanie
async function attKiosks(box) {
  const fresh = box.cloneNode(false); box.replaceWith(fresh); box = fresh;
  const k = await api('/api/attendance/kiosks');
  const seen = (ts) => (ts ? filingTimeLike(ts.replace(' ', 'T') + 'Z') : '—');
  box.innerHTML = `
    <h2 class="block-sm">Kiosky</h2>
    <p class="small muted">Tablet s Androidom a Chrome: otvorte na ňom adresu <strong>/kiosk</strong>, zadajte registračný kód (platí 15 minút) a povoľte kameru. Kiosk nefotí, iba číta QR kód.</p>
    <div class="table-wrap"><table><thead><tr><th>Názov</th><th>Stav</th><th>Naposledy aktívny</th><th></th></tr></thead><tbody>
      ${k.kiosks.map((x) => `<tr><td>${h(x.name)}</td><td>${x.blocked ? '<span class="badge soon">zablokovaný</span>' : x.paired ? '<span class="badge ok">zaregistrovaný</span>' : 'čaká na kód'}</td><td>${seen(x.last_seen_at)}</td>
        <td><button class="btn btn-ghost btn-sm" type="button" data-kcode="${x.id}">Nový kód</button> ${x.blocked ? '' : `<button class="btn btn-ghost btn-sm" type="button" data-kblock="${x.id}">Zablokovať</button>`}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Zatiaľ žiadny kiosk.</td></tr>'}
    </tbody></table></div>
    <div id="att-kcode"></div>
    <form class="form-grid block-sm" id="att-kiosk-form"><div class="field"><label for="att-kiosk-name">Názov nového kiosku</label><input id="att-kiosk-name" maxlength="60" placeholder="napr. Vstup na úrad" required></div>
      <div class="field"><label>&nbsp;</label><button class="btn btn-primary btn-sm">Vytvoriť kiosk</button></div></form>

    <h3 class="block-sm">PIN a tlačené karty</h3>
    <p class="small muted">Tlačená karta s pevným kódom je výnimka pre zamestnanca bez vhodného mobilu. Aj s kartou sa zadáva PIN. Stratenú kartu zrušte.</p>
    <div class="table-wrap"><table><thead><tr><th>Zamestnanec</th><th>PIN</th><th>Karta</th><th></th></tr></thead><tbody>
      ${k.people.map((x) => `<tr><td>${h(x.name)}</td><td>${x.pin_locked ? '<span class="badge soon">zablokovaný</span>' : x.pin_set ? 'nastavený' : '<span class="muted">nenastavený</span>'}</td><td>${x.card ? 'vydaná' : '—'}</td>
        <td>${x.pin_set ? `<button class="btn btn-ghost btn-sm" type="button" data-pinreset="${x.id}">Zrušiť PIN</button> ` : ''}<button class="btn btn-ghost btn-sm" type="button" data-card="${x.id}">${x.card ? 'Nová karta' : 'Vydať kartu'}</button>${x.card ? ` <button class="btn btn-ghost btn-sm" type="button" data-cardoff="${x.id}">Zrušiť kartu</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Žiadni zamestnanci.</td></tr>'}
    </tbody></table></div>
    <div id="att-card"></div>

    <h3 class="block-sm">Doba uchovávania záznamov</h3>
    <p class="small muted">Záznamy príchodov a odchodov sa uchovávajú najmenej ${k.retention.min} rokov po skončení roka (záznamy o pracovnom čase, premlčanie mzdových nárokov), najviac ${k.retention.max} rokov. Potom sa automaticky zmažú. Nastavenie potvrdí zodpovedná osoba (DPO).</p>
    <form class="form-grid" id="att-ret-form"><div class="field"><label for="att-ret-years">Počet rokov</label><input type="number" id="att-ret-years" min="${k.retention.min}" max="${k.retention.max}" value="${k.retention_years}" required></div>
      <div class="field"><label>&nbsp;</label><button class="btn btn-primary btn-sm">Uložiť</button></div></form>`;

  const reload = () => attKiosks(box);
  const showCode = (r, name) => {
    $('#att-kcode').innerHTML = `<p class="result-box block-sm">Registračný kód${name ? ` pre kiosk ${h(name)}` : ''}: <strong class="mono">${h(r.code)}</strong> (platí ${r.valid_minutes} minút). Zadajte ho na tablete na adrese /kiosk.</p>`;
  };
  $('#att-kiosk-form').onsubmit = guard(async () => {
    const name = $('#att-kiosk-name').value;
    const r = await api('/api/attendance/kiosks', { method: 'POST', body: { name } });
    await reload(); showCode(r, name);
  });
  $('#att-ret-form').onsubmit = guard(async () => {
    const r = await api('/api/attendance/retention', { method: 'PUT', body: { years: Number($('#att-ret-years').value) } });
    toast(`Uložené: ${r.retention_years} rokov.${r.removed ? ` Zmazaných starých záznamov: ${r.removed}.` : ''}`);
  });
  box.addEventListener('click', guard(async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.kcode && confirm('Vydať nový registračný kód? Tablet, ktorý je teraz zaregistrovaný, prestane fungovať.')) {
      const r = await api(`/api/attendance/kiosks/${t.dataset.kcode}/code`, { method: 'POST' });
      await reload(); showCode(r);
    } else if (t.dataset.kblock && confirm('Zablokovať tento kiosk? Prestane prijímať záznamy.')) {
      await api(`/api/attendance/kiosks/${t.dataset.kblock}/block`, { method: 'POST' }); toast('Kiosk je zablokovaný.'); reload();
    } else if (t.dataset.pinreset && confirm('Zrušiť PIN? Zamestnanec si musí nastaviť nový.')) {
      await api(`/api/attendance/pin/${t.dataset.pinreset}`, { method: 'DELETE' }); toast('PIN je zrušený.'); reload();
    } else if (t.dataset.cardoff && confirm('Zrušiť kartu? Prestane platiť.')) {
      await api(`/api/attendance/cards/${t.dataset.cardoff}`, { method: 'DELETE' }); toast('Karta je zrušená.'); reload();
    } else if (t.dataset.card && confirm('Vydať tlačenú kartu? Predchádzajúca karta prestane platiť.')) {
      const r = await api(`/api/attendance/cards/${t.dataset.card}`, { method: 'POST' });
      await reload();
      const url = URL.createObjectURL(new Blob([r.svg], { type: 'image/svg+xml' }));
      $('#att-card').innerHTML = `<div class="panel stack block-sm att-qr-panel"><h4>Karta na kiosk: ${h(r.name)}</h4><div class="att-qr">${r.svg}</div>
        <p class="small muted">Stiahnite obrázok a vytlačte ho. Kód sa už znova nezobrazí; pri strate vydajte novú kartu.</p>
        <a class="btn btn-primary btn-sm" href="${url}" download="karta-kiosk.svg">Stiahnuť obrázok</a></div>`;
    }
  }));
}
