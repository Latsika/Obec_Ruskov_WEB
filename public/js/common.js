// Spoločné funkcie pre všetky stránky: API, téma, hlavička, pätička, vyhľadávanie (Ctrl+K), notifikácie.
'use strict';

const I = { // ikony (iba konštanty – nikdy nevkladáme používateľský obsah cez innerHTML bez escapovania)
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/></svg>',
  board: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4M7 9h6M7 12h10"/></svg>',
  coin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15M10 11v6M14 11v6"/></svg>',
  wrench: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-.5-.5-2.5z"/></svg>',
  cam: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 7l-7 5 7 5z"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>',
  car: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 17h14M3 13l2-6h14l2 6v4H3z"/><circle cx="7.5" cy="17.5" r="1.5"/><circle cx="16.5" cy="17.5" r="1.5"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/></svg>',
  pen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  db: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/></svg>',
  users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M16 4a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3"/></svg>',
  grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>',
  cog: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5L20 7"/></svg>',
  news: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 4h13v16H6a2 2 0 0 1-2-2zM17 8h3v10a2 2 0 0 1-2 2M8 8h5M8 12h5M8 16h3"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/><path d="M9 7h7M9 11h5"/></svg>',
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11 12 3l9 8"/><path d="M5 9.5V21h14V9.5M9 21v-6h6v6"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 22s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>',
  finger: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 11v3a8 8 0 0 1-1.5 4.7M8.5 8.5A5 5 0 0 1 17 12v1.5M7 12a5 5 0 0 1 .6-2.4M14 13.5a11 11 0 0 1-1.4 5.5M5 15.5a9 9 0 0 0 .5-3.5 6.5 6.5 0 0 1 11.3-4.4M19.5 13.5c0 1.6-.2 3.2-.6 4.7M17.5 20.5l.3-.8"/></svg>',
  sparkle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 17l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/></svg>',
};
// Originálny erb-symbol (štylizovaný štít s klasom a riekou) – nie je to oficiálny erb obce.
const CREST = '<svg viewBox="0 0 38 44" aria-hidden="true"><path d="M2 2h34v20c0 11-8 17.5-17 20C10 39.5 2 33 2 22z" fill="var(--green)"/><path d="M2 27c6-3 11 2 17-1s11-2 17 1" stroke="#9fd0e6" stroke-width="2.4" fill="none"/><path d="M19 8v16" stroke="var(--gold)" stroke-width="2"/><g fill="var(--gold)"><ellipse cx="16" cy="12" rx="2" ry="3.2" transform="rotate(-30 16 12)"/><ellipse cx="22" cy="12" rx="2" ry="3.2" transform="rotate(30 22 12)"/><ellipse cx="16" cy="17" rx="2" ry="3.2" transform="rotate(-30 16 17)"/><ellipse cx="22" cy="17" rx="2" ry="3.2" transform="rotate(30 22 17)"/><ellipse cx="19" cy="7" rx="1.8" ry="3"/></g></svg>';

