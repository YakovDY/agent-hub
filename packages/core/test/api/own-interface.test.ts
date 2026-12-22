/**
 * FB-106: one's own interface at `/own/`: every row of the address table, what never leaves the
 * folder, and the guards that stay as they are.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkInterfaceFolder, type InterfaceCheck } from "@agent-hub/platform/interface-folder";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { posixOnly } from "../../../../test-support/platform.ts";
import { ownPathSegments } from "../../src/api/own-interface.ts";
import { CONTENT_SECURITY_POLICY } from "../../src/api/server.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";

const STANDARD = "<!doctype html><title>standard</title>";
const OWN = "<!doctype html><title>own</title>";
const SECRET = "TOP-SECRET";
const PAGE = { accept: "text/html,application/xhtml+xml,*/*;q=0.8" };

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

let base: string;
let ui: string;
let webDist: string;
let api: TestApi;

function state(): InterfaceCheck {
  return checkInterfaceFolder(ui, {
    homeDir: join(base, "home"),
    stateDir: join(base, "state"),
    installDir: join(base, "install"),
  });
}

/** A request over the wire with the path sent exactly as written. */
function get(path: string, headers: Record<string, string> = {}, method = "GET"): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port: api.port(),
        path,
        method,
        headers: { host: api.host, ...headers },
      },
      (response) => {
        let body = "";
        response.on("data", (chunk) => {
          body += String(chunk);
        });
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body }),
        );
      },
    );
    request.on("error", reject);
    request.end();
  });
}

async function start(options: { web?: boolean; own?: boolean } = {}): Promise<void> {
  api = await createTestApi({
    listen: true,
    ...(options.web === false ? {} : { webDist }),
    ...(options.own === false ? {} : { ownInterface: state }),
  });
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "ah-own-"));
  ui = join(base, "home", "ui");
  webDist = join(base, "web");
  for (const dir of [join(ui, "assets"), webDist, join(base, "state")]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(webDist, "index.html"), STANDARD);
  writeFileSync(join(webDist, "sw.js"), "// sw");
  writeFileSync(join(ui, "index.html"), OWN);
  writeFileSync(join(ui, "app.js"), "export {};");
  writeFileSync(join(ui, "assets", "style.css"), "body{}");
  writeFileSync(join(ui, "a b.txt"), "spaced");
  writeFileSync(join(ui, "100%.txt"), "percent");
  writeFileSync(join(ui, ".env"), SECRET);
  mkdirSync(join(ui, ".hidden"));
  writeFileSync(join(ui, ".hidden", "key.txt"), SECRET);
  writeFileSync(join(base, "home", "secret.txt"), SECRET);
});
afterEach(async () => {
  await api?.close();
  api = undefined as unknown as TestApi;
  rmSync(base, { recursive: true, force: true });
});

