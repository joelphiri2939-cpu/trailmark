// Caches the app shell + public library modules only. Never caches API calls, Firestore, R2 URLs or tokens.
const V = 'tm-v1', CDN = ['esm.sh', 'www.gstatic.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const SHELL = ['./', 'index.html', 'manifest.json', 'icons/icon.svg', 'ui/components/kit.js', 'ui/features/auth/Auth.js', 'ui/features/dashboard/Dashboard.js',
  'ui/features/projects/Project.js', 'ui/features/agreements/Agreements.js', 'ui/features/payments/Payments.js', 'ui/features/disputes/Disputes.js', 'ui/features/reports/Reports.js'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(SHELL))));   // no skipWaiting: the page asks the user before swapping versions
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('message', e => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); });
self.addEventListener('sync', e => { if (e.tag === 'tm-sync') e.waitUntil(self.clients.matchAll().then(cs => cs.forEach(c => c.postMessage('sync')))); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url); if (r.method !== 'GET') return;
  const same = u.origin === location.origin;
  if (!same && !CDN.includes(u.host)) return;
  if (r.mode === 'navigate') { e.respondWith(fetch(r).catch(() => caches.match('index.html'))); return; }
  e.respondWith(caches.open(V).then(async c => {
    const hit = await c.match(r), net = fetch(r).then(res => { if (res.ok) c.put(r, res.clone()); return res; }).catch(() => hit);
    return hit || net;
  }));
});
