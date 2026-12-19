'use strict';
// Stránka Kontakty: zamestnanci úradu zoskupení podľa oddelení (kontakt vo viacerých oddeleniach sa zobrazí v každom).
document.addEventListener('DOMContentLoaded', async () => {
  await initCommon();
  const box = $('#contacts');
  try {
    const { contacts, departments } = await api('/api/contacts');
    const groups = departments.map((d) => ({ name: d.name, people: contacts.filter((c) => c.departments.some((x) => x.id === d.id)) }));
    groups.push({ name: 'Vedenie obce a ďalšie kontakty', people: contacts.filter((c) => !c.departments.length) });
    const shown = groups.filter((g) => g.people.length);
    box.innerHTML = shown.map((g) => `<section class="block-sm"><h2>${h(g.name)}</h2><div class="contact-grid">${g.people.map((c) => contactCard(c)).join('')}</div></section>`).join('')
      || '<div class="empty">Kontakty pripravujeme. Zatiaľ volajte na číslo úradu uvedené v pätičke.</div>';
  } catch (e) {
    box.innerHTML = `<div class="form-error">${h(e.message)}</div>`;
  }
});
