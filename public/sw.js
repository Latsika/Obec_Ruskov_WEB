// Service worker – push upozornenia a (etapa B2) otvorenie kiosku dochádzky bez siete.
// Z pamäte sa podávajú iba stránky /kiosk a /tablet a ich súbory, a to iba vtedy, keď server neodpovedá
// (najprv vždy sieť). Odpovede API sa nikdy neukladajú; žiadne sledovanie.
'use strict';
const OFFLINE_CACHE = 'kiosk-offline-v1'; // plní ho public/js/kiosk.js
const OFFLINE_PATHS = new Set(['/kiosk', '/tablet', '/css/style.css', '/js/kiosk.js', '/js/tablet.js', '/js/tablet-booking.js', '/img/favicon.svg']);

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !OFFLINE_PATHS.has(url.pathname) || url.search) return;
  event.respondWith((async () => {
    const cache = await caches.open(OFFLINE_CACHE);
    try {
      const res = await fetch(req);
      if (res.ok) await cache.put(url.pathname, res.clone());
      return res;
    } catch {
      const kept = await cache.match(url.pathname);
      if (kept) return kept;
      throw new Error('offline');
    }
  })());
});

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { title: 'Obec Ruskov', body: event.data && event.data.text() }; }
  event.waitUntil(self.registration.showNotification(d.title || 'Obec Ruskov', {
    body: d.body || '', tag: d.tag || 'ruskov', renotify: true, icon: '/img/icon-192.png', badge: '/img/icon-192.png',
    data: { url: d.url || '/ucet#terminy' }, lang: 'sk',
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = (event.notification.data && event.notification.data.url) || '/';
  const url = new URL(path, self.location.origin);
  if (url.origin !== self.location.origin) return; // len vlastný web
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if (new URL(c.url).origin === url.origin && 'focus' in c) { c.navigate(url.href); return c.focus(); }
    return self.clients.openWindow(url.href);
  }));
});
