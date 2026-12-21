'use strict';
/* Napíšte obci: a static choice between the filing office (official matters) and a community report. */
document.addEventListener('DOMContentLoaded', async () => {
  $$('[data-icon]').forEach((el) => { el.innerHTML = I[el.dataset.icon] || ''; });
  await initCommon();
});