describe("a usable folder", () => {
  beforeEach(() => start());

  it("sends the page / to /own/, and nothing else", async () => {
    for (const path of ["/", "/?x=1"]) {
      const answer = await get(path, PAGE);
      expect(answer.status, path).toBe(302);
      expect(answer.headers.location).toBe("/own/");
      expect(answer.headers["cache-control"]).toBe("no-store");
    }
    expect((await get("/", PAGE, "HEAD")).status).toBe(302);
    // Not a page (the service worker's precache, a script): the standard shell.
    expect((await get("/", { accept: "*/*" })).body).toBe(STANDARD);
    expect((await get("/")).body).toBe(STANDARD);
  });

  it("keeps the standard interface at every other address", async () => {
    for (const path of ["/pair", "/settings", "/sessions/x", "/attention/y", "/m/", "/m/a/z"]) {
      const answer = await get(path, PAGE);
      expect(answer.status, path).toBe(200);
      expect(answer.body, path).toBe(STANDARD);
    }
    expect((await get("/index.html", PAGE)).body).toBe(STANDARD);
    expect((await get("/sw.js")).body).toBe("// sw");
    expect((await get("/m/?ui=standard", PAGE)).body).toBe(STANDARD);
    expect((await get("/owner", PAGE)).body).toBe(STANDARD);
  });

  it("serves the folder's files with no-cache, an ETag and the same CSP", async () => {
    for (const [path, type, body] of [
      ["/own/", "text/html", OWN],
      ["/own/index.html", "text/html", OWN],
      ["/own/app.js", "javascript", "export {};"],
      ["/own/assets/style.css?v=2", "text/css", "body{}"],
      ["/own/a%20b.txt", "text/plain", "spaced"],
      ["/own/100%25.txt", "text/plain", "percent"],
    ] as const) {
      const answer = await get(path);
      expect(answer.status, path).toBe(200);
      expect(answer.body, path).toBe(body);
      expect(String(answer.headers["content-type"]), path).toContain(type);
      expect(answer.headers["cache-control"], path).toBe("no-cache");
      expect(answer.headers.etag, path).toBeTruthy();
      expect(answer.headers["content-security-policy"]).toBe(CONTENT_SECURITY_POLICY);
      expect(answer.headers["x-content-type-options"]).toBe("nosniff");
      expect(answer.headers["service-worker-allowed"]).toBeUndefined();
      expect(answer.headers["access-control-allow-origin"]).toBeUndefined();
    }
    const etag = String((await get("/own/app.js")).headers.etag);
    expect((await get("/own/app.js", { "if-none-match": etag })).status).toBe(304);
    writeFileSync(join(ui, "app.js"), "export const rebuilt = 1;");
    expect((await get("/own/app.js", { "if-none-match": etag })).body).toContain("rebuilt");
  });

  it("answers its client routes with index.html and a missing file with 404", async () => {
    for (const path of ["/own/sessions/abc", "/own/assets/", "/own/assets"]) {
      expect((await get(path, PAGE)).body, path).toBe(OWN);
    }
    for (const path of ["/own/none.js", "/own/assets/none.png"]) {
      expect((await get(path)).status, path).toBe(404);
    }
    const slash = await get("/own?x=1", PAGE);
    expect(slash.status).toBe(302);
    expect(slash.headers.location).toBe("/own/?x=1");
    expect((await get("/own/app.js", {}, "POST")).status).toBe(404);
  });

  it("lets nothing outside the folder and no dot file through", async () => {
    for (const path of [
      "/own/.env",
      "/own/%2eenv",
      "/own/.hidden/key.txt",
      "/own/%2Ehidden/key.txt",
      "/own/../secret.txt",
      "/own/%2e%2e/secret.txt",
      "/own/..%2fsecret.txt",
      "/own/%2e%2e%2fsecret.txt",
      "/own/..%5csecret.txt",
      "/own/..\\secret.txt",
      "/own/assets/../../secret.txt",
      "/own/assets%2f..%2f..%2fsecret.txt",
      "/own/%252e%252e/secret.txt",
      "/own//..//secret.txt",
      "/own/C:%5cwindows%5cwin.ini",
      "/own/app.js::$DATA",
      "/own/app.js%00.png",
      "/own/.env.",
      "/%6Fwn/.env",
      "/%6Fwn/app.js",
    ]) {
      const answer = await get(path);
      expect(answer.body, path).not.toContain(SECRET);
      // Index.html for a harmless spelling is fine; a file from elsewhere is not.
      if (answer.status === 200) expect([OWN, STANDARD], path).toContain(answer.body);
    }
  });

  posixOnly("symlinks need rights on Windows").it("follows no link out of the folder", async () => {
    symlinkSync(join(base, "home", "secret.txt"), join(ui, "out.txt"));
    symlinkSync(join(base, "home"), join(ui, "outdir"));
    symlinkSync(join(ui, ".env"), join(ui, "env.txt"));
    // A file whose own name spells a way out, to a link that leads out.
    symlinkSync(join(base, "home", "secret.txt"), join(ui, "x.lnk"));
    writeFileSync(join(ui, "x%2elnk"), "literal");
    writeFileSync(join(ui, "q#?.txt"), "marks");
    for (const path of ["/own/out.txt", "/own/outdir/secret.txt", "/own/env.txt", "/own/x.lnk"]) {
      const answer = await get(path);
      expect(answer.status, path).toBe(404);
      expect(answer.body, path).not.toContain(SECRET);
    }
    expect((await get("/own/x%252elnk")).body).toBe("literal");
    expect((await get("/own/q%23%3F.txt")).body).toBe("marks");
  });

  it("brings the standard interface back with ?ui=standard and drops it with ?ui=own", async () => {
    const set = await get("/?ui=standard", PAGE);
    expect(set.status).toBe(302);
    expect(set.headers.location).toBe("/");
    const cookie = String(set.headers["set-cookie"]);
    expect(cookie).toBe("agent_hub_ui=standard; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000");
    const chosen = await get("/", { ...PAGE, cookie: "a=1; agent_hub_ui=standard" });
    expect(chosen.status).toBe(200);
    expect(chosen.body).toBe(STANDARD);
    // The own interface itself stays where it is.
    expect((await get("/own/", { cookie: "agent_hub_ui=standard" })).body).toBe(OWN);
    const cleared = await get("/?ui=own", PAGE);
    expect(String(cleared.headers["set-cookie"])).toContain("Max-Age=0");
    expect((await get("/", PAGE)).status).toBe(302);
  });

  it("guards host and origin as everywhere", async () => {
    for (const path of ["/own/", "/own/app.js", "/?ui=standard", "/"]) {
      const foreignHost = await get(path, { host: "evil.example" });
      expect(foreignHost.status, path).toBe(421);
      expect(foreignHost.headers["set-cookie"]).toBeUndefined();
      expect((await get(path, { origin: "http://evil.example" })).status, path).toBe(421);
    }
    const loopback = await get("/own/", { ...PAGE, host: `127.0.0.1:${api.port()}` });
    expect(loopback.headers.location).toBe(`http://localhost:${api.port()}/own/`);
  });

  it("answers 503 and the standard page once index.html is gone", async () => {
    rmSync(join(ui, "index.html"));
    for (const path of ["/own/", "/own/app.js", "/own/sessions/x"]) {
      const answer = await get(path);
      expect(answer.status, path).toBe(503);
      expect(answer.body).toContain("it has no readable index.html");
      expect(answer.body).toContain("agent-hub interface show");
      expect(answer.body).toContain('href="/?ui=standard"');
      expect(answer.body).not.toContain(base);
      expect(answer.headers["cache-control"]).toBe("no-store");
    }
    expect((await get("/", PAGE)).body).toBe(STANDARD);
    writeFileSync(join(ui, "index.html"), OWN);
    expect((await get("/", PAGE)).status).toBe(302);
  });

  it("stops serving a folder that became a source folder", async () => {
    writeFileSync(join(ui, "package.json"), "{}");
    expect((await get("/own/app.js")).status).toBe(503);
  });

  it("shows interfaceDir and the folder's path in no API body, and no command sets it", async () => {
    await api.close();
    const routes: string[] = [];
    api = await createTestApi({
      listen: true,
      webDist,
      ownInterface: state,
      onRoute: (method, url) => {
        if (method === "GET" && url.startsWith("/api/") && url !== "/api/v1/events") {
          routes.push(url);
        }
      },
    });
    const device = await pairedDevice(api);
    expect(routes.length).toBeGreaterThan(10);
    for (const route of routes) {
      const answer = await api.app.inject({
        method: "GET",
        url: route.replace(/:[A-Za-z]+/g, "x"),
        headers: { host: api.host, authorization: `Bearer ${device.token}` },
      });
      expect(answer.body, route).not.toContain("interfaceDir");
      expect(answer.body, route).not.toContain(ui);
    }
  });
});

