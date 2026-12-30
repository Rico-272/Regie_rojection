/* Service worker — garde l'app en cache pour l'installer comme outil web et y accéder hors-ligne.
   Après une mise à jour des fichiers, change la version ci-dessous (v1 -> v2) pour rafraîchir le cache. */
const CACHE = 'regie-projection-v3';
const ASSETS = [
  './', './index.html', './output.html', './regie.html', './style.css', './common.js', './app.js', './output.js', './regie.js',
  './manifest.webmanifest', './icon-192.png', './icon-512.png', './favicon-32.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  /* Pages HTML : réseau d'abord (pour avoir les mises à jour), cache sinon */
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).then((res) => {
        if (res && res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
        return res;
      }).catch(() => caches.match(req, { ignoreSearch: true }).then((c) => c || caches.match('./index.html')))
    );
    return;
  }

  /* Le reste : cache d'abord, réseau en secours */
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      const network = fetch(req).then((res) => {
        if (res && res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
        return res;
      });
      return cached || network;
    })
  );
});
