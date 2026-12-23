// Service worker mínimo: deja la app abrirse sin red.
//   navegación -> red primero, y si falla la última copia guardada
//   resto      -> caché primero (los ficheros de Vite llevan hash en el nombre)
const CACHE = "i2i-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add("./")).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;

  const store = (response) => {
    if (response.ok) {
      const copy = response.clone();
      caches.open(CACHE).then((cache) => cache.put(request.mode === "navigate" ? "./" : request, copy));
    }
    return response;
  };

  if (request.mode === "navigate") {
    event.respondWith(fetch(request).then(store).catch(() => caches.match("./")));
    return;
  }
  event.respondWith(caches.match(request).then((hit) => hit ?? fetch(request).then(store)));
});
