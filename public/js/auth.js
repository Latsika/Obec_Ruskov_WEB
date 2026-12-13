'use strict';
document.addEventListener('DOMContentLoaded', async () => {
  $$('[data-icon]').forEach((el) => { el.innerHTML = I[el.dataset.icon] || ''; });
  await initCommon();
  // Bezpečný návrat po prihlásení – iba relatívne cesty na tomto webe (žiadny open redirect)
  const nextParam = new URLSearchParams(location.search).get('next') || '';
  const next = /^\/(?!\/)[\w\-/]*$/.test(nextParam) ? nextParam : null;
  const home = (role) => next || (['mayor', 'deputy'].includes(role) ? '/zastupitelstvo' : role === 'citizen' ? '/ucet' : '/admin');
  if (session.user) { location.replace(session.restricted ? '/zabezpecenie' : home(session.user.role)); return; }
  if (next === '/objednat') { const n = document.createElement('p'); n.className = 'req'; n.textContent = 'Váš vybraný termín sme si zapamätali – po prihlásení rezerváciu dokončíte.'; $('.tabs').after(n); }

  const err = $('#form-error');
  const showErr = (m) => { err.textContent = m; err.hidden = !m; };
  const tab = (which) => {
    const login = which === 'login';
    $('#tab-login').setAttribute('aria-selected', login); $('#tab-register').setAttribute('aria-selected', !login);
    $('#login-form').hidden = !login; $('#register-form').hidden = login; showErr('');
  };
  $('#tab-login').onclick = () => tab('login'); $('#tab-register').onclick = () => tab('register');
  if (location.hash === '#registracia') tab('register');

  $$('[data-toggle]').forEach((b) => b.addEventListener('click', () => {
    const i = $('#' + b.dataset.toggle); const show = i.type === 'password'; i.type = show ? 'text' : 'password'; b.textContent = show ? 'Skryť' : 'Zobraziť';
  }));

  $('#r-pass').addEventListener('input', (e) => {
    const v = e.target.value; let s = 0;
    if (v.length >= 12) s++; if (v.length >= 16) s++; if (/[A-ZÁ-Ž]/.test(v) && /[a-zá-ž]/.test(v)) s++; if (/\d/.test(v)) s++; if (/[^\w\s]/.test(v) || / /.test(v)) s++;
    const bar = $('#strength'); bar.style.width = (s / 5 * 100) + '%';
    bar.style.background = ['var(--red)', 'var(--red)', 'var(--gold)', 'var(--gold)', 'var(--green)', 'var(--green)'][s];
    $('#strength-text').textContent = v.length < 12 ? `Ešte ${12 - v.length} znakov.` : ['Slabé', 'Slabé', 'Priemerné', 'Dobré', 'Silné', 'Výborné'][s] + ' heslo.';
  });

  const submit = (form, fn) => form.addEventListener('submit', async (e) => {
    e.preventDefault(); showErr('');
    const btn = $('button[type=submit]', form); btn.disabled = true;
    try { await fn(); } catch (ex) { showErr(ex.message); } finally { btn.disabled = false; }
  });
  let mfaToken = null;
  const done = (r) => { location.href = r.setup2fa ? '/zabezpecenie' : home(r.role); };
  submit($('#login-form'), async () => {
    const r = await api('/api/auth/login', { method: 'POST', body: { email: $('#l-email').value, password: $('#l-pass').value } });
    if (!r.mfa) return done(r);
    // 2. krok – dvojfaktorové overenie
    mfaToken = r.token;
    $('#login-form').hidden = true; $('.tabs').hidden = true; $('#mfa-form').hidden = false;
    $('#mfa-pk').hidden = !(r.methods.passkey && Passkey.supported());
    $('#mfa-totp').hidden = false; // kód z aplikácie alebo záložný kód je vždy možnosť
    if (!r.methods.totp) $('label[for="mfa-code"]').textContent = 'Záložný kód';
    if (r.methods.passkey && Passkey.supported()) $('#mfa-pk').click(); else $('#mfa-code').focus();
  });
  $('#mfa-pk').addEventListener('click', async (e) => {
    const btn = e.currentTarget; btn.disabled = true; showErr('');
    try {
      const o = await api('/api/auth/mfa/passkey/options', { method: 'POST', body: { token: mfaToken } });
      const credential = await Passkey.get(o.publicKey);
      done(await api('/api/auth/mfa/passkey/verify', { method: 'POST', body: { token: mfaToken, challengeId: o.challengeId, credential } }));
    } catch (ex) { showErr(Passkey.friendlyError(ex)); } finally { btn.disabled = false; }
  });
  submit($('#mfa-form'), async () => {
    done(await api('/api/auth/mfa/totp', { method: 'POST', body: { token: mfaToken, code: $('#mfa-code').value.replace(/\s/g, '') } }));
  });
  $('#pk-login').hidden = !Passkey.supported();
  $('#pk-login').addEventListener('click', async (e) => {
    const btn = e.currentTarget; btn.disabled = true; showErr('');
    try {
      const o = await api('/api/auth/passkey/options', { method: 'POST' });
      const credential = await Passkey.get(o.publicKey);
      done(await api('/api/auth/passkey/verify', { method: 'POST', body: { challengeId: o.challengeId, credential } }));
    } catch (ex) { showErr(Passkey.friendlyError(ex)); } finally { btn.disabled = false; }
  });
  submit($('#register-form'), async () => {
    if (!$('#r-consent').checked) throw new Error('Pre vytvorenie konta potvrďte oboznámenie so spracúvaním údajov.');
    await api('/api/auth/register', { method: 'POST', body: { name: $('#r-name').value, email: $('#r-email').value, password: $('#r-pass').value, consent: true } });
    location.href = next || '/ucet';
  });
});
