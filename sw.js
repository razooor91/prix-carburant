const VERSION = 'v22';
const SHELL = `shell-${VERSION}`, DATA = `data-${VERSION}`;
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'manifest.webmanifest',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => ![SHELL, DATA].includes(k)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.pathname.endsWith('/brands.json') || url.pathname.endsWith('/vehicles.json')) {                 // enseignes : réseau d'abord
    e.respondWith(fetch(req).then(r => { if (r.ok) { const c = r.clone(); caches.open(DATA).then(x => x.put(req, c)); } return r; }).catch(() => caches.match(req)));
    return;
  }
  if (url.pathname.includes('/exports/')) return;               // gros fichier : géré par IndexedDB
  if (url.hostname === 'data.economie.gouv.fr') {            // prix : réseau d'abord, cache en secours
    e.respondWith(fetch(req).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(DATA).then(c => c.put(req, copy)); }
      return r;
    }).catch(() => caches.match(req)));
  } else if (url.origin === location.origin) {               // coque : réseau d'abord, cache hors-ligne
    e.respondWith(fetch(req).then(r => { if (r.ok) { const c = r.clone(); caches.open(SHELL).then(x => x.put(req, c)); } return r; })   // réseau d'abord : les mises à jour apparaissent tout de suite
      .catch(() => caches.match(req, {ignoreSearch: true})));
  }
});
