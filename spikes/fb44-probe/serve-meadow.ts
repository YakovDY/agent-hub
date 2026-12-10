/**
 * FB-44 probe: builds `meadow-page/` with the client's chunk grouping and serves it on
 * 127.0.0.1:47890 with the core's exact CSP. Run from the repo root:
 *   node spikes/fb44-probe/serve-meadow.ts
 * Open http://127.0.0.1:47890/?n=30 in the host under test. Ctrl+C stops it.
 */
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { build } from "vite";
import { CONTENT_SECURITY_POLICY } from "../../packages/core/src/api/csp.ts";
import { MEADOW_PIXI_GROUP, PRELOAD_HELPER_GROUP } from "../../packages/web/meadow-chunks.ts";

const root = resolve(import.meta.dirname, "meadow-page");
const out = join(mkdtempSync(join(tmpdir(), "fb44-meadow-")), "dist");
await build({
  root,
  logLevel: "warn",
  configFile: false,
  build: {
    outDir: out,
    emptyOutDir: true,
    target: "es2022",
    rollupOptions: {
      input: join(root, "index.html"),
      output: { codeSplitting: { groups: [PRELOAD_HELPER_GROUP, MEADOW_PIXI_GROUP] } },
    },
  },
});

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};
const port = Number(process.env.PORT ?? 47890);
createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const path = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const file = normalize(join(out, path));
  const headers = { "content-security-policy": CONTENT_SECURITY_POLICY };
  if (!file.startsWith(out) || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404, headers);
    response.end("not found");
    return;
  }
  response.writeHead(200, { ...headers, "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  response.end(readFileSync(file));
}).listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}/?n=30`));