const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const fmtDate = (s) => new Date(String(s).replace(' ', 'T') + (String(s).includes('Z') ? '' : 'Z')).toLocaleDateString('sk-SK', { day: 'numeric', month: 'long', year: 'numeric' });
const fmtBytes = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} kB` : `${(n / 1048576).toFixed(1)} MB`;
const fmtEur = (n) => new Intl.NumberFormat('sk-SK', { style: 'currency', currency: 'EUR' }).format(n);
const fmtNum = (n) => new Intl.NumberFormat('sk-SK').format(n);

const session = { user: null, csrf: null, restricted: false };
// kam patrí používateľ po prihlásení podľa roly
// Rozpracovaná rezervácia počas prihlásenia alebo registrácie.
// sessionStorage drží celý výber v tejto karte. Odkaz na overenie e-mailu sa však otvorí v novej karte,
// preto sa výber uloží aj do localStorage – bez poznámky (môže obsahovať osobné údaje) a najviac na 24 h (platnosť odkazu).
const BookingDraft = {
  KEY: 'booking-draft', TTL: 24 * 3600e3,
  save(state) {
    try {
      sessionStorage.setItem(this.KEY, JSON.stringify(state));
      localStorage.setItem(this.KEY, JSON.stringify({ ...state, note: '', savedAt: Date.now() }));
    } catch { /* úložisko môže byť vypnuté */ }
  },
  stored() {
    try { const d = JSON.parse(localStorage.getItem(this.KEY) || 'null'); return d && Date.now() - d.savedAt < this.TTL ? d : null; } catch { return null; }
  },
  pending() { return !!this.stored(); },
  // vráti výber (najprv z tejto karty) a obe kópie zmaže
  take() {
    let d = null;
    try { d = JSON.parse(sessionStorage.getItem(this.KEY) || 'null'); } catch { /* poškodený záznam */ }
    d = d || this.stored();
    try { sessionStorage.removeItem(this.KEY); localStorage.removeItem(this.KEY); } catch { /* nič */ }
    if (d) delete d.savedAt;
    return d;
  },
};
const homeFor = (u) => (session.restricted ? '/zabezpecenie' : ['mayor', 'deputy'].includes(u.role) ? '/zastupitelstvo' : u.role === 'citizen' ? '/ucet' : '/admin');
const initials = (n) => String(n).replace(/\(.*?\)|Ing\.|Mgr\.|Bc\.|JUDr\.|PhDr\./g, '').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const avatar = (p, cls = '') => `<span class="avatar av-${p.id % 6} ${cls}" aria-hidden="true">${h(initials(p.name))}</span>`;
// ---------- Kontakty na zamestnancov ----------
// E-mail príde z API zakódovaný (ochrana pred robotmi, ktoré zbierajú adresy); človek ho uvidí normálne.
function decodeEmail(enc) {
  if (!enc) return '';
  try { return [...new TextDecoder().decode(Uint8Array.from(atob(enc), (ch) => ch.charCodeAt(0)))].reverse().join(''); } catch { return ''; }
}
const contactName = (c) => [c.degree, c.first_name, c.last_name].filter(Boolean).join(' ');
const telHref = (n) => 'tel:' + String(n).replace(/[^+0-9]/g, '');
function contactCard(c) {
  const name = contactName(c); const email = decodeEmail(c.email_enc);
  const photo = c.photo ? `<img class="contact-photo" src="${h(c.photo)}" alt="" width="72" height="72" loading="lazy">` : avatar({ id: c.id, name: c.first_name + ' ' + c.last_name }, 'xl');
  return `<article class="contact-card">${photo}<div><h3>${h(name)}</h3><p class="muted">${h(c.position)}</p>
    ${c.phone ? `<p class="contact-tel"><a href="${h(telHref(c.phone))}">${I.phone}<span>${h(c.phone)}</span></a></p>` : ''}
    ${c.mobile ? `<p class="contact-tel"><a href="${h(telHref(c.mobile))}">${I.phone}<span>${h(c.mobile)}</span></a><span class="muted">mobil</span></p>` : ''}
    ${email ? `<p><a href="mailto:${h(email)}">${h(email)}</a></p>` : ''}</div></article>`;
}
const DAYS_SHORT = ['', 'Po', 'Ut', 'St', 'Št', 'Pi', 'So', 'Ne'];
const wdOf = (date) => { const w = new Date(date + 'T12:00:00Z').getUTCDay(); return w === 0 ? 7 : w; };
const fmtDay = (date, opts = { weekday: 'long', day: 'numeric', month: 'long' }) => new Date(date + 'T12:00:00Z').toLocaleDateString('sk-SK', { ...opts, timeZone: 'UTC' });
const addDaysStr = (date, n) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// Súbor .ics – termín si občan pridá do Google/Apple/Outlook kalendára
function downloadIcs(b) {
  const dt = (d, t) => d.replace(/-/g, '') + 'T' + t.replace(':', '') + '00';
  const esc = (s) => String(s || '').replace(/[\\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Obec Ruskov//Objednavky//SK', 'BEGIN:VEVENT', `UID:${b.code}@ruskov`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`, `DTSTART;TZID=Europe/Bratislava:${dt(b.date, b.start)}`, `DTEND;TZID=Europe/Bratislava:${dt(b.date, b.end)}`,
    `SUMMARY:${esc('Obecný úrad Ruskov – ' + b.service)}`, `DESCRIPTION:${esc(`Kód rezervácie: ${b.code}\nVybaví: ${b.employee || ''}\nČo si priniesť: ${b.requirements || '-'}`)}`,
    'LOCATION:Obecný úrad Ruskov', 'BEGIN:VALARM', 'TRIGGER:-PT2H', 'ACTION:DISPLAY', 'DESCRIPTION:Termín na obecnom úrade', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' })); a.download = `termin-${b.code}.ics`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function api(path, { method = 'GET', body, raw, headers = {} } = {}) {
  const opts = { method, headers: { ...headers }, credentials: 'same-origin' };
  if (session.csrf && method !== 'GET') opts.headers['X-CSRF-Token'] = session.csrf;
  if (raw) opts.body = raw;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(path, opts);
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw Object.assign(new Error(data?.error || `Chyba ${res.status}`), { status: res.status, code: data?.code });
  return data;
}
async function loadSession() {
  try { Object.assign(session, await api('/api/me')); } catch { /* offline */ }
  return session.user;
}

