'use strict';
// Stránka Kontakty: zamestnanci úradu zoskupení podľa oddelení (kontakt vo viacerých oddeleniach sa zobrazí v každom).
document.addEventListener('DOMContentLoaded', async () => {
  await initCommon();
  const box = $('#contacts');
  try {
    const { contacts, departments } = await api('/api/contacts');
    const deptInfo = (d) => {
      const email = decodeEmail(d.email_enc);
      const parts = [d.location && h(d.location), d.phone && `<a href="${h(telHref(d.phone))}">${I.phone}${h(d.phone)}</a>`, email && `<a href="mailto:${h(email)}">${h(email)}</a>`].filter(Boolean);
      return parts.length ? `<p class="small dept-info">${parts.join(' · ')}</p>` : '';
    };
    const sections = departments.map((d) => ({ d, people: contacts.filter((c) => c.departments.some((x) => x.id === d.id)) }))
      .filter((g) => g.people.length || g.d.phone || g.d.email_enc);
    box.innerHTML = sections.map(({ d, people }) => `<section class="block-sm" id="${h(d.slug)}"><h2>${h(d.name)}</h2>${deptInfo(d)}
      ${people.length ? `<div class="contact-grid">${people.map((c) => contactCard(c)).join('')}</div>` : ''}</section>`).join('')
      || '<div class="empty">Kontakty pripravujeme. Zatiaľ volajte na číslo úradu uvedené v pätičke.</div>';
  } catch (e) {
    box.innerHTML = `<div class="form-error">${h(e.message)}</div>`;
  }
});
