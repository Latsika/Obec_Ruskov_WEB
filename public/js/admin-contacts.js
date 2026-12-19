'use strict';
// Záložka „Kontakty“ (iba admin): verejné kontakty na zamestnancov s fotkou.
// Fotka sa pred odoslaním zmenší v prehliadači na 400 × 400 (JPEG) – rýchle načítanie a bez skrytých údajov (napr. GPS z mobilu).
const PHOTO_SIZE = 400;

async function resizePhoto(file) {
  if (!/^image\/(jpeg|png)$/.test(file.type)) throw new Error('Vyberte fotku vo formáte JPG alebo PNG.');
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const side = Math.min(img.width, img.height);
  const canvas = document.createElement('canvas'); canvas.width = PHOTO_SIZE; canvas.height = PHOTO_SIZE;
  canvas.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, PHOTO_SIZE, PHOTO_SIZE); // stredový štvorec
  img.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Fotku sa nepodarilo spracovať.'))), 'image/jpeg', 0.85));
}

VIEWS.contacts = async function () {
  const [{ contacts, departments }, depAdmin] = await Promise.all([api('/api/admin/contacts'), api('/api/admin/departments')]);
  const deptNames = (c) => c.departments.map((d) => d.name).join(', ') || '—';
  main().innerHTML = `<h1>Kontakty</h1>
    <p class="muted">Kontakty na zamestnancov na stránke <a href="/kontakty">Kontakty</a> a pri oddeleniach na úvodnej stránke. Sú nezávislé od prihlasovacích kont. Uvádzajte iba služobný telefón a e-mail.</p>
    <div class="section-head"><strong>${contacts.length} ${contacts.length === 1 ? 'kontakt' : contacts.length >= 2 && contacts.length <= 4 ? 'kontakty' : 'kontaktov'}</strong>
      <button class="btn btn-primary btn-sm" type="button" id="ct-new">Nový kontakt</button></div>
    <div class="table-wrap"><table><thead><tr><th>Fotka</th><th>Meno</th><th>Pozícia</th><th>Oddelenie</th><th>Telefón</th><th>Stav</th><th></th></tr></thead><tbody>
      ${contacts.map((c) => `<tr><td>${c.photo ? `<img class="admin-photo" src="${h(c.photo)}" alt="" width="40" height="40">` : avatar({ id: c.id, name: c.first_name + ' ' + c.last_name })}</td>
        <td>${h(contactName(c))}</td><td>${h(c.position)}</td><td>${h(deptNames(c))}</td><td>${h(c.phone || '—')}</td>
        <td>${c.visible ? 'zobrazený' : '<span class="muted">skrytý</span>'}</td>
        <td><button class="btn btn-ghost btn-sm" type="button" data-edit="${c.id}">Upraviť</button></td></tr>`).join('') || '<tr><td colspan="7" class="empty">Zatiaľ žiadne kontakty.</td></tr>'}
    </tbody></table></div>
    <div id="ct-form-box"></div>
    <h2 class="block-sm">Oddelenia a úseky</h2>
    <p class="muted">Oddelenia na stránke Kontakty. Ak má oddelenie zaškrtnuté „Záložka v sekcii Úrad“, zobrazí sa aj na úvodnej stránke a pri objednávaní termínu. Zmazať sa dá iba nepoužívané oddelenie, používané sa dá skryť.</p>
    <div class="section-head"><strong>${depAdmin.departments.length} oddelení</strong><button class="btn btn-primary btn-sm" type="button" id="dp-new">Nové oddelenie</button></div>
    <div class="table-wrap"><table><thead><tr><th>Názov</th><th>Telefón / e-mail</th><th>Kontakty</th><th>Zamestnanci</th><th>Služby</th><th>Stav</th><th></th></tr></thead><tbody>
      ${depAdmin.departments.map((d) => `<tr><td>${I[d.icon] || I.doc} ${h(d.name)}</td><td>${h([d.phone, d.email].filter(Boolean).join(' · ') || '—')}</td>
        <td>${d.usage.contacts}</td><td>${d.usage.employees}</td><td>${d.usage.services}</td>
        <td>${d.visible ? (d.on_home ? 'zobrazené · v sekcii Úrad' : 'zobrazené') : '<span class="muted">skryté</span>'}</td>
        <td><button class="btn btn-ghost btn-sm" type="button" data-dept="${d.id}">Upraviť</button></td></tr>`).join('')}
    </tbody></table></div>
    <div id="dp-form-box"></div>`;
  $('#ct-new').onclick = () => openForm(null);
  $('#dp-new').onclick = () => openDeptForm(null);
  main().addEventListener('click', (e) => { const b = e.target.closest('[data-dept]'); if (b) openDeptForm(depAdmin.departments.find((d) => d.id === Number(b.dataset.dept))); });
  main().addEventListener('click', (e) => { const b = e.target.closest('[data-edit]'); if (b) openForm(contacts.find((c) => c.id === Number(b.dataset.edit))); });

  function openDeptForm(d) {
    const v = (k) => h(d?.[k] ?? '');
    const box = $('#dp-form-box');
    box.innerHTML = `<form class="panel stack block-sm" id="dp-form" novalidate>
      <h3>${d ? `Upraviť oddelenie: ${h(d.name)}` : 'Nové oddelenie'}</h3>
      <div class="form-grid">
        <div class="field"><label for="dp-name">Názov</label><input id="dp-name" maxlength="100" required value="${v('name')}" placeholder="napr. Školská jedáleň"></div>
        <div class="field"><label for="dp-location">Miesto (nepovinné)</label><input id="dp-location" maxlength="150" value="${v('location')}" placeholder="napr. prízemie, dvere č. 2"></div>
        <div class="field"><label for="dp-phone">Spoločný telefón (nepovinné)</label><input id="dp-phone" type="tel" maxlength="25" value="${v('phone')}"></div>
        <div class="field"><label for="dp-email">Spoločný e-mail (nepovinné)</label><input id="dp-email" type="email" maxlength="254" value="${v('email')}"></div>
        <div class="field"><label for="dp-icon">Ikona</label><select id="dp-icon">${depAdmin.icons.map((i) => `<option value="${i}" ${(d?.icon || 'doc') === i ? 'selected' : ''}>${i}</option>`).join('')}</select></div>
        <div class="field"><label for="dp-sort">Poradie</label><input id="dp-sort" type="number" min="0" max="999" value="${d?.sort ?? 10}"></div>
      </div>
      <div class="field"><label for="dp-desc">Popis (nepovinné)</label><textarea id="dp-desc" rows="2" maxlength="500">${v('description')}</textarea></div>
      <div class="field"><label for="dp-agenda">Čo vybavuje – jedna položka na riadok (nepovinné)</label><textarea id="dp-agenda" rows="4">${h((d?.agenda || []).join('\n'))}</textarea></div>
      <label class="check"><input type="checkbox" id="dp-visible" ${!d || d.visible ? 'checked' : ''}> Zobraziť na webe</label>
      <label class="check"><input type="checkbox" id="dp-home" ${d?.on_home ? 'checked' : ''}> Záložka v sekcii Úrad na úvodnej stránke a pri objednávaní termínu</label>
      ${d?.usage.services && !d.on_home ? '<p class="hint">Oddelenie má služby na objednanie, ale bez záložky v sekcii Úrad sa na ne občan neobjedná.</p>' : ''}
      <div class="chips"><button class="btn btn-primary" type="submit">${d ? 'Uložiť zmeny' : 'Pridať oddelenie'}</button>
        <button class="btn btn-ghost" type="button" id="dp-cancel">Zrušiť</button>
        ${d ? '<button class="btn btn-ghost" type="button" id="dp-delete">Zmazať oddelenie</button>' : ''}</div>
    </form>`;
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('#dp-name').focus();
    $('#dp-cancel').onclick = () => { box.innerHTML = ''; };
    $('#dp-form').addEventListener('submit', guard(async () => {
      const body = {
        name: $('#dp-name').value, location: $('#dp-location').value, phone: $('#dp-phone').value, email: $('#dp-email').value,
        icon: $('#dp-icon').value, sort: Number($('#dp-sort').value) || 0, description: $('#dp-desc').value, agenda: $('#dp-agenda').value,
        visible: $('#dp-visible').checked, on_home: $('#dp-home').checked,
      };
      await api(d ? `/api/admin/departments/${d.id}` : '/api/admin/departments', { method: d ? 'PUT' : 'POST', body });
      toast(d ? 'Oddelenie je uložené.' : 'Oddelenie je pridané.');
      show('contacts');
    }));
    $('#dp-delete')?.addEventListener('click', guard(async () => {
      if (!confirm(`Naozaj zmazať oddelenie ${d.name}?`)) return;
      await api(`/api/admin/departments/${d.id}`, { method: 'DELETE' });
      toast('Oddelenie je zmazané.'); show('contacts');
    }));
  }

  function openForm(c) {
    const v = (k) => h(c?.[k] ?? '');
    const box = $('#ct-form-box');
    box.innerHTML = `<form class="panel stack block-sm" id="ct-form" novalidate>
      <h3>${c ? `Upraviť kontakt: ${h(contactName(c))}` : 'Nový kontakt'}</h3>
      <div class="form-grid">
        <div class="field"><label for="ct-degree">Titul (nepovinné)</label><input id="ct-degree" maxlength="30" value="${v('degree')}" placeholder="napr. Ing."></div>
        <div class="field"><label for="ct-first">Meno</label><input id="ct-first" maxlength="60" required value="${v('first_name')}"></div>
        <div class="field"><label for="ct-last">Priezvisko</label><input id="ct-last" maxlength="60" required value="${v('last_name')}"></div>
        <div class="field"><label for="ct-position">Pozícia</label><input id="ct-position" maxlength="100" required value="${v('position')}" placeholder="napr. matrikárka"></div>
        <div class="field"><label for="ct-phone">Služobný telefón (nepovinné)</label><input id="ct-phone" type="tel" maxlength="25" value="${v('phone')}" placeholder="+421 55 …"></div>
        <div class="field"><label for="ct-mobile">Služobný mobil (nepovinné)</label><input id="ct-mobile" type="tel" maxlength="25" value="${v('mobile')}"></div>
        <div class="field"><label for="ct-email">Služobný e-mail (nepovinné)</label><input id="ct-email" type="email" maxlength="254" value="${v('email')}"></div>
        <div class="field"><label for="ct-sort">Poradie na stránke</label><input id="ct-sort" type="number" min="0" max="999" value="${c?.sort ?? 0}"></div>
      </div>
      <fieldset class="field"><legend>Oddelenie (povinné, aspoň jedno – občan uvidí, kam píše)</legend>
        <div class="chips">${departments.map((d) => `<label class="check"><input type="checkbox" name="ct-dept" value="${d.id}" ${c?.departments.some((x) => x.id === d.id) ? 'checked' : ''}> ${h(d.name)}${d.visible ? '' : ' (skryté)'}</label>`).join('')}</div></fieldset>
      <label class="check"><input type="checkbox" id="ct-visible" ${!c || c.visible ? 'checked' : ''}> Zobraziť na webe</label>
      <div class="chips"><button class="btn btn-primary" type="submit">${c ? 'Uložiť zmeny' : 'Pridať kontakt'}</button>
        <button class="btn btn-ghost" type="button" id="ct-cancel">Zrušiť</button>
        ${c ? '<button class="btn btn-ghost" type="button" id="ct-delete">Zmazať kontakt</button>' : ''}</div>
    </form>
    ${c ? `<section class="panel stack block-sm">
      <h3>Fotka</h3>
      ${c.photo ? `<p><img class="contact-photo" src="${h(c.photo)}" alt="Aktuálna fotka" width="72" height="72"></p>
        <p class="small muted">Súhlas so zverejnením zaznamenal${c.photo_consent_by_name ? ' ' + h(c.photo_consent_by_name) : ''} dňa ${fmtDate(c.photo_consent_at)}.</p>
        <p><button class="btn btn-ghost btn-sm" type="button" id="ct-photo-remove">Odstrániť fotku (napr. pri odvolaní súhlasu)</button></p>`
      : '<p class="small muted">Bez fotky sa zobrazia iniciály.</p>'}
      <form class="stack" id="ct-photo-form">
        <div class="field"><label for="ct-photo">${c.photo ? 'Nahradiť fotku' : 'Nahrať fotku'} (JPG alebo PNG)</label><input id="ct-photo" type="file" accept="image/jpeg,image/png" required></div>
        <label class="check"><input type="checkbox" id="ct-consent" required> Zamestnanec dal súhlas so zverejnením svojej fotky na webe obce.</label>
        <p class="hint">Fotka sa zmenší na štvorec ${PHOTO_SIZE} × ${PHOTO_SIZE} bodov a odstránia sa z nej skryté údaje. Pri odvolaní súhlasu fotku odstráňte.</p>
        <div><button class="btn btn-primary btn-sm">Nahrať fotku</button></div>
      </form></section>` : ''}`;
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('#ct-first').focus();
    $('#ct-cancel').onclick = () => { box.innerHTML = ''; };
    $('#ct-form').addEventListener('submit', guard(async () => {
      const body = {
        degree: $('#ct-degree').value, first_name: $('#ct-first').value, last_name: $('#ct-last').value, position: $('#ct-position').value,
        phone: $('#ct-phone').value, mobile: $('#ct-mobile').value, email: $('#ct-email').value, sort: Number($('#ct-sort').value) || 0,
        visible: $('#ct-visible').checked, department_ids: $$('[name="ct-dept"]:checked').map((x) => Number(x.value)),
      };
      await api(c ? `/api/admin/contacts/${c.id}` : '/api/admin/contacts', { method: c ? 'PUT' : 'POST', body });
      toast(c ? 'Kontakt je uložený.' : 'Kontakt je pridaný.');
      show('contacts');
    }));
    if (!c) return;
    $('#ct-delete').onclick = guard(async () => {
      if (!confirm(`Naozaj zmazať kontakt ${contactName(c)}? Zmaže sa aj fotka.`)) return;
      await api(`/api/admin/contacts/${c.id}`, { method: 'DELETE' });
      toast('Kontakt je zmazaný.'); show('contacts');
    });
    $('#ct-photo-remove')?.addEventListener('click', guard(async () => {
      if (!confirm('Odstrániť fotku? Súbor sa zmaže zo servera.')) return;
      await api(`/api/admin/contacts/${c.id}/photo`, { method: 'DELETE' });
      toast('Fotka je odstránená.'); show('contacts');
    }));
    $('#ct-photo-form').addEventListener('submit', guard(async () => {
      const file = $('#ct-photo').files[0];
      if (!file) throw new Error('Vyberte fotku.');
      if (!$('#ct-consent').checked) throw new Error('Fotku možno nahrať iba so súhlasom zamestnanca.');
      const blob = await resizePhoto(file);
      await api(`/api/admin/contacts/${c.id}/photo?consent=1`, { method: 'PUT', raw: blob, headers: { 'Content-Type': 'image/jpeg' } });
      toast('Fotka je nahraná.'); show('contacts');
    }));
  }
};