function toast(msg, err = false) {
  // An open modal dialog sits in the browser's top layer above everything else: the message goes inside it, or it would be hidden behind the blur.
  const host = [...document.querySelectorAll('dialog[open]')].pop() || document.body;
  let box = [...host.querySelectorAll(':scope > .toasts')][0]; if (!box) { box = document.createElement('div'); box.className = 'toasts'; box.setAttribute('role', 'status'); host.append(box); }
  const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg; box.append(t);
  setTimeout(() => t.remove(), 4500);
}

// ---------- Téma ----------
function applyTheme(t) { document.documentElement.dataset.theme = t; try { localStorage.setItem('theme', t); } catch {} }
(() => { let t; try { t = localStorage.getItem('theme'); } catch {} applyTheme(t || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')); })();

// ---------- Hlavička a pätička ----------
const NAV = [['/#sluzby', 'Služby'], ['/#oddelenia', 'Úrad'], ['/#dokumenty', 'Úradná tabuľa'], ['/#transparentnost', 'Transparentnosť'], ['/#kamery', 'Kamery'], ['/odpady', 'Odpady'], ['/napiste', 'Napíšte obci'], ['/kontakty', 'Kontakt']];
function renderHeader() {
  const el = $('#site-header'); if (!el) return;
  const u = session.user;
  const account = u
    ? `<div class="account-menu"><button class="btn btn-ghost btn-sm" id="account-btn" aria-label="Konto: ${h(u.name)}" title="${h(u.name)}" aria-haspopup="true" aria-expanded="false" aria-controls="account-panel">${I.user}<span>${h(u.name.split(' ')[0])}</span></button>
        <div class="account-panel" id="account-panel" hidden>${accountMenuItems(u)}</div></div>`
    : `<a class="btn btn-primary btn-sm" href="/prihlasenie" aria-label="Prihlásiť sa">${I.user}<span>Prihlásiť sa</span></a>`;
  el.className = 'site-header';
  el.innerHTML = `<div class="wrap header-row">
    <a class="brand" href="/" aria-label="Obec Ruskov – domov">${CREST}<div><b>Ruskov</b><span>Oficiálny web</span></div></a>
    <nav class="main-nav" id="main-nav" aria-label="Hlavná navigácia">${NAV.map(([href, t]) => `<a href="${href}">${t}</a>`).join('')}</nav>
    <div class="header-actions">
      <button class="search-trigger" data-open-palette aria-label="Hľadať (Ctrl+K)" title="Hľadať (Ctrl+K)">${I.search.replace('<svg', '<svg width="16"')}<span class="label">Hľadať</span><span class="kbd">Ctrl K</span></button>
      <a class="btn btn-gold btn-sm header-cta" href="/objednat" aria-label="Objednať sa na úrad" title="Objednať sa na úrad">${I.calendar}<span>Objednať sa</span></a>
      <button class="icon-btn" id="theme-btn" aria-label="Prepnúť tmavý režim">${document.documentElement.dataset.theme === 'dark' ? I.sun : I.moon}</button>
      ${account}
      <button class="icon-btn menu-btn" id="menu-btn" aria-label="Menu" aria-expanded="false" aria-controls="main-nav">${I.menu}</button>
    </div></div>`;
  $('#theme-btn').onclick = (e) => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; applyTheme(t); e.currentTarget.innerHTML = t === 'dark' ? I.sun : I.moon; };
  $('#menu-btn').onclick = (e) => { const n = $('#main-nav'); const open = n.classList.toggle('open'); e.currentTarget.setAttribute('aria-expanded', open); };
  $$('#main-nav a').forEach((a) => a.addEventListener('click', () => $('#main-nav').classList.remove('open')));
  addEventListener('scroll', () => el.classList.toggle('scrolled', scrollY > 8), { passive: true });
  if (u) initAccountMenu();
  fitHeader();
  if (!renderHeader.fitting) {
    renderHeader.fitting = true;
    let frame = 0;
    addEventListener('resize', () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fitHeader); }, { passive: true });
    document.fonts?.ready.then(fitHeader);
  }
}

