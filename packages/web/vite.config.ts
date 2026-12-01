import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Dev only: the dev core (`npm run dev`) listens on 47800 + offset 100.
const DEV_CORE = "http://127.0.0.1:47900";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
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
