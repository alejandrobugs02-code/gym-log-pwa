// Service worker: la app tiene que abrir en el gimnasio aunque no haya señal.
// Estrategia: cache-first para el shell, con actualización en segundo plano.
// Los datos NO pasan por aquí — viven en IndexedDB.
//
// `CACHE` lleva un token de versión. `publish.ps1` lo reescribe con un hash del
// shell al copiar al mirror, así que cada despliegue estrena nombre de cache:
// `activate` purga el anterior y el iPhone recibe el shell nuevo al primer
// arranque en vez de servir el viejo desde disco. En desarrollo (`npm run
// serve`) queda `gym-dev`, que es correcto porque solo hay una versión.

const CACHE = 'gym-8c590e6578ea';
const SHELL = [
  './',
  './index.html',
  './app.css',
  './manifest.webmanifest',
  './src/main.js',
  './src/store.js',
  './src/event-log.js',
  './src/db.js',
  './src/model.js',
  './src/format.js',
  './src/catalog.js',
  './src/exercises.js',
  './src/library.js',
  './src/sync.js',
  './src/rescue.js',
  './src/rest-alert.js',
  './src/baremos.js',
  './src/liga.js',
  './src/liga-view.js',
  './src/medalla.js',
  './src/viewport-fix.js',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (ev) => {
  ev.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (ev) => {
  const { request } = ev;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  ev.respondWith(
    caches.match(request).then((hit) => {
      const fresh = fetch(request)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(request, copy));
          }
          return res;
        })
        .catch(() => hit);
      return hit || fresh;
    }),
  );
});

// Aviso de fin de descanso (src/rest-alert.js + gym-sync). El push llega vacío:
// el texto vive aquí. iOS exige mostrar una notificación por cada push.
self.addEventListener('push', (ev) => {
  ev.waitUntil(self.registration.showNotification('Descanso terminado', {
    body: 'Siguiente serie',
    tag: 'descanso',
    renotify: true,
    icon: './icons/icon-192.png',
  }));
});

self.addEventListener('notificationclick', (ev) => {
  ev.notification.close();
  ev.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => (
      wins.length ? wins[0].focus() : self.clients.openWindow('./')
    )),
  );
});