// The header always fits on one line: first the search and the subtitle shrink (compact), then the buttons show only
// icons (tight), and only then the menu folds behind the ☰ button.
// Measured, not guessed by screen width, so it also works with browser zoom and a long account name.
function fitHeader() {
  const el = $('#site-header'); const row = el?.querySelector('.header-row'); if (!row) return;
  const overflows = () => row.scrollWidth > row.clientWidth + 1;
  el.classList.remove('compact', 'tight', 'nav-collapsed');
  for (const step of ['compact', 'tight']) if (overflows()) el.classList.add(step);
  if (overflows()) { // menu behind ☰; then the buttons get their text back if there is room
    el.classList.remove('compact', 'tight'); el.classList.add('nav-collapsed');
    for (const step of ['compact', 'tight']) if (overflows()) el.classList.add(step);
  }
  if (!el.classList.contains('nav-collapsed')) { $('#main-nav')?.classList.remove('open'); $('#menu-btn')?.setAttribute('aria-expanded', 'false'); }
}

// ---------- Ponuka účtu v hlavičke (meno vpravo hore) ----------
const ROLE_SK = { admin: 'administrátor', editor: 'redaktor', employee: 'zamestnanec', mayor: 'starosta', deputy: 'poslanec', citizen: 'občan' };
function accountMenuItems(u) {
  const role = u.role === 'deputy' && u.deputyMayor ? 'zástupca starostu' : ROLE_SK[u.role];
  const link = (href, icon, text) => `<a href="${href}">${I[icon]}${text}</a>`;
  const staff = ['admin', 'editor', 'employee'].includes(u.role) || u.role === 'mayor' || u.deputyMayor;
  return `<div class="account-who"><strong>${h(u.name)}</strong><span>${h(u.email)} · ${h(role)}</span></div>
    ${staff ? link('/admin', 'grid', 'Administrácia') : ''}
    ${u.council ? link('/zastupitelstvo', 'users', 'Zastupiteľstvo') : ''}
    ${link('/ucet', 'user', 'Môj účet')}
    ${u.role === 'citizen' ? link('/ucet#terminy', 'calendar', 'Moje termíny') : ''}
    ${link('/podanie#moje', 'doc', 'Moje podania')}
    ${link('/odpady', 'trash', 'Môj odpad')}
    <hr>
    <button type="button" data-account="password">${I.lock}Zmeniť heslo</button>
    ${link('/zabezpecenie', 'shield', 'Zabezpečenie a 2FA')}
    ${link('/ucet#gdpr', 'doc', 'Moje údaje (GDPR)')}
    <hr>
    <button type="button" data-account="logout">${I.lock}Odhlásiť sa</button>`;
}
function initAccountMenu() {
  const btn = $('#account-btn'); const panel = $('#account-panel');
  const setOpen = (open) => { panel.hidden = !open; btn.setAttribute('aria-expanded', open); if (open) panel.querySelector('a, button')?.focus(); };
  btn.onclick = () => setOpen(panel.hidden);
  document.addEventListener('click', (e) => { if (!panel.hidden && !e.target.closest('.account-menu')) setOpen(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { setOpen(false); btn.focus(); } });
  panel.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-account]'); if (!b) { setOpen(false); return; }
    setOpen(false);
    if (b.dataset.account === 'logout') { await api('/api/auth/logout', { method: 'POST' }).catch(() => {}); location.href = '/'; }
    if (b.dataset.account === 'password') openPasswordDialog();
  });
}
// Zmena hesla v okne, dostupná z každej stránky
function openPasswordDialog() {
  $('#pw-dialog')?.remove();
  const d = document.createElement('dialog'); d.id = 'pw-dialog'; d.className = 'narrow';
  d.innerHTML = `<form method="dialog" id="pw-dialog-form"><div class="dialog-head"><h3>Zmeniť heslo</h3><button class="icon-btn" type="button" data-close aria-label="Zavrieť">✕</button></div>
    <div class="dialog-body">
      <div class="field"><label for="pwd-cur">Súčasné heslo</label><input id="pwd-cur" type="password" autocomplete="current-password" required></div>
      <div class="field"><label for="pwd-new">Nové heslo</label><input id="pwd-new" type="password" autocomplete="new-password" minlength="12" required><p class="hint">Aspoň 12 znakov. Po zmene sa odhlásia všetky ostatné zariadenia.</p></div>
      <div class="form-error" id="pwd-error" role="alert" hidden></div>
      <button class="btn btn-primary" type="submit">Zmeniť heslo</button>
    </div></form>`;
  document.body.append(d); d.showModal(); $('#pwd-cur', d).focus();
  d.addEventListener('close', () => d.remove());
  $('[data-close]', d).onclick = () => d.close();
  $('#pw-dialog-form', d).addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/account/password', { method: 'POST', body: { current: $('#pwd-cur', d).value, next: $('#pwd-new', d).value } });
      d.close(); toast('Heslo bolo zmenené. Ostatné zariadenia sú odhlásené.');
    } catch (ex) { $('#pwd-error', d).textContent = ex.message; $('#pwd-error', d).hidden = false; }
  });
}

