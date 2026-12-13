'use strict';
// Verejný formulár podnetu (bez prihlásenia) a sledovanie stavu podľa kódu a kľúča.
const PF = { token: null, category: 'Iné' };
const STATE_CLASS = { prijaty: 'soon', v_rieseni: '', na_zastupitelstvo: '', vybaveny: '', odlozeny: 'soon' };

document.addEventListener('DOMContentLoaded', async () => {
  await initCommon();
  const f = await api('/api/podnety/form');
  PF.token = f.token;
  showSeal(f.seal);
  $('#pf-cats').innerHTML = f.categories.map((c) => `<button type="button" class="chip" role="radio" data-cat="${h(c)}" aria-pressed="${c === 'Iné'}" aria-checked="${c === 'Iné'}">${h(c)}</button>`).join('');
  $('#pf-cats').onclick = (e) => { const b = e.target.closest('[data-cat]'); if (!b) return; PF.category = b.dataset.cat; $$('#pf-cats .chip').forEach((x) => { const on = x === b; x.setAttribute('aria-pressed', on); x.setAttribute('aria-checked', on); }); };
  $('#pf-body').oninput = (e) => { $('#pf-count').textContent = e.target.value.length; };
  if (session.user) {
    $('#pf-anon-wrap').hidden = false;
    $('#pf-name').value = session.user.name; $('#pf-email').value = session.user.email;
  }
  $('#podnet-form').addEventListener('submit', submit);
  $('#track-form').addEventListener('submit', (e) => { e.preventDefault(); track($('#tr-code').value, $('#tr-key').value); });
  // odkaz v tvare /podnet#PN-2026-0001:kľúč (fragment sa neposiela na server ani do logov)
  const fromHash = () => {
    const m = /^#(PN-\d{4}-\d{4})(?::(.+))?$/.exec(decodeURIComponent(location.hash));
    if (!m) return;
    $('#tr-code').value = m[1];
    if (m[2]) { $('#tr-key').value = m[2]; track(m[1], m[2]); $('#track-form').scrollIntoView({ behavior: 'smooth' }); }
  };
  fromHash(); addEventListener('hashchange', fromHash);
});

function showSeal(s) {
  if (s?.seq) $('#seal').innerHTML = `Pečať registra: záznam č. ${s.seq} · <span class="mono" title="${h(s.hash)}">${h(s.hash.slice(0, 16))}…</span> · ${new Date(s.ts).toLocaleString('sk-SK')}`;
}

async function submit(e) {
  e.preventDefault();
  const err = (m) => { $('#pf-error').textContent = m; $('#pf-error').hidden = !m; if (m) $('#pf-error').scrollIntoView({ block: 'center' }); };
  err('');
  const btn = $('#pf-submit'); btn.disabled = true; btn.textContent = 'Odosielam…';
  try {
    let file_id = null; const file = $('#pf-file').files[0];
    if (file) {
      if (file.size > 10 * 1024 * 1024) throw new Error('Príloha je väčšia ako 10 MB.');
      file_id = (await api(`/api/podnety/file?token=${encodeURIComponent(PF.token)}&filename=${encodeURIComponent(file.name)}`, { method: 'POST', raw: file, headers: { 'Content-Type': 'application/octet-stream' } })).id;
    }
    const contact = $('#pf-contact-box').open || (session.user && !$('#pf-anon').checked);
    const r = await api('/api/podnety', { method: 'POST', body: {
      token: PF.token, website: $('#pf-website').value, category: PF.category,
      subject: $('#pf-subject').value, body: $('#pf-body').value, location: $('#pf-location').value, file_id,
      anonymous: session.user ? $('#pf-anon').checked : true,
      contact_name: contact ? $('#pf-name').value : '', contact_email: contact ? $('#pf-email').value : '', contact_phone: contact ? $('#pf-phone').value : '',
      consent: $('#pf-consent').checked || (session.user && !$('#pf-anon').checked && !$('#pf-contact-box').open),
    } });
    const link = `${location.origin}/podnet#${r.code}:${r.key}`;
    $('#podnet-box').innerHTML = `<div class="success"><div class="big-check">${I.check}</div><h2>Podnet je prijatý</h2>
      <p class="muted">Ďakujeme. Podnet vidí starosta, obecný úrad aj poslanci.</p>
      <div class="code" aria-label="Kód podnetu">${h(r.code)}</div>
      <p>Kľúč na sledovanie: <strong class="mono">${h(r.key)}</strong></p>
      <div class="req"><strong>Uložte si kód a kľúč</strong> – bez nich stav podnetu nezistíte. Kľúč nikde neukladáme v čitateľnej podobe, preto ho nevieme obnoviť.</div>
      <div class="chips"><button class="btn btn-primary" id="copy-link">Kopírovať odkaz na sledovanie</button><a class="btn btn-ghost" href="/podnet#${h(r.code)}:${h(r.key)}" id="open-track">Sledovať stav</a><a class="btn btn-ghost" href="/podnet">Nový podnet</a></div></div>`;
    $('#copy-link').onclick = () => navigator.clipboard?.writeText(link).then(() => toast('Odkaz skopírovaný.'), () => toast(link));
    showSeal(r.seal);
    scrollTo({ top: 0, behavior: 'smooth' });
  } catch (ex) {
    err(ex.message);
    if (/vypršal/.test(ex.message)) { PF.token = (await api('/api/podnety/form')).token; }
  } finally { if (btn.isConnected) { btn.disabled = false; btn.textContent = 'Odoslať podnet'; } }
}

async function track(code, key) {
  const box = $('#track-result');
  try {
    const r = await api('/api/podnety/status', { method: 'POST', body: { code, key } });
    box.innerHTML = `<div class="track"><p><strong>${h(r.code)}</strong> · ${h(r.category)}<br>${h(r.subject)}</p>
      <p><span class="badge ${STATE_CLASS[r.status] || ''}">${h(r.status_label)}</span>${r.status_reason ? ` <span class="small">${h(r.status_reason)}</span>` : ''}</p>
      ${r.public_reply ? `<div class="req"><strong>Odpoveď obce:</strong> ${h(r.public_reply)}</div>` : ''}
      <ol class="timeline">${r.history.map((x) => `<li><small>${new Date(x.ts).toLocaleString('sk-SK')}</small><span>${h(x.text)}</span></li>`).join('')}</ol></div>`;
  } catch (e) { box.innerHTML = `<div class="form-error">${h(e.message)}</div>`; }
}
