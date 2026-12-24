// Service worker. Its only job is a clear message when there is no connection.
// It never stores the tool's own pages or scripts: those are for signed-in people only, and
// middleware.js must be able to check every request.
const CACHE = 'vda-offline-v1';
const KEEP = ['/offline.html', '/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(KEEP)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => caches.match('/offline.html')));
  } else if (new URL(e.request.url).pathname === KEEP[1]) {
    e.respondWith(fetch(e.request).catch(() => caches.match(KEEP[1])));
  }
});
