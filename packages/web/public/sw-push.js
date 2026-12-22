// agent-hub service worker, push part (E06 AD-74): the `push` and `notificationclick` handlers,
// imported by sw.js with importScripts so that vitest can drive them with a fake `self`.
//
// A push carries {v, t, id} and nothing else; the title is fixed here and there is no body.
// The tag is the request id, so a re-sent push replaces the first and the page can close the
// notification when the request is answered. A tap opens the request through the hub (the page
// signs in with the device key and fetches it over the tunnel).

// These titles mirror `sw.attentionTitle`, `sw.testTitle` and `sw.accountTitle` of src/i18n/uk.ts; the service
// worker cannot import it, and src/i18n/static-files.test.ts keeps the copies equal.
const ATTENTION_TITLE = "Агенту потрібна увага";
const TEST_TITLE = "Пробне сповіщення від хаба";
const ACCOUNT_TITLE = "Агент не може працювати: потрібен вхід в акаунт";
const ID = /^[A-Za-z0-9_-]{1,64}$/;
// Paths a click may open: a request in either layout, or a layout's start page.
const OPENABLE = /^(?:\/attention\/[A-Za-z0-9_%-]+|\/m\/a\/[A-Za-z0-9_%-]+|\/|\/m\/)$/;

// The layout the user turned alerts on from, kept in the device record (`alerts`).
function readAlertsLayout() {
  return new Promise((resolve) => {
    try {
      const request = self.indexedDB.open("agent-hub");
      // Never create the database here: the page owns its schema.
      request.onupgradeneeded = () => request.transaction.abort();
      request.onerror = () => resolve(null);
      request.onsuccess = () => {
        const db = request.result;
        try {
          const get = db.transaction("device", "readonly").objectStore("device").get("self");
          get.onsuccess = () => {
            db.close();
            resolve(get.result?.alerts === "desktop" ? "desktop" : null);
          };
          get.onerror = () => {
            db.close();
            resolve(null);
          };
        } catch {
          db.close();
          resolve(null);
        }
      };
    } catch {
      resolve(null);
    }
  });
}

function parsePush(event) {
  try {
    const data = event.data ? event.data.json() : null;
    if (
      data &&
      typeof data === "object" &&
      (data.t === "attention" || data.t === "test" || data.t === "account")
    ) {
      return { t: data.t, id: typeof data.id === "string" && ID.test(data.id) ? data.id : null };
    }
  } catch {
    // Data that does not parse still shows the fixed title below.
  }
  return { t: "attention", id: null };
}

self.addEventListener("push", (event) => {
  const { t, id } = parsePush(event);
  const options = { data: { id, t }, requireInteraction: false };
  if (id) options.tag = id;
  event.waitUntil(
    self.registration.showNotification(
      t === "test" ? TEST_TITLE : t === "account" ? ACCOUNT_TITLE : ATTENTION_TITLE,
      options,
    ),
  );
});

// FB-106: a window of the user's own interface does not know how to open a request.
function isOwnWindow(client) {
  const path = new URL(client.url).pathname;
  return path === "/own" || path.startsWith("/own/");
}

function isPhoneWindow(client) {
  const path = new URL(client.url).pathname;
  return path === "/m" || path.startsWith("/m/");
}

// A tap closes the notification, then focuses a window of the right layout and asks it to open
// the path, else opens a new window on it. A notification from the page (E03 AD-57) carries
// `data.path`; a push carries `data.id`, and the layout comes from the device record.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  event.waitUntil(
    (async () => {
      let path = typeof data.path === "string" ? data.path : null;
      if (path === null && typeof data.t === "string") {
        const desktop = (await readAlertsLayout()) === "desktop";
        const request = data.t === "attention" && typeof data.id === "string" && ID.test(data.id);
        if (request) path = desktop ? `/attention/${data.id}` : `/m/a/${data.id}`;
        else path = desktop ? "/" : "/m/";
      }
      if (path === null || !OPENABLE.test(path)) return;
      const phone = path === "/m/" || path.startsWith("/m/a/");
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const client = windows.find(
        (w) =>
          new URL(w.url).origin === self.location.origin &&
          !isOwnWindow(w) &&
          isPhoneWindow(w) === phone,
      );
      if (!client) return self.clients.openWindow(path);
      try {
        const focused = await client.focus();
        (focused ?? client).postMessage({ type: "open", path });
      } catch {
        client.postMessage({ type: "open", path });
      }
    })(),
  );
});
