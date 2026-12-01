import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { session } from "./auth/session.ts";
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

// The service worker caches the app shell only, never /api. Dev (Vite) runs without it.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // An unavailable service worker only costs offline start; the shell still works.
    });
  });
}