async function renderFooter() {
  const el = $('#site-footer'); if (!el) return;
  let s = {}; try { s = await api('/api/settings'); } catch {}
  const days = { 1: 'Pondelok', 2: 'Utorok', 3: 'Streda', 4: 'Štvrtok', 5: 'Piatok' }; const today = new Date().getDay();
  el.className = 'site-footer'; el.id = 'kontakt';
  el.innerHTML = `<div class="wrap"><div class="footer-grid">
    <div><a class="brand" href="/">${CREST}<div><b>${h(s.municipality || 'Obec Ruskov')}</b><span>Obecný úrad</span></div></a>
      <p class="small footer-addr">${h(s.address || '')}<br>Tel.: ${h(s.phone || '')}<br>E-mail: ${h(s.email || '')}<br>IČO: ${h(s.ico || '')}</p></div>
    <div><h4>Úradné hodiny</h4><div class="hours">${Object.entries(days).map(([d, n]) => `<span class="${+d === today ? 'today' : ''}">${n}</span><span class="${+d === today ? 'today' : ''}">${h(s.office_hours?.[d] || '')}</span>`).join('')}</div></div>
    <div><h4>Obec</h4><ul><li><a href="/kontakty">Kontakty na zamestnancov</a></li><li><a href="/#dokumenty">Úradná tabuľa</a></li><li><a href="/#transparentnost">Zmluvy a faktúry</a></li><li><a href="/#aktuality">Aktuality</a></li><li><a href="/#kamery">Kamery</a></li><li><a href="/podanie">Elektronická podateľňa</a></li><li><a href="/podnet">Podať podnet</a></li></ul></div>
    <div><h4>Právne</h4><ul><li><a href="/ochrana-udajov">Ochrana osobných údajov</a></li><li><a href="/ochrana-udajov#cookies">Cookies</a></li><li><a href="/ochrana-udajov#pristupnost">Vyhlásenie o prístupnosti</a></li><li><a href="/ochrana-udajov#kamery">Kamerový systém</a></li></ul></div>
  </div><div class="footer-bottom"><span>© ${new Date().getFullYear()} ${h(s.municipality || 'Obec Ruskov')}</span><span><button class="btn btn-ghost btn-sm install-btn" data-install hidden>Nainštalovať ako aplikáciu</button> Bez reklamných a analytických cookies · Údaje uložené v EÚ</span></div></div>`;
  if (installEvt) $$('[data-install]').forEach((b) => { b.hidden = false; });
}

// Informačná lišta – používame len nevyhnutný cookie relácie, preto netreba súhlas, iba informovať.
function cookieNotice() {
  try { if (localStorage.getItem('cookie-ok')) return; } catch { return; }
  const d = document.createElement('div'); d.className = 'cookie-bar'; d.setAttribute('role', 'region'); d.setAttribute('aria-label', 'Informácia o cookies');
  d.innerHTML = '<p><strong>Žiadne sledovanie.</strong> Tento web používa iba jeden nevyhnutný cookie na prihlásenie. Žiadna analytika, reklamy ani služby tretích strán.</p><button class="btn btn-primary btn-sm">Rozumiem</button> <a class="btn btn-ghost btn-sm" href="/ochrana-udajov#cookies">Viac</a>';
  d.querySelector('button').onclick = () => { try { localStorage.setItem('cookie-ok', '1'); } catch {} d.remove(); };
  document.body.append(d);
}

