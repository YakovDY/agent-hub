// Must stay the first import: zod reads `jitless` when a schema is built (AD-80, no eval under CSP).
import "./zod-jitless.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { session } from "./auth/session.ts";
import { openPathOf } from "./notify/desktop.ts";
import { deviceSignals, phonePairRedirect } from "./phone/device.ts";
import { applyPhoneHead, isPhonePath } from "./phone/routes.ts";
import { Root } from "./Root.tsx";
import { navigate } from "./router.ts";
import { applyTheme, readThemeChoice } from "./theme/theme.ts";
import "./theme/tokens.css";
import "./styles.css";

// The shared pairing link (`/pair#code=…`, FB-19) opened on a phone goes to the phone app's
// pairing page with its code, so the phone pairs as `phone` and lands in `/m/`.
const phonePair = phonePairRedirect(window.location, deviceSignals());
if (phonePair) window.history.replaceState(null, "", phonePair);

// A deep link (`/m/s/…`) gets the root shell: point it at the phone manifest and title.
if (isPhonePath(window.location.pathname)) applyPhoneHead(document);

// Load this browser's device record (IndexedDB) and sign in; the shell renders meanwhile.
void session.start();

// FB-43: this device's theme and mode as classes on <html> before the first render.
applyTheme(readThemeChoice());

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Root />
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
