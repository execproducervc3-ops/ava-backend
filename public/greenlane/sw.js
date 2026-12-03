// Green Lane offline mode: keeps the page and its engine on this computer so they open without the internet.
// Pages: the network first (so updates arrive), this computer's copy when there's no connection.
// The engine is not fetched through here: the page gets it from the server after sign-in (offline-use companies only)
// and keeps it in this cache itself.
// Nothing else is stored here: entries and the licence live in the page's own storage, and the server's
// answers are never cached by this worker.
const CACHE = 'greenlane-v1';
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(['./', './index.html', './engine-version.json']).catch(() => {}))); self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !u.pathname.startsWith('/greenlane/')) return;
  if (u.pathname.includes('/__engine/')) return;
  // one copy per page, whatever is added after the ? (so the store doesn't fill with copies of the same page)
  const key = u.origin + u.pathname;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(async c => { for (const k of await c.keys()) if (k.url !== key && k.url.split('?')[0] === key) await c.delete(k); await c.put(key, copy); }); } return r; })
    .catch(() => caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || new Response('Green Lane is offline and this page was not saved on this computer yet.', { status: 503, headers: { 'Content-Type': 'text/plain' } }))));
});
