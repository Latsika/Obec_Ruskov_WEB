// Service worker – iba pre push upozornenia (žiadne cachovanie obsahu, žiadne sledovanie).
'use strict';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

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