// ---------- Paleta príkazov (Ctrl+K) ----------
const PALETTE_STATIC = [
  ['Úradná tabuľa', '/#dokumenty', 'Sekcia'], ['Zmluvy, faktúry, objednávky', '/#transparentnost', 'Sekcia'], ['Tlačivá na stiahnutie', '/#dokumenty', 'Sekcia'],
  ['Kamery v obci', '/#kamery', 'Sekcia'], ['Sčítanie dopravy', '/#doprava', 'Sekcia'], ['Kontakty na zamestnancov úradu', '/kontakty', 'Sekcia'], ['Úradné hodiny a adresa úradu', '/#kontakt', 'Sekcia'],
  ['Objednať sa na úrad', '/objednat', 'Služba'], ['Napíšte obci – úradná vec alebo podnet', '/napiste', 'Služba'], ['Podateľňa – úradná vec (matrika, stavebný úrad, dane), moje podania', '/podanie', 'Služba'], ['Podať podnet – porucha, neporiadok, nápad, pochvala (aj anonymne)', '/podnet', 'Služba'], ['Odpady – koľko sa vyzbieralo, môj odpad', '/odpady', 'Služba'], ['Sledovať podnet', '/podnet', 'Služba'], ['Matrika', '/#matrika', 'Oddelenie'], ['Stavebný úrad', '/#stavebny-urad', 'Oddelenie'], ['Správa daní a majetku', '/#dane-majetok', 'Oddelenie'], ['Prihlásenie / registrácia', '/prihlasenie', 'Účet'], ['Môj účet a moje údaje', '/ucet', 'Účet'], ['Ochrana osobných údajov', '/ochrana-udajov', 'GDPR'],
];
function initPalette() {
  const dlg = document.createElement('dialog'); dlg.className = 'palette'; dlg.setAttribute('aria-label', 'Vyhľadávanie');
  dlg.innerHTML = '<input type="search" placeholder="Hľadajte dokument, službu alebo sekciu…" aria-label="Hľadať"><ul role="listbox"></ul>';
  document.body.append(dlg);
  const input = $('input', dlg); const list = $('ul', dlg); let items = []; let sel = 0; let timer;
  const draw = () => {
    list.innerHTML = items.length ? items.map(([t, href, kind], i) => `<li><a href="${h(href)}" role="option" aria-selected="${i === sel}"><span>${h(t)}</span><small>${h(kind)}</small></a></li>`).join('') : '<li class="empty">Nič sme nenašli.</li>';
  };
  const search = async () => {
    const q = input.value.trim().toLowerCase();
    const stat = PALETTE_STATIC.filter(([t]) => !q || t.toLowerCase().includes(q));
    let docs = [];
    if (q.length > 1) { try { docs = (await api('/api/documents?limit=8&q=' + encodeURIComponent(q))).documents.map((d) => [d.title, `/api/documents/${d.id}/download`, d.category]); } catch {} }
    items = [...stat, ...docs].slice(0, 14); sel = 0; draw();
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 150); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, items.length - 1); draw(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
    if (e.key === 'Enter' && items[sel]) { location.href = items[sel][1]; dlg.close(); }
  });
  list.addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  const open = (q = '') => { input.value = q; search(); dlg.showModal(); input.focus(); };
  addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open(); } if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); open(); } });
  document.addEventListener('click', (e) => { if (e.target.closest('[data-open-palette]')) open(); });
  window.openPalette = open;
}

async function initCommon() {
  await loadSession();
  renderHeader(); renderFooter(); initPalette(); cookieNotice();
}

