/**
 * `sw.js` driven with a fake `self` and `caches` (FB-106): it never answers for `/own`, and the
 * shell it keeps for `/` stays the standard one.
 */
import { describe, expect, it, vi } from "vitest";
import swSource from "../../public/sw.js?raw";

const ORIGIN = "http://localhost:47800";

function worker(
  answer: (url: string) => Response | Promise<Response>,
  match: () => Promise<Response | undefined> = async () => undefined,
) {
  const handlers = new Map<string, (event: unknown) => void>();
  const stored: string[] = [];
  const precached: string[] = [];
  const deleted: string[] = [];
  const cache = {
    addAll: async (paths: string[]) => {
      precached.push(...paths);
    },
    put: async (key: string | { url: string }) => {
      stored.push(typeof key === "string" ? key : key.url);
    },
  };
  const caches = {
    open: async () => cache,
    keys: async () => ["agent-hub-shell-v3", "agent-hub-shell-v4"],
    delete: async (key: string) => deleted.push(key),
    match,
  };
  const scope = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, handler: (event: unknown) => void) =>
      handlers.set(type, handler),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const fetch = vi.fn(async (request: { url: string }) => answer(request.url));
  new Function("self", "caches", "fetch", "importScripts", swSource)(
    scope,
    caches,
    fetch,
    () => {},
  );

  async function lifecycle(type: "install" | "activate") {
    let waited: Promise<unknown> = Promise.resolve();
    handlers.get(type)?.({
      waitUntil: (promise: Promise<unknown>) => {
        waited = promise;
      },
    });
    await waited;
  }
  /** The response the worker gives, or null when it leaves the request to the network. */
  async function request(path: string, mode = "navigate"): Promise<Response | null> {
    let answered: Promise<Response> | null = null;
    handlers.get("fetch")?.({
      request: { method: "GET", url: `${ORIGIN}${path}`, mode },
      respondWith: (promise: Promise<Response>) => {
        answered = promise;
      },
    });
    const response = answered === null ? null : await (answered as Promise<Response>);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return response;
  }
  return { lifecycle, request, stored, precached, deleted, fetch };
}

const page = () => new Response("page", { status: 200 });

describe("sw.js and /own (FB-106)", () => {
  it("leaves every request under /own to the network and keeps nothing of it", async () => {
    const sw = worker(page);
    for (const [path, mode] of [
      ["/own", "navigate"],
      ["/own/", "navigate"],
      ["/own/settings", "navigate"],
      ["/own/app.js", "cors"],
      ["/own/style.css", "no-cors"],
    ] as const) {
      expect(await sw.request(path, mode), path).toBeNull();
    }
    expect(sw.fetch).not.toHaveBeenCalled();
    expect(sw.stored).toEqual([]);
  });

  it("still keeps the standard shell for /, also from a path that only starts like /own", async () => {
    const sw = worker(page);
    expect(await sw.request("/")).not.toBeNull();
    expect(await sw.request("/owner")).not.toBeNull();
    expect(sw.stored).toEqual(["/", "/"]);
  });

  it("does not keep the redirect of / to /own/", async () => {
    // A navigation's redirect reaches the worker as an opaque response: not `ok`.
    const sw = worker(() => ({ ok: false, type: "opaqueredirect" }) as Response);
    await sw.request("/");
    expect(sw.stored).toEqual([]);
  });

  it("precaches / as the standard shell and drops the older cache", async () => {
    const sw = worker(page);
    await sw.lifecycle("install");
    await sw.lifecycle("activate");
    // `addAll` asks without `Accept: text/html`, so the core answers the standard shell.
    expect(sw.precached).toContain("/");
    expect(sw.deleted).toEqual(["agent-hub-shell-v3"]);
  });
});

describe("sw.js and a hub that is down behind the tunnel (FB-116)", () => {
  it("answers a navigation from the cache instead of the tunnel's 502", async () => {
    const down = () => new Response("bad gateway", { status: 502 });
    // Nothing cached: the tunnel's answer is all there is.
    expect((await worker(down).request("/"))?.status).toBe(502);
    const cached = worker(down, async () => new Response("shell", { status: 200 }));
    expect((await cached.request("/"))?.status).toBe(200);
  });
});
