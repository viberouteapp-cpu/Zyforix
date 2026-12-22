/* Zyforix service worker: fast repeat loads and an offline shell.
 * - Scripts and styles carry a content hash (?v=…) in their URL, so they are cached for good: a release changes the URL.
 * - Other same-origin static files: network first, cached copy when offline.
 * - Page navigations: network first, cached page when offline.
 * - Never touches API calls (Supabase is another origin), wallet traffic or POST requests,
 *   so no account data, balances or transactions are ever cached. */
const VERSION = 'zy-v17';
const SHELL = ['/', '/android-chrome-192x192.png', '/favicon-32x32.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
const put = (req, res) => { if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); } return res; };
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/admin') || url.pathname === '/version.txt') return;
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then(res => { if (res.ok && url.pathname === '/') { const copy = res.clone(); caches.open(VERSION).then(c => c.put('/', copy)); } return res; })
      .catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('/'))));
    return;
  }
  if (url.searchParams.has('v')) {   // content-hashed: the cached copy can never be out of date
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => put(req, res))));
    return;
  }
  e.respondWith(fetch(req).then(res => put(req, res)).catch(() => caches.match(req)));
});
