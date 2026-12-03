// agent-hub service worker (hand-written, AD-21): caches the app shell, never /api.
// Navigations are network-first with the cached shell as offline fallback; other same-origin
// GETs (hashed build assets, icons, manifest) are cache-first and cached on first use.

const CACHE = "agent-hub-shell-v2";
const SHELL = [
  "/",
  "/m/",
  "/manifest.webmanifest",
  "/m/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
];

function isApi(url) {
  return url.pathname === "/api" || url.pathname.startsWith("/api/");
}

function isPhone(url) {
  return url.pathname === "/m" || url.pathname.startsWith("/m/");
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || isApi(url)) return; // straight to the network

  if (request.mode === "navigate") {
    // The phone entry (`/m`, `/m/…`) has its own shell; everything else is the desktop one.
    const shell = isPhone(url) ? "/m/" : "/";
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            // A phone deep link is answered with the desktop document: keep the phone shell.
            if (!isPhone(url) || url.pathname === "/m" || url.pathname === "/m/") {
              caches.open(CACHE).then((cache) => cache.put(shell, copy));
            }
          }
          return response;
        })
        .catch(() => caches.match(shell).then((cached) => cached ?? Response.error())),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ??
        fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        }),
    ),
  );
});

// Desktop notifications (E03 AD-57): the page shows them through this registration; a click
// closes the notification, focuses an app window and opens the request there, else opens a
// new window on it. Only `/attention/:id` paths are followed.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = event.notification.data?.path;
  if (typeof path !== "string" || !/^\/attention\/[^/]+$/.test(path)) return;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const client = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (!client) return self.clients.openWindow(path);
      return client
        .focus()
        .then((focused) => (focused ?? client).postMessage({ type: "open", path }))
        .catch(() => client.postMessage({ type: "open", path }));
    }),
  );
});
