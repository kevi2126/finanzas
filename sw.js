// Service worker: permite usar la app sin internet una vez instalada.
const CACHE = 'finanzas-ruta-v12';
const FILES = ['./', './index.html', './schedule.js', './manifest.webmanifest',
  './icon-192.png', './icon-512.png', './icon-maskable.png', './apple-touch-icon.png',
  './ruta.html', './ruta-opt.js', './etiqueta.js', './vendor/leaflet/leaflet.js', './vendor/leaflet/leaflet.css'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Red primero (para recibir actualizaciones), cache si no hay conexion.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  // Mapas, direcciones y tiempos de manejo (otros servidores) van directo a internet.
  if (new URL(e.request.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request).then(r => {
      const copy = r.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match(e.request.url.includes('ruta.html') ? './ruta.html' : './index.html')))
  );
});
