// Service worker de Red Valor: hace la página instalable como app y guarda
// en caché solo los archivos estáticos (estilos, scripts, logo e íconos).
// Las páginas y los datos de cobranza SIEMPRE se piden a la red: nada de
// saldos ni pagos se queda guardado en el celular.
const CACHE = 'redvalor-estaticos-v1';
const ESTATICOS = [
  '/style.css',
  '/app.js',
  '/logo.jpg',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-180.png',
  '/icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ESTATICOS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (!ESTATICOS.includes(url.pathname)) return; // Todo lo demás va directo a la red.
  // Estáticos: responder desde caché y refrescar en segundo plano.
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(event.request);
      const network = fetch(event.request)
        .then((res) => { if (res.ok) cache.put(event.request, res.clone()); return res; })
        .catch(() => cached);
      return cached || network;
    })
  );
});
