'use strict';
// Aktivácia účtu z pozvánky (poslanec, starosta, zamestnanec). Token je vo fragmente URL – na server ide iba v tele požiadavky.
document.addEventListener('DOMContentLoaded', async () => {
  const token = location.hash.slice(1);
  history.replaceState(null, '', '/aktivacia'); // token odstránime z adresného riadku
  await initCommon();
  const err = (m) => { $('#act-error').textContent = m; $('#act-error').hidden = !m; };
  const ROLE = { deputy: 'poslanec/poslankyňa', mayor: 'starosta/starostka', employee: 'zamestnanec úradu', editor: 'redaktor', admin: 'administrátor' };
  try {
    const i = await api('/api/invite/info', { method: 'POST', body: { token } });
    $('#act-title').textContent = `Vitajte, ${i.name.split(' ')[0]}`;
    $('#act-info').textContent = `Aktivujete účet ${i.email} s rolou ${ROLE[i.role] || i.role}.`;
    $('#act-form').hidden = false;
  } catch (e) { err(e.message); return; }
  $('#act-form').addEventListener('submit', async (e) => {
    e.preventDefault(); err('');
    if (!$('#act-consent').checked) return err('Potvrďte, prosím, oboznámenie so spracúvaním údajov.');
    try {
      const r = await api('/api/invite/accept', { method: 'POST', body: { token, password: $('#act-pass').value, consent: true } });
      location.href = r.setup2fa ? '/zabezpecenie' : '/';
    } catch (ex) { err(ex.message); }
  });
});
