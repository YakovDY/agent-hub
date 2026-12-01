import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ErrorCodes, type Meta } from "@agent-hub/contract";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import type { Logger } from "../log.ts";
import { ApiError, installErrorHandling, isApiPath } from "./errors.ts";

/** Request bodies above this are refused with 400 `bad_request` (arch-epic Limits). */
export const BODY_LIMIT_BYTES = 64 * 1024;

/** `packages/web/dist/`, from both `src/api/` and `dist/api/`. */
export const DEFAULT_WEB_DIST = fileURLToPath(new URL("../../../web/dist/", import.meta.url));

export interface ApiContext {
  meta: () => Meta;
  log: Logger;
  /** Built web client; when it has no `index.html`, non-`/api` paths answer 503. */
  webDist?: string;
}

/** Files that must be revalidated on every load so a new build is picked up. */
const NO_CACHE_FILES = new Set(["index.html", "sw.js", "manifest.webmanifest"]);

/**
 * Watches an unconsumed request body and resolves true as soon as it passes the cap, false
 * when it ends (or fails) under it. Listeners are removed once decided; the stream keeps
 * flowing, so Node discards whatever else arrives.
 */
function bodyExceedsLimit(
  raw: NodeJS.ReadableStream & { readableEnded?: boolean },
): Promise<boolean> {
  if (raw.readableEnded) return Promise.resolve(false);
  return new Promise((resolve) => {
    let total = 0;
    const decide = (over: boolean) => {
      raw.off("data", onData);
      raw.off("end", onEnd);
      raw.off("error", onEnd);
      resolve(over);
    };
    const onData = (chunk: Buffer | string) => {
      total += chunk.length;
      if (total > BODY_LIMIT_BYTES) decide(true);
    };
    const onEnd = () => decide(false);
    raw.on("data", onData);
    raw.on("end", onEnd);
    raw.on("error", onEnd);
  });
}

/** Last path segment has a file extension (`/assets/x.js`), unlike client routes. */
function looksLikeFile(url: string): boolean {
  const path = url.split("?", 1)[0] ?? "";
  return /\.[A-Za-z0-9]+$/.test(path.split("/").at(-1) ?? "");
}

/** The interface API on the API port: `/api/meta`, the error envelope and the web client. */
export async function buildApi(ctx: ApiContext): Promise<FastifyInstance> {
  // `return503OnClosing` would answer with Fastify's own body, outside the error envelope;
  // requests that still arrive while closing are served normally instead.
  const app = Fastify({ logger: false, bodyLimit: BODY_LIMIT_BYTES, return503OnClosing: false });
  installErrorHandling(app, ctx.log);

  // A declared length is refused before any routing, for every method and path.
  app.addHook("onRequest", async (request) => {
    const declared = Number(request.headers["content-length"] ?? 0);
    if (declared > BODY_LIMIT_BYTES) {
      throw new ApiError(400, ErrorCodes.badRequest, "Request body exceeds 64 KiB.");
    }
  });

  app.get("/api/meta", async () => ctx.meta());

  const webDist = ctx.webDist ?? DEFAULT_WEB_DIST;
  const webBuilt = existsSync(join(webDist, "index.html"));
  if (webBuilt) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: "/",
      // Files are looked up per request, so a rebuild while the core runs serves the new
      // index.html with its new hashed assets; missing files fall through to the handler below.
      wildcard: true,
      index: ["index.html"],
      setHeaders(reply, path) {
        const name = path.split("/").at(-1) ?? "";
        if (NO_CACHE_FILES.has(name)) reply.header("cache-control", "no-cache");
      },
    });
  } else {
    ctx.log.warn("web_not_built", {});
  }

  app.setNotFoundHandler(async (request, reply) => {
    // Unrouted requests skip body parsing, so a streamed body (no declared length) is
    // measured here: over the cap it is 400 `bad_request` on every path, like a declared one.
    if (await bodyExceedsLimit(request.raw)) {
      throw new ApiError(400, ErrorCodes.badRequest, "Request body exceeds 64 KiB.");
    }
    if (isApiPath(request.url)) {
      throw new ApiError(404, ErrorCodes.notFound, "Unknown API path.");
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      throw new ApiError(404, ErrorCodes.notFound, "Not found.");
    }
    // A missing file (old hashed asset, typo'd icon) must not get the shell: the service
    // worker would cache that HTML under the asset URL.
    if (looksLikeFile(request.url)) {
      throw new ApiError(404, ErrorCodes.notFound, "Not found.");
    }
    if (!webBuilt) {
      return reply
        .code(503)
        .type("text/plain; charset=utf-8")
        .send("agent-hub web client is not built. Run `npm run build`.\n");
    }
    // Client-side routes: every extension-less non-/api path gets the shell.
    return reply.header("cache-control", "no-cache").sendFile("index.html");
  });

  return app;
}
