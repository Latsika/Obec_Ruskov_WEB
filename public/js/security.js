'use strict';
// Nastavenie dvojfaktorového overenia: passkey (odtlačok/Face ID) a TOTP aplikácia.
document.addEventListener('DOMContentLoaded', async () => {
  $$('[data-icon]').forEach((el) => { el.innerHTML = I[el.dataset.icon] || ''; });
  await initCommon();
  if (!session.user) { location.replace('/prihlasenie?next=/zabezpecenie'); return; }
  load();
});

function showRecovery(codes) {
  if (!codes) return;
  const p = $('#recovery-panel'); p.hidden = false;
  p.innerHTML = `<h3>Uložte si záložné kódy</h3>
    <p class="small">Každý kód funguje <strong>iba raz</strong>. Použijete ho namiesto overenia, ak stratíte telefón. Vytlačte si ich alebo uložte do správcu hesiel. Znova sa už nezobrazia.</p>
    <div class="codes mono">${codes.map((c) => `<span>${h(c)}</span>`).join('')}</div>
    <div class="chips"><button class="btn btn-ghost btn-sm" id="rec-copy">Kopírovať</button><button class="btn btn-ghost btn-sm" id="rec-print">Vytlačiť</button></div>`;
  $('#rec-copy').onclick = () => navigator.clipboard?.writeText(codes.join('\n')).then(() => toast('Skopírované.'), () => toast('Kopírovanie nie je povolené – označte kódy ručne.', true));
  $('#rec-print').onclick = () => print();
  p.scrollIntoView({ behavior: 'smooth' });
}

async function load() {
  const st = await api('/api/mfa/status');
  const done = st.totp || st.passkeys.length > 0;
  const u = session.user; const home = ['mayor', 'deputy'].includes(u.role) ? '/zastupitelstvo' : u.role === 'citizen' ? '/ucet' : '/admin';
  $('#continue').href = home; $('#continue').hidden = st.restricted && !done;
  $('#required-note').innerHTML = st.required
    ? `<div class="notice">${I.shield}<div><strong>Pre vašu rolu je dvojfaktorové overenie povinné.</strong> ${done ? 'Máte ho nastavené ✓' : 'Kým si ho nenastavíte, nebudete mať prístup k ďalším častiam.'}</div></div>` : '';
  $('#rec-left').textContent = st.recoveryLeft;

  // passkey
  $('#pk-state').textContent = st.passkeys.length ? 'zapnuté' : 'vypnuté'; $('#pk-state').className = 'badge ' + (st.passkeys.length ? '' : 'soon');
  $('#pk-list').innerHTML = st.passkeys.map((p) => `<div class="svc-card"><span><strong>${h(p.name)}</strong><br><small class="muted">pridané ${fmtDate(p.created_at)}${p.last_used_at ? ' · naposledy ' + fmtDate(p.last_used_at) : ''}</small></span><button class="btn btn-danger btn-sm" data-del="${h(p.id)}">Odobrať</button></div>`).join('');
  if (!Passkey.supported()) { $('#pk-add').disabled = true; $('#pk-hint').textContent = 'Tento prehliadač passkey nepodporuje. Použite aplikáciu s kódmi.'; }
  $('#pk-add').onclick = async (e) => {
    const btn = e.currentTarget; btn.disabled = true;
    try {
      const o = await api('/api/mfa/passkey/register/options', { method: 'POST' });
      const credential = await Passkey.create(o.publicKey);
      const name = prompt('Pomenujte zariadenie:', Passkey.deviceName()) || Passkey.deviceName();
      const r = await api('/api/mfa/passkey/register/verify', { method: 'POST', body: { challengeId: o.challengeId, credential, name } });
      toast('Zariadenie pridané. Odteraz sa môžete prihlásiť odtlačkom.'); await loadSessionAgain(); showRecovery(r.recoveryCodes); load();
    } catch (ex) { toast(Passkey.friendlyError(ex), true); } finally { btn.disabled = !Passkey.supported(); }
  };
  $('#pk-list').onclick = async (e) => {
    const id = e.target.closest('[data-del]')?.dataset.del; if (!id || !confirm('Odobrať toto zariadenie?')) return;
    try { await api('/api/mfa/passkey/' + encodeURIComponent(id), { method: 'DELETE' }); load(); } catch (ex) { toast(ex.message, true); }
  };

  // TOTP
  $('#totp-state').textContent = st.totp ? 'zapnuté' : 'vypnuté'; $('#totp-state').className = 'badge ' + (st.totp ? '' : 'soon');
  const body = $('#totp-body');
  if (st.totp) {
    body.innerHTML = `<p class="small">Pri prihlásení zadáte 6-miestny kód z aplikácie.</p>
      <form class="inline" id="totp-off"><div class="field"><label for="off-pw">Heslo</label><input type="password" id="off-pw" required></div><button class="btn btn-danger btn-sm">Vypnúť</button></form>`;
    $('#totp-off').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/mfa/totp/disable', { method: 'POST', body: { password: $('#off-pw').value } }); load(); } catch (ex) { toast(ex.message, true); } };
  } else {
    body.innerHTML = `<p class="small">Nainštalujte si aplikáciu (napr. Google Authenticator alebo Microsoft Authenticator) a naskenujte QR kód.</p><button class="btn btn-ghost" id="totp-start">Nastaviť aplikáciu</button><div id="totp-setup"></div>`;
    $('#totp-start').onclick = async (e) => {
      e.currentTarget.hidden = true;
      const s = await api('/api/mfa/totp/setup', { method: 'POST' });
      const box = $('#totp-setup');
      box.innerHTML = `<ol class="small steps"><li>V aplikácii zvoľte <em>Pridať účet → Naskenovať QR kód</em>.</li><li>Na mobile, kde QR nenaskenujete, ťuknite na <a href="${h(s.uri)}">otvoriť v aplikácii</a> alebo opíšte kľúč.</li><li>Zadajte 6-miestny kód, ktorý aplikácia ukáže.</li></ol>
        <div class="qr-box"></div><p class="small">Kľúč: <span class="mono secret">${h(s.secret)}</span></p>
        <form class="inline" id="totp-verify"><div class="field"><label for="totp-code">Kód z aplikácie</label><input id="totp-code" class="code-input" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required></div><button class="btn btn-primary">Potvrdiť</button></form>`;
      // SVG je generované naším serverom (nie používateľský vstup)
      $('.qr-box', box).innerHTML = s.qrSvg;
      $('#totp-verify').onsubmit = async (ev) => {
        ev.preventDefault();
        try { const r = await api('/api/mfa/totp/enable', { method: 'POST', body: { code: $('#totp-code').value.replace(/\s/g, '') } });
          toast('Aplikácia je nastavená.'); await loadSessionAgain(); showRecovery(r.recoveryCodes); load(); }
        catch (ex) { toast(ex.message, true); }
      };
      $('#totp-code').focus();
    };
  }
  $('#rec-form').onsubmit = async (e) => {
    e.preventDefault();
    try { const r = await api('/api/mfa/recovery', { method: 'POST', body: { password: $('#rec-pw').value } }); showRecovery(r.recoveryCodes); load(); } catch (ex) { toast(ex.message, true); }
  };
}
async function loadSessionAgain() { await loadSession(); renderHeader(); }
