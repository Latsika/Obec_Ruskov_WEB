'use strict';
document.addEventListener('DOMContentLoaded', async () => {
  await initCommon();
  const u = session.user;
  if (!u) { location.replace('/prihlasenie'); return; }
  if (session.restricted) { location.replace('/zabezpecenie'); return; }
  $('#hello').textContent = `Dobrý deň, ${u.name.split(' ')[0]}`;
  $('#who').textContent = `${u.email} · rola: ${{ admin: 'administrátor', editor: 'redaktor', employee: 'zamestnanec', mayor: 'starosta', deputy: 'poslanec', citizen: 'občan' }[u.role]}`;
  if (u.role !== 'citizen') { const a = document.createElement('a'); a.href = homeFor(u); a.className = 'btn btn-primary btn-sm'; a.textContent = ['mayor', 'deputy'].includes(u.role) ? 'Prejsť do Zastupiteľstva' : 'Prejsť do administrácie'; $('#who').after(a); }

  loadBookings(); initPush(); loadNotifications(); initMailPreference();
  if (u.role === 'citizen') initProfile();
  setInterval(() => { if (!document.hidden) { loadBookings(); loadNotifications(); } }, 60_000);
  const { documents } = await api('/api/documents');
  const docs = documents.filter((d) => d.visibility === 'citizens');
  $('#citizen-docs').innerHTML = docs.length ? docs.map((d) => `<article class="doc"><div class="type">${h(d.filename.split('.').pop().toUpperCase())}</div><div><h3>${h(d.title)}</h3><div class="meta"><span>${fmtDate(d.published_at)}</span><span>${fmtBytes(d.size)}</span></div></div><a class="btn btn-ghost btn-sm" href="/api/documents/${h(d.id)}/download">Stiahnuť</a></article>`).join('') : '<div class="empty">Zatiaľ žiadne.</div>';

  $('#delete').onclick = () => $('#del-dialog').showModal();
  $('#del-cancel').onclick = () => $('#del-dialog').close();
  $('#del-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/account/delete', { method: 'POST', body: { password: $('#del-pw').value } }); location.href = '/?zrusene'; }
    catch (ex) { toast(ex.message, true); }
  });
});

// ---------- Moje údaje: typ konta, meno, adresa v obci, firemné údaje
const PROFILE_TYPES = { person: 'Občan', business_fo: 'Podnikateľ – fyzická osoba', business_po: 'Firma – právnická osoba' };
const PROFILE_INPUTS = { account_type: 'p-type', first_name: 'p-first', last_name: 'p-last', name_suffix: 'p-suffix', house_no: 'p-house', street: 'p-street',
  company_name: 'p-company', ico: 'p-ico', dic: 'p-dic', ic_dph: 'p-icdph', seat: 'p-seat' };
async function initProfile() {
  $('#udaje').hidden = false;
  let namesakeConfirmed = false;
  const applyType = () => { $$('#profile-form [data-ptype]').forEach((el) => { el.hidden = !el.dataset.ptype.split(' ').includes($('#p-type').value); }); };
  const show = async () => {
    const { profile: p, complete } = await api('/api/account/profile');
    const row = (label, value) => (value ? `<li><span class="muted small">${label}:</span> ${h(value)}</li>` : '');
    $('#profile-view').innerHTML = (complete ? '' : '<div class="result-box warn">Doplňte svoje údaje. Pomôžu obecnému úradu spárovať vaše konto s nádobami na odpad.</div>')
      + `<ul class="block-sm">${row('Typ konta', PROFILE_TYPES[p.account_type])}${row('Obchodné meno', p.company_name)}${row('IČO', p.ico)}${row('DIČ', p.dic)}${row('IČ DPH', p.ic_dph)}${row('Sídlo', p.seat)}
        ${row('Meno', [p.first_name, p.last_name, p.name_suffix].filter(Boolean).join(' '))}${row('Adresa', p.house_no ? `Ruskov ${p.house_no}${p.street ? ', ' + p.street : ''}` : '')}</ul>`;
    for (const [k, id] of Object.entries(PROFILE_INPUTS)) $('#' + id).value = p[k] || (k === 'account_type' ? 'person' : '');
    applyType();
  };
  $('#p-type').addEventListener('change', applyType);
  ['p-first', 'p-last', 'p-house', 'p-suffix'].forEach((id) => $('#' + id).addEventListener('change', () => { namesakeConfirmed = false; }));
  $('#profile-edit').onclick = () => { $('#profile-form').hidden = false; $('#profile-edit').hidden = true; };
  $('#profile-cancel').onclick = () => { $('#profile-form').hidden = true; $('#profile-edit').hidden = false; show(); };
  $('#profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(Object.entries(PROFILE_INPUTS).map(([k, id]) => [k, $('#' + id).value.trim()]));
    body.name_suffix = body.name_suffix || null; body.namesake_confirmed = namesakeConfirmed;
    try {
      await api('/api/account/profile', { method: 'PUT', body });
      toast('Údaje sú uložené.'); $('#profile-form').hidden = true; $('#profile-edit').hidden = false; namesakeConfirmed = false; show();
    } catch (ex) {
      if (ex.code === 'namesake') { namesakeConfirmed = true; toast(ex.message + ' Kliknite znova na Uložiť.', true); return; }
      toast(ex.message, true);
    }
  });
  await show();
}