// ---------- Push upozornenia ----------
const Push = {
  supported: () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext,
  isIos: () => /iPad|iPhone|iPod/.test(navigator.userAgent),
  standalone: () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
  async registration() { return navigator.serviceWorker.register('/sw.js', { scope: '/' }); },
  async current() {
    if (!Push.supported()) return null;
    const reg = await navigator.serviceWorker.getRegistration('/');
    return reg ? reg.pushManager.getSubscription() : null;
  },
  async enable() {
    if (!Push.supported()) throw new Error(Push.isIos() && !Push.standalone()
      ? 'Na iPhone najprv pridajte web na plochu (Zdieľať → Pridať na plochu) a otvorte ho odtiaľ.'
      : 'Tento prehliadač nepodporuje upozornenia.');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Upozornenia ste v prehliadači nepovolili. Môžete ich povoliť v nastaveniach stránky (ikona zámku).');
    const reg = await Push.registration(); await navigator.serviceWorker.ready;
    const { publicKey } = await api('/api/push/key');
    const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    let sub = await reg.pushManager.getSubscription();
    if (sub && sub.options?.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== publicKey) { await sub.unsubscribe(); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await api('/api/push/subscribe', { method: 'POST', body: sub.toJSON() });
    return sub;
  },
  async disable() {
    const sub = await Push.current(); if (!sub) return;
    await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
    await sub.unsubscribe();
  },
};

// ---------- Passkey (WebAuthn) – odtlačok prsta, Face ID, Windows Hello
const b64uToBuf = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0)).buffer;
const bufToB64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const Passkey = {
  supported: () => !!window.PublicKeyCredential && window.isSecureContext,
  async create(pk) {
    const c = await navigator.credentials.create({ publicKey: { ...pk, challenge: b64uToBuf(pk.challenge), user: { ...pk.user, id: b64uToBuf(pk.user.id) },
      excludeCredentials: (pk.excludeCredentials || []).map((x) => ({ ...x, id: b64uToBuf(x.id) })) } });
    return { id: c.id, rawId: bufToB64u(c.rawId), type: c.type, response: { clientDataJSON: bufToB64u(c.response.clientDataJSON), attestationObject: bufToB64u(c.response.attestationObject) } };
  },
  async get(pk) {
    const c = await navigator.credentials.get({ publicKey: { ...pk, challenge: b64uToBuf(pk.challenge), allowCredentials: (pk.allowCredentials || []).map((x) => ({ ...x, id: b64uToBuf(x.id) })) } });
    return { id: c.id, rawId: bufToB64u(c.rawId), type: c.type, response: { clientDataJSON: bufToB64u(c.response.clientDataJSON), authenticatorData: bufToB64u(c.response.authenticatorData),
      signature: bufToB64u(c.response.signature), userHandle: c.response.userHandle ? bufToB64u(c.response.userHandle) : null } };
  },
  deviceName() { const ua = navigator.userAgent; return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Zariadenie'; },
  friendlyError(e) { return e?.name === 'NotAllowedError' ? 'Overenie bolo zrušené alebo vypršalo.' : e?.name === 'InvalidStateError' ? 'Toto zariadenie už je pridané.' : (e?.message || 'Overenie zlyhalo.'); },
};

// ---------- Inštalácia ako aplikácia (PWA) – web funguje ako appka bez obchodu s aplikáciami
let installEvt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; document.querySelectorAll('[data-install]').forEach((b) => { b.hidden = false; }); });
document.addEventListener('click', async (e) => {
  if (!e.target.closest('[data-install]') || !installEvt) return;
  installEvt.prompt(); await installEvt.userChoice; installEvt = null; document.querySelectorAll('[data-install]').forEach((b) => { b.hidden = true; });
});

