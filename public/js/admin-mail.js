'use strict';
// Záložka „Poslať mail“: e-mail všetkým kontám s odberom (občania, zamestnanci, poslanci, starosta, admin). Odosielateľ vidí iba mená a počty, nikdy e-mailové adresy.
const MAIL = { filter: { q: '', service: '', from: '', to: '' }, total: 0, people: [], limit: 200, excluded: new Set(), timer: null };

VIEWS.mail = async function () {
  const meta = await api('/api/mail/meta');
  MAIL.excluded = new Set();
  main().innerHTML = `<h1>Poslať mail</h1>
    <p class="muted">E-mail dostanú všetci s kontom a overenou adresou, ktorí si odber informácií z úradu nevypli – občania, zamestnanci, poslanci aj starosta. Môžete si ho poslať aj sami sebe. Každý dostane samostatnú správu s odkazom na odhlásenie a kópiu uvidí aj v konte. E-mailové adresy adresátov sa vám nezobrazia.</p>
    <section class="panel stack block-sm">
      <h3>1. Adresáti</h3>
      <div class="form-grid">
        <div class="field"><label for="ml-q">Meno</label><input id="ml-q" type="search" maxlength="100" placeholder="Všetci"></div>
        <div class="field"><label for="ml-service">S rezerváciou na službu</label><select id="ml-service"><option value="">— ktorákoľvek alebo žiadna —</option>${meta.services.map((s) => `<option value="${s.id}">${h(s.department)}: ${h(s.name)}</option>`).join('')}</select></div>
        <div class="field"><label for="ml-from">Termín od</label><input id="ml-from" type="date" disabled></div>
        <div class="field"><label for="ml-to">Termín do</label><input id="ml-to" type="date" disabled></div>
      </div>
      <p class="hint">Dátumy platia iba spolu s vybranou službou.</p>
      <div class="section-head"><strong id="ml-count" role="status">Načítavam…</strong>
        <div class="chips"><button class="btn btn-ghost btn-sm" type="button" id="ml-all">Vybrať všetkých</button><button class="btn btn-ghost btn-sm" type="button" id="ml-none">Zrušiť výber</button></div></div>
      <div class="mail-people" id="ml-people"></div>
      <p class="hint" id="ml-limit" hidden></p>
    </section>
    <form class="panel stack block-sm" id="ml-form">
      <h3>2. Správa</h3>
      <div class="field"><label for="ml-subject">Predmet</label><input id="ml-subject" maxlength="150" required></div>
      <div class="field"><label for="ml-body">Text</label><textarea id="ml-body" rows="9" maxlength="10000" required></textarea>
        <p class="hint">Iba obyčajný text. Na koniec sa automaticky pridá podpis obce a odkaz na odhlásenie. Odpovede prídu na adresu úradu.</p></div>
      <div class="field"><label for="ml-doc">Priložiť odkaz na dokument (nepovinné)</label><select id="ml-doc"><option value="">— bez dokumentu —</option>${meta.documents.map((d) => `<option value="${h(d.id)}">${h(d.title)}${d.category ? ' · ' + h(d.category) : ''}</option>`).join('')}</select></div>
      <div class="chips"><button class="btn btn-ghost" type="button" id="ml-test">Poslať skúšku sebe</button><button class="btn btn-primary" type="submit" id="ml-send">Odoslať</button></div>
    </form>
    <section class="panel stack">
      <h3>Odoslané správy</h3>
      <div id="ml-history"></div>
    </section>`;

  const readFilter = () => ({ q: $('#ml-q').value.trim(), service: $('#ml-service').value, from: $('#ml-service').value ? $('#ml-from').value : '', to: $('#ml-service').value ? $('#ml-to').value : '' });
  const reload = () => { clearTimeout(MAIL.timer); MAIL.timer = setTimeout(guard(loadRecipients), 250); };
  async function loadRecipients() {
    MAIL.filter = readFilter(); MAIL.excluded = new Set();
    const r = await api('/api/mail/recipients?' + new URLSearchParams(MAIL.filter));
    Object.assign(MAIL, { total: r.total, people: r.people, limit: r.limit });
    renderPeople();
  }
  function renderPeople() {
    $('#ml-people').innerHTML = MAIL.people.length
      ? MAIL.people.map((p) => `<label class="check"><input type="checkbox" data-person="${p.id}" ${MAIL.excluded.has(p.id) ? '' : 'checked'}> ${h(p.name)}</label>`).join('')
      : '<div class="empty">Filtru nezodpovedá nikto s odberom.</div>';
    const over = MAIL.total > MAIL.people.length;
    $('#ml-limit').hidden = !over;
    $('#ml-limit').textContent = over ? `Zobrazených je prvých ${MAIL.people.length} z ${MAIL.total}. Ak nikoho neodznačíte, správa pôjde všetkým ${MAIL.total}. Ak niekoho odznačíte, pôjde iba označeným v tomto zozname.` : '';
    updateCount();
  }
  const selectedCount = () => (MAIL.excluded.size ? MAIL.people.length - MAIL.excluded.size : MAIL.total);
  function updateCount() {
    const n = selectedCount();
    $('#ml-count').textContent = `Vybraní adresáti: ${n}${MAIL.total !== n ? ` z ${MAIL.total}` : ''}`;
    $('#ml-send').textContent = n ? `Odoslať (${n})` : 'Odoslať';
  }

  $('#ml-q').addEventListener('input', reload);
  $('#ml-service').addEventListener('change', () => { const on = !!$('#ml-service').value; $('#ml-from').disabled = !on; $('#ml-to').disabled = !on; reload(); });
  $('#ml-from').addEventListener('change', reload); $('#ml-to').addEventListener('change', reload);
  $('#ml-people').addEventListener('change', (e) => {
    const cb = e.target.closest('[data-person]'); if (!cb) return;
    const id = +cb.dataset.person; if (cb.checked) MAIL.excluded.delete(id); else MAIL.excluded.add(id);
    updateCount();
  });
  $('#ml-all').onclick = () => { MAIL.excluded = new Set(); renderPeople(); };
  $('#ml-none').onclick = () => { MAIL.excluded = new Set(MAIL.people.map((p) => p.id)); renderPeople(); };

  const message = () => ({ subject: $('#ml-subject').value.trim(), body: $('#ml-body').value, document_id: $('#ml-doc').value || undefined });
  $('#ml-test').onclick = guard(async () => {
    await api('/api/mail/test', { method: 'POST', body: message() });
    toast(`Skúšobná správa odišla na ${session.user.email}.`);
  });
  $('#ml-form').addEventListener('submit', guard(async () => {
    const n = selectedCount();
    if (!n) throw new Error('Nie sú vybraní žiadni adresáti.');
    if (!confirm(`Odoslať e-mail „${$('#ml-subject').value.trim()}“ ${n} ${n === 1 ? 'adresátovi' : 'adresátom'}? Odoslanie sa nedá vrátiť.`)) return;
    const body = MAIL.excluded.size
      ? { ...message(), user_ids: MAIL.people.filter((p) => !MAIL.excluded.has(p.id)).map((p) => p.id) }
      : { ...message(), all: true, filter: MAIL.filter };
    const r = await api('/api/mail/send', { method: 'POST', body });
    toast(`Správa je zaradená na odoslanie ${r.recipients} adresátom.`);
    $('#ml-form').reset();
    loadHistory();
  }));

  async function loadHistory() {
    const { campaigns } = await api('/api/mail/meta');
    $('#ml-history').innerHTML = campaigns.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Dátum</th><th>Predmet</th><th>Odosielateľ</th><th>Adresáti</th><th>Odoslané</th><th>Neodoslané</th><th>Čaká</th></tr></thead><tbody>
      ${campaigns.map((c) => `<tr><td>${h(new Date(c.created_at.replace(' ', 'T') + 'Z').toLocaleString('sk-SK'))}</td><td>${h(c.subject)}</td><td>${h(c.sender_name)}</td><td>${c.recipients}</td><td class="ok">${c.sent}</td><td class="${c.failed ? 'bad' : ''}">${c.failed}</td><td>${c.waiting}</td></tr>`).join('')}
      </tbody></table></div><p class="hint">„Odoslané“ znamená, že e-mail prijal poštový server. Či ho adresát otvoril, sa zistiť nedá.</p>` : '<div class="empty">Zatiaľ ste neposlali žiadnu správu.</div>';
  }

  await Promise.all([loadRecipients(), loadHistory()]);
};
