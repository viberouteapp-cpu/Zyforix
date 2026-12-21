/* Zyforix service worker: fast repeat loads and an offline shell.
 * - Same-origin static files: stale-while-revalidate.
 * - Page navigations: network first, cached page when offline.
 * - Never touches API calls (Supabase is another origin), wallet traffic or POST requests,
 *   so no account data, balances or transactions are ever cached. */
const VERSION = 'zy-v11';
const SHELL = ['/', '/css/zyforix.css', '/css/pages.css', '/js/pages.js', '/js/fx.js', '/js/share.js', '/js/config.js', '/js/engines/zy-engines.js', '/js/net.js', '/js/game.js', '/js/arena.js', '/js/daily.js', '/js/premium.js', '/js/app.js',
               '/android-chrome-192x192.png', '/favicon-32x32.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/admin')) return;   // never cache the admin console
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then(res => { if (res.ok && url.pathname === '/') { const copy = res.clone(); caches.open(VERSION).then(c => c.put('/', copy)); } return res; })
      .catch(() => caches.match(req).then(r => r || caches.match('/'))));
    return;
  }
  e.respondWith(caches.match(req).then(hit => {
    const net = fetch(req).then(res => { if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); } return res; }).catch(() => hit);
    return hit || net;
  }));
});
