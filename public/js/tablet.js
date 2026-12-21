// Office tablet (/tablet): "Objednať sa" fills the screen by default, "Dochádzka" opens with the round button
// in the bottom right corner. Attendance goes back to booking after 60 s without a touch or right after a record;
// the booking form is cleared after 2 minutes without a touch so the next person never sees someone else's data.
'use strict';
const ATT_IDLE_MS = 60_000;
const BOOK_IDLE_MS = 120_000;
const tablet = { mode: null, idle: null };
const SWITCH_LABEL = {
  book: '<span class="tablet-switch-icon" aria-hidden="true">⏱</span><span>Dochádzka</span>',
  att: '<span class="tablet-switch-icon" aria-hidden="true">📅</span><span>Objednať sa</span>',
};

function setMode(mode) {
  tablet.mode = mode;
  const paired = mode !== 'pair';
  $k('t-book').hidden = mode !== 'book';
  $k('t-att').hidden = mode === 'book';
  const sw = $k('t-switch');
  sw.hidden = !paired;
  if (paired) {
    sw.innerHTML = SWITCH_LABEL[mode];
    sw.setAttribute('aria-label', mode === 'book' ? 'Prepnúť na dochádzku zamestnancov' : 'Prepnúť na objednanie na úrad');
  }
  if (mode === 'att') kioskPane.activate(); else if (mode === 'book') kioskPane.deactivate();
  restartIdle();
}

function restartIdle() {
  clearTimeout(tablet.idle);
  if (tablet.mode === 'att') tablet.idle = setTimeout(() => setMode('book'), ATT_IDLE_MS);
  else if (tablet.mode === 'book') tablet.idle = setTimeout(() => { if (!TabletBooking.isAtStart()) TabletBooking.reset(); restartIdle(); }, BOOK_IDLE_MS);
}

function startTablet() {
  for (const ev of ['pointerdown', 'keydown', 'input']) document.addEventListener(ev, restartIdle, { passive: true });
  $k('t-switch').addEventListener('click', () => setMode(tablet.mode === 'book' ? 'att' : 'book'));
  document.addEventListener('kiosk:paired', () => { TabletBooking.reset(); setMode('book'); });
  document.addEventListener('kiosk:unpaired', () => setMode('pair'));
  document.addEventListener('kiosk:done', () => { if (tablet.mode === 'att') setMode('book'); });
  // kiosk.js has already decided on its own screen; without a key the tablet shows only the registration
  setMode(localStorage.getItem(TOKEN_KEY) ? 'book' : 'pair');
  TabletBooking.reset();
}
startTablet();