describe("no folder, or no built web client", () => {
  it("leaves / as it was and answers /own/ with the reason", async () => {
    await start({ own: false });
    expect((await get("/", PAGE)).body).toBe(STANDARD);
    const own = await get("/own/", PAGE);
    expect(own.status).toBe(503);
    expect(own.body).toContain("no folder is set");
    expect((await get("/?ui=standard", PAGE)).headers.location).toBe("/");
  });

  it("serves the folder also when the standard client is not built", async () => {
    await start({ web: false });
    expect((await get("/own/app.js")).body).toBe("export {};");
  });
});

describe("own path segments", () => {
  it("decodes a plain path", () => {
    expect(ownPathSegments("assets//app%20x.js")).toEqual(["assets", "app x.js"]);
    expect(ownPathSegments("")).toEqual([]);
  });

  it("refuses dot files, separators, colons, broken encodings and Windows spellings", () => {
    for (const rest of [
      "..",
      "%2e%2e/x",
      ".git/config",
      "a%2fb",
      "a%5cb",
      "a\\b",
      "C:/x",
      "a::$DATA",
      "a%00",
      "%zz",
      "name.",
      "name%20",
    ]) {
      expect(ownPathSegments(rest, "win32"), rest).toBeNull();
    }
    for (const rest of ["CON", "nul.txt", "com1.js"]) {
      expect(ownPathSegments(rest, "win32"), rest).toBeNull();
      expect(ownPathSegments(rest, "linux"), rest).toEqual([rest]);
    }
  });
});
