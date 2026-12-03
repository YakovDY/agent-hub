// Must stay the first import: zod reads `jitless` when a schema is built (AD-80, no eval under CSP).
import "./zod-jitless.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { session } from "./auth/session.ts";
import { openPathOf } from "./notify/desktop.ts";
import { navigate } from "./router.ts";
import "./styles.css";

// Load this browser's device record (IndexedDB) and sign in; the shell renders meanwhile.
void session.start();

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

// A clicked desktop notification (E03 AD-57): the service worker focuses this window and asks
// it to open the request.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (event) => {
    const path = openPathOf(event.data);
    if (path) navigate(path);
  });
}

// The service worker caches the app shell only, never /api. Dev (Vite) runs without it.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // An unavailable service worker only costs offline start; the shell still works.
    });
  });
}
