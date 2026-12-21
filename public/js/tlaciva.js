'use strict';
/* Forms of one bookable service to download (/tlaciva?sluzba=<id>); the office tablet shows this page as a QR code. */
document.addEventListener('DOMContentLoaded', async () => {
  await initCommon();
  const box = $('#forms');
  const id = new URLSearchParams(location.search).get('sluzba');
  if (!/^\d+$/.test(id || '')) { box.innerHTML = '<p class="muted">Tlačivá nájdete pri výbere služby v <a href="/objednat">objednávaní na úrad</a>.</p>'; return; }
  try {
    const { service, files } = await api(`/api/services/${id}/files`);
    box.innerHTML = `<section class="panel"><h2>${h(service.name)}</h2><p class="small muted">${h(service.department)}</p>
      ${files.length ? `<ul class="req-list">${files.map((f) => `<li><a href="/api/service-files/${encodeURIComponent(f.id)}" download>${I.doc}${h(f.title)}</a>
        <small class="muted">(${h(f.ext.toUpperCase())}, ${fmtBytes(f.size)})</small></li>`).join('')}</ul>`
      : '<p class="muted">K tejto službe nie sú tlačivá na stiahnutie.</p>'}</section>`;
  } catch (err) {
    box.innerHTML = `<p class="muted">${h(err.message || 'Tlačivá sa nepodarilo načítať.')}</p>`;
  }
});
