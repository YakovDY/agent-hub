import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { MEADOW_PIXI_GROUP, PRELOAD_HELPER_GROUP, SCHEMAS_GROUP } from "./meadow-chunks.ts";

// Dev only: the dev core (`npm run dev`) listens on 47800 + offset 100.
const DEV_CORE = "http://127.0.0.1:47900";

export default defineConfig({
  plugins: [react()],
  build: {
    // FB-43: the themes use native `light-dark()` (Chrome 123, Safari 17.5, Firefox 120); the
    // devices the hub targets all meet that, so the CSS is not lowered to a variable fallback.
    cssTarget: ["chrome123", "safari17.5", "firefox120"],
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      // Two entries of one client: the desktop shell and the phone entry `/m/` (AD-73).
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        m: resolve(import.meta.dirname, "m/index.html"),
      },
      output: {
        // PixiJS and its dependencies in `meadow-pixi*` chunks only (AD-83, AD-84).
        codeSplitting: { groups: [PRELOAD_HELPER_GROUP, MEADOW_PIXI_GROUP, SCHEMAS_GROUP] },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    proxy: {
      // HTTP and the event WebSocket. The core checks Host and, on upgrades, Origin against
      // its own port, so both are rewritten to the dev core's origin.
      "/api": {
        target: DEV_CORE,
        ws: true,
        changeOrigin: true,
        headers: { origin: DEV_CORE },
      },
    },
  },
});
