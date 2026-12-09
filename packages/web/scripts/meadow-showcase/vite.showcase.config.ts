import { resolve } from "node:path";
import { defineConfig } from "vite";
import { MEADOW_PIXI_GROUP, PRELOAD_HELPER_GROUP } from "../../meadow-chunks.ts";

/** Builds the showcase page with the client's own chunk grouping; `outDir` is set by `run.ts`. */
export default defineConfig({
  root: import.meta.dirname,
  logLevel: "warn",
  build: {
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(import.meta.dirname, "showcase.html"),
      output: { codeSplitting: { groups: [PRELOAD_HELPER_GROUP, MEADOW_PIXI_GROUP] } },
    },
  },
});
