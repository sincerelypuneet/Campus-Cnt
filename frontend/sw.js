// frontend/sw.js — Lightweight PWA shell service worker
const CACHE_NAME = 'campusspace-shell-v7';
const OFFLINE_URL = '/offline.html';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/offline.html',
  '/shared-nav.js?v=4',
  '/shared-nav.css?v=4',
  '/styles.css?v=4',
  '/theme.css?v=4',
  '/theme.js?v=4',
  '/icons.js?v=4',
  '/calendar-export.js?v=4',
  '/live-events.js?v=4',
  '/developer-card.js?v=4',
  '/timetable-grid.js?v=4',
  '/smart-ask.js?v=4',
  '/kiosk.html',
  '/kiosk.js',
  '/puneet-linkedin-qr.jpg',
  '/campusspace-logo.webp',
  '/manifest.webmanifest',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS.map((asset) => new Request(asset, { cache: 'no-cache' }))).catch(() => null))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never cache dynamic API data or authentication endpoints
  if (url.pathname.startsWith('/api/')) return;

  const networkFetch = request.mode === 'navigate'
    ? fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' })
    : fetch(request, { cache: 'no-cache' });

  event.respondWith(
    networkFetch
      .then((response) => {
        if (response && response.ok && response.type === 'basic') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone)).catch(() => null);
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        if (request.mode === 'navigate') {
          return caches.match(OFFLINE_URL, { ignoreSearch: true });
        }
        return Response.error();
      })
  );
});

self.addEventListener('push', (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch (_) {}
  const title = payload.title || 'CampusSpace Update';
  const options = {
    body: payload.message || payload.body || 'New campus update available.',
    icon: '/campusspace-logo.webp',
    data: payload.url || '/',
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsList) => {
      for (const client of clientsList) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
      return null;
    })
  );
});
