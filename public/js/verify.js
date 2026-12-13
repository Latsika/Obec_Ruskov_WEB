'use strict';
// Overenie e-mailovej adresy z odkazu v e-maile. Token je vo fragmente URL – na server ide iba v tele požiadavky.
document.addEventListener('DOMContentLoaded', async () => {
  const token = location.hash.slice(1);
  history.replaceState(null, '', '/overenie'); // token odstránime z adresného riadku
  await initCommon();
  const title = $('#ver-title'); const err = $('#ver-error');
  try {
    if (!token) throw new Error('Odkaz je neúplný. Otvorte ho priamo z e-mailu alebo ho skopírujte celý.');
    await api('/api/auth/verify', { method: 'POST', body: { token } });
    title.textContent = 'E-mail je overený';
    $('#ver-text').textContent = 'Ďakujeme. Vaše konto je aktívne a môžete sa prihlásiť.';
    // rozpracovaná rezervácia z inej karty: po prihlásení sa vráti na objednávku s vybraným termínom
    if (BookingDraft.pending()) {
      $('#ver-login').href = '/prihlasenie?next=/objednat'; $('#ver-login').textContent = 'Prihlásiť sa a dokončiť rezerváciu';
      $('#ver-text').textContent += ' Váš vybraný termín sme si zapamätali.';
    }
  } catch (e) {
    title.textContent = 'Overenie sa nepodarilo';
    err.textContent = e.message; err.hidden = false;
  }
  $('#ver-login').hidden = false;
});
