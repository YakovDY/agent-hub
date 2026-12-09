/**
 * npm run meadow:showcase (E05 story 5): builds the showcase page with the client's chunk grouping
 * and serves it on 127.0.0.1 only (a random port) with the exact core `CONTENT_SECURITY_POLICY`.
 * Prints the URL and does not open a browser; Ctrl+C stops it. A manual acceptance aid: the page
 * shows every atlas row and the real meadow over a scripted roster. No core, no network beyond
 * this server.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { build } from "vite";
import { CONTENT_SECURITY_POLICY } from "../../../core/src/api/csp.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

const work = mkdtempSync(join(tmpdir(), "meadow-showcase-"));
const out = join(work, "dist");

await build({
  configFile: join(import.meta.dirname, "vite.showcase.config.ts"),
  build: { outDir: out },
});

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const path = url.pathname === "/" ? "/showcase.html" : decodeURIComponent(url.pathname);
  const file = normalize(join(out, path));
  if (!file.startsWith(out) || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404, { "content-security-policy": CONTENT_SECURITY_POLICY });
    response.end("not found");
    return;
  }
  response.writeHead(200, {
    "content-type": TYPES[extname(file)] ?? "application/octet-stream",
    "content-security-policy": CONTENT_SECURITY_POLICY,
  });
  response.end(readFileSync(file));
});

const stop = (): void => {
  server.close();
  rmSync(work, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

// Port 0: a random free port, on the loopback interface only.
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  console.log(`meadow:showcase: http://127.0.0.1:${port}/  (Ctrl+C to stop)`);
});
