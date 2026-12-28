// agent-hub service worker (hand-written, AD-21): caches the app shell, never /api.
// Navigations are network-first with the cached shell as fallback when offline or when the
// tunnel answers for a hub that is down (502 to 504, FB-116); other same-origin
// GETs (hashed build assets, icons, manifest) are cache-first and cached on first use.

const CACHE = "agent-hub-shell-v4";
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

// FB-106: the user's own interface is never cached or answered by this worker.
function isOwn(url) {
  return url.pathname === "/own" || url.pathname.startsWith("/own/");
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
  if (url.origin !== self.location.origin || isApi(url) || isOwn(url)) return; // to the network

  if (request.mode === "navigate") {
    // The phone entry (`/m`, `/m/…`) has its own shell; everything else is the desktop one.
    const shell = isPhone(url) ? "/m/" : "/";
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.status >= 502 && response.status <= 504) {
            return caches.match(shell).then((cached) => cached ?? response);
          }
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

// Push alerts and notification clicks (E06 AD-74, E03 AD-57) live in sw-push.js, which
// vitest drives with a fake `self`. The browser re-checks an imported script with the worker.
importScripts("/sw-push.js");
