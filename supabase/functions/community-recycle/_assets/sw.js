const CACHE_NAME = "recycling-hub-v2";

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const response = await fetch("./index.html");
    if (!response.ok) throw new Error("Could not load the app shell.");
    const html = await response.text();
    const urls = new Set([
      new URL("./", self.location.href).href,
      new URL("./index.html", self.location.href).href
    ]);

    for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const asset = new URL(match[1], self.location.href);
      if (asset.origin === self.location.origin && /\.(?:js|css|svg|webmanifest)$/.test(asset.pathname)) {
        urls.add(asset.href);
      }
    }

    const cache = await caches.open(CACHE_NAME);
    await cache.addAll([...urls]);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then(response => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put("./index.html", copy));
          return response;
        })
        .catch(() => caches.match("./index.html"))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => cached || fetch(request))
  );
});
