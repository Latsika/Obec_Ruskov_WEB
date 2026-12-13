'use strict';
// Odhlásenie odberu „informácie z úradu“ jedným klikom z odkazu v e-maile, bez prihlásenia.
// Token je vo fragmente URL – na server ide iba v tele požiadavky.
document.addEventListener('DOMContentLoaded', async () => {
  const token = location.hash.slice(1);
  history.replaceState(null, '', '/odhlasit'); // token odstránime z adresného riadku
  await initCommon();
  const title = $('#uns-title'); const err = $('#uns-error');
  try {
    if (!token) throw new Error('Odkaz je neúplný. Otvorte ho priamo z e-mailu alebo si odber vypnite v Môj účet.');
    await api('/api/mail/unsubscribe', { method: 'POST', body: { token } });
    title.textContent = 'Odber je vypnutý';
    $('#uns-text').textContent = 'Informácie z obecného úradu vám už e-mailom nebudeme posielať. Odber si môžete znova zapnúť v Môj účet. Upozornenia k vašim termínom chodia aj naďalej.';
  } catch (e) {
    title.textContent = 'Odhlásenie sa nepodarilo';
    err.textContent = e.message; err.hidden = false;
  }
  $('#uns-home').hidden = false;
});