const STATUS = { booked: 'Objednané', done: 'Vybavené', cancelled: 'Zrušené', no_show: 'Neprišli ste' };
async function loadBookings() {
  const { bookings, now } = await api('/api/bookings/mine');
  const upcoming = bookings.filter((b) => b.status === 'booked' && b.date >= now.date).reverse();
  const past = bookings.filter((b) => !upcoming.includes(b));
  const card = (b, isPast) => `<article class="booking-card ${isPast ? 'past' : ''}">
    <div class="when"><small>${h(fmtDay(b.date, { month: 'short' }))}</small><b>${+b.date.slice(8)}</b><small>${h(b.start)}</small></div>
    <div><strong>${h(b.service)}</strong>${b.qty_enabled ? ` <small>(${b.quantity} × ${h(b.qty_label)})</small>` : ''} <span class="status ${b.status}">${STATUS[b.status]}</span><br>
      <small class="muted">${h(fmtDay(b.date))} ${h(b.start)}–${h(b.end)} · ${h(b.employee || '')} · ${h(b.department)} · kód <span class="mono">${h(b.code)}</span></small>
      ${b.cancel_reason && b.status === 'cancelled' ? `<br><small class="muted">${h(b.cancel_reason)}</small>` : ''}
      ${!isPast && b.arrived && !b.left ? '<br><span class="status booked">Práve vás vybavujú</span>' : ''}
      ${!isPast && b.delay > 0 ? `<div class="delay-note">${I.clock}<span>Vybavovanie mešká. Odhadovaný začiatok <strong>~${h(b.est_start)}</strong> (+${b.delay} min) – stačí prísť neskôr.</span></div>` : ''}</div>
    <div class="actions">${isPast ? '' : `<button class="btn btn-ghost btn-sm" data-ics="${b.id}">${I.calendar}Do kalendára</button><button class="btn btn-danger btn-sm" data-cancel="${b.id}">Zrušiť</button>`}</div></article>`;
  $('#my-bookings').innerHTML = (upcoming.length ? upcoming.map((b) => card(b, false)).join('') : '<div class="empty">Nemáte žiadne naplánované termíny. <a href="/objednat">Objednajte sa</a> – zaberie to minútu.</div>')
    + (past.length ? `<details><summary class="small muted">História (${past.length})</summary><div class="stack block-sm">${past.map((b) => card(b, true)).join('')}</div></details>` : '');
  $('#my-bookings').onclick = async (e) => {
    const ic = e.target.closest('[data-ics]'); if (ic) { downloadIcs(bookings.find((b) => b.id === +ic.dataset.ics)); return; }
    const c = e.target.closest('[data-cancel]'); if (!c || !confirm('Naozaj zrušiť tento termín?')) return;
    try { await api(`/api/bookings/${c.dataset.cancel}/cancel`, { method: 'POST', body: {} }); toast('Termín bol zrušený.'); loadBookings(); } catch (ex) { toast(ex.message, true); }
  };
}

async function initPush() {
  const state = $('#push-state'), on = $('#push-on'), off = $('#push-off'), test = $('#push-test'), hint = $('#push-hint');
  const refresh = async () => {
    const sub = await Push.current().catch(() => null);
    state.textContent = sub ? 'zapnuté' : 'vypnuté'; state.className = 'badge ' + (sub ? '' : 'soon');
    on.hidden = !!sub; off.hidden = !sub; test.hidden = !sub;
    if (!Push.supported()) hint.textContent = Push.isIos() && !Push.standalone() ? 'iPhone/iPad: upozornenia fungujú po pridaní webu na plochu (Zdieľať → Pridať na plochu).' : 'Tento prehliadač upozornenia nepodporuje – zmeny uvidíte tu v účte.';
  };
  on.onclick = async () => { try { await Push.enable(); toast('Upozornenia sú zapnuté.'); } catch (e) { toast(e.message, true); } refresh(); };
  off.onclick = async () => { await Push.disable(); toast('Upozornenia vypnuté.'); refresh(); };
  test.onclick = async () => {
    try { const r = await api('/api/push/test', { method: 'POST' }); toast(r.sent ? 'Skúšobné upozornenie odoslané.' : 'Nepodarilo sa doručiť – server nemusí mať prístup na internet.', !r.sent); loadNotifications(); }
    catch (e) { toast(e.message, true); }
  };
  refresh();
}
async function loadNotifications() {
  const { notifications, unread } = await api('/api/notifications');
  $('#notif-list').innerHTML = notifications.length ? `<h4 class="kicker">Posledné správy${unread ? ` · ${unread} nové` : ''}</h4>` + notifications.slice(0, 6).map((n) =>
    `<div class="notif ${n.read_at ? '' : 'unread'}"><strong>${h(n.title)}</strong><p>${h(n.body)}</p><small class="muted">${new Date(n.created_at.replace(' ', 'T') + 'Z').toLocaleString('sk-SK')}</small></div>`).join('') : '';
  if (unread && location.hash === '#terminy') api('/api/notifications/read', { method: 'POST' }).catch(() => {});
}

async function initMailPreference() {
  const box = $('#mail-info');
  box.checked = (await api('/api/account/mail-preferences')).mail_info;
  box.onchange = async () => {
    try { await api('/api/account/mail-preferences', { method: 'PUT', body: { mail_info: box.checked } }); toast(box.checked ? 'Odber informácií z úradu je zapnutý.' : 'Odber informácií z úradu je vypnutý.'); }
    catch (e) { box.checked = !box.checked; toast(e.message, true); }
  };
}