// ---------- Prílohy podateľne (spoločné pre občana aj úrad) ----------
// Každý súbor sa nahrá samostatne s priebehom (XMLHttpRequest – fetch priebeh nahrávania nevie); do odoslania sa dá odobrať.
const FILING_FILE_MAX = 25 * 1024 * 1024;
const FILING_FILE_ACCEPT = '.pdf,.jpg,.jpeg,.png,.docx,.xlsx,.odt,.ods';
function uploadFilingFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/filings/files?filename=${encodeURIComponent(file.name)}`);
    if (session.csrf) xhr.setRequestHeader('X-CSRF-Token', session.csrf);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      let data = null; try { data = JSON.parse(xhr.responseText); } catch { /* nie JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data.file); else reject(new Error(data?.error || `Chyba ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error('Nahrávanie sa prerušilo. Skontrolujte pripojenie a skúste to znova.'));
    xhr.send(file);
  });
}
// Vloží do `root` výber súborov; vráti { ids(), busy(), reset() }.
function attachmentPicker(root, { max = 5 } = {}) {
  const files = []; // { key, name, size, id, progress, error }
  let seq = 0;
  root.innerHTML = `<div class="field"><label>Prílohy (nepovinné, najviac ${max} súborov, každý do 25 MB)</label>
    <input type="file" multiple accept="${FILING_FILE_ACCEPT}" class="ap-input"><p class="hint">PDF, JPG, PNG, DOCX, XLSX, ODT, ODS. Po odoslaní sa príloha už nedá zmazať.</p>
    <ul class="ap-list"></ul></div>`;
  const list = root.querySelector('.ap-list'); const input = root.querySelector('.ap-input');
  const render = () => {
    list.innerHTML = files.map((f) => `<li data-key="${f.key}"><span>${h(f.name)} <span class="muted small">${fmtBytes(f.size)}</span></span>
      <span class="small ${f.error ? 'overdue' : 'muted'}">${f.error ? h(f.error) : f.id ? 'nahraté' : `${f.progress} %`}</span>
      <button type="button" class="btn btn-ghost btn-sm" data-remove="${f.key}" ${!f.id && !f.error ? 'disabled' : ''}>Odobrať</button></li>`).join('');
  };
  input.addEventListener('change', () => {
    for (const file of input.files) {
      if (files.length >= max) { toast(`Najviac ${max} súborov.`, true); break; }
      const item = { key: ++seq, name: file.name, size: file.size, id: null, progress: 0, error: '' };
      files.push(item);
      if (file.size > FILING_FILE_MAX) { item.error = 'väčší ako 25 MB'; continue; }
      uploadFilingFile(file, (p) => { item.progress = p; render(); })
        .then((saved) => { item.id = saved.id; render(); })
        .catch((e) => { item.error = e.message; render(); });
    }
    input.value = ''; render();
  });
  list.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-remove]'); if (!b) return;
    const i = files.findIndex((f) => f.key === Number(b.dataset.remove)); if (i < 0) return;
    const [item] = files.splice(i, 1); render();
    if (item.id) api(`/api/filings/files/${item.id}`, { method: 'DELETE' }).catch(() => {});
  });
  return {
    ids: () => files.filter((f) => f.id).map((f) => f.id),
    busy: () => files.some((f) => !f.id && !f.error),
    failed: () => files.some((f) => f.error),
    reset: () => { files.length = 0; render(); },
  };
}
// Zoznam príloh pri správe v histórii (odkaz na stiahnutie).
const filingFilesList = (files) => (files?.length ? `<ul class="ap-files">${files.map((f) => `<li><a href="/api/filings/files/${h(f.id)}" download>${h(f.filename)}</a> <span class="muted small">${fmtBytes(f.size)}</span></li>`).join('')}</ul>` : '');
// Potvrdenie o prijatí: vytlačí sa iba potvrdenie (štýl .print-letter); prehliadač ponúkne aj „Uložiť ako PDF“.
function printFilingReceipt(r) {
  let el = document.querySelector('body > .print-letter');
  if (!el) { el = document.createElement('div'); el.className = 'print-letter'; document.body.append(el); }
  const when = new Date(String(r.created_at).replace(' ', 'T') + 'Z').toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  el.innerHTML = `<h2>${h(r.municipality)} – potvrdenie o prijatí podania</h2>
    <p>${h(r.address || '')}</p>
    <table class="receipt-table">
      <tr><th>Číslo podania</th><td><strong>${h(r.code)}</strong></td></tr>
      <tr><th>Prijaté</th><td>${h(when)}</td></tr>
      <tr><th>Podávateľ</th><td>${h(r.citizen_name)} (${h(r.citizen_email)})</td></tr>
      <tr><th>Smerovanie</th><td>${h(r.routed)}</td></tr>
      <tr><th>Predmet</th><td>${h(r.subject)}</td></tr>
      <tr><th>Prílohy</th><td>${r.files.length ? r.files.map((f) => `${h(f.filename)} (${fmtBytes(f.size)})<br><small>SHA-256: ${h(f.sha256)}</small>`).join('<br>') : 'bez príloh'}</td></tr>
      ${r.content_sha256 ? `<tr><th>Odtlačok obsahu (SHA-256)</th><td><small>${h(r.content_sha256)}</small></td></tr>` : ''}
    </table>
    <p><small>Odtlačok obsahu slúži na overenie, že podanie a jeho prílohy sa po prijatí nezmenili. Potvrdenie vytvoril elektronický systém obce.</small></p>`;
  document.body.classList.add('printing-letter');
  window.addEventListener('afterprint', () => document.body.classList.remove('printing-letter'), { once: true });
  window.print();
}
