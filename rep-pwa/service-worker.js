// Just enough to satisfy PWA installability and make the app shell reload instantly — this
// app is online-only by design (see the architecture note in central-server/README.md: true
// offline sales/sync is a much larger feature, deliberately deferred). API calls always go
// straight to the network; if there's no connection, the page's own code shows a clear
// Arabic "no internet" message instead of silently hanging or serving stale data.
const CACHE_NAME = 'rep-pwa-shell-v1';
const SHELL_FILES = [
  '/', '/index.html', '/manifest.json',
  '/css/style.css', '/js/api.js', '/js/app.js',
  '/icons/icon-192.png', '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) => Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Never cache API responses — always fresh, and a failure must surface as a real network
  // error the app can show a message for, not a silently-served stale cache entry.
  if (url.pathname.startsWith('/api/')) return;
  if (event.request.method !== 'GET') return;

  event.respondWith(
    caches.match(event.request).then((cached) => {
      const network = fetch(event.request).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      }).catch(() => cached);
      return cached || network;
    })
  );
});
