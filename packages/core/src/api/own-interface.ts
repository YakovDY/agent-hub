/**
 * FB-106: the user's own interface at `/own/`, served from a local folder beside the standard
 * one, which keeps all its addresses. `/` opened as a page goes to `/own/` while the folder is
 * usable; `/?ui=standard` (a cookie, a choice of view and never a right) always brings the
 * standard one back. `/own/` is served without sign-in, so only regular files whose real path is
 * inside the folder, none of them starting with a dot, ever leave through it.
 */
import { relative, sep } from "node:path";
import { ErrorCodes } from "@agent-hub/contract";
import { type InterfaceCheck, interfaceFile } from "@agent-hub/platform/interface-folder";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ApiError } from "./errors.ts";

/** Remembers in one browser that the user wants the standard interface. */
export const UI_COOKIE = "agent_hub_ui";
const COOKIE_YEAR_S = 31_536_000;
const NOT_SET: InterfaceCheck = { ok: false, problem: "no folder is set" };

/**
 * The file path of a request under `/own/` (still percent-encoded), as decoded segments, or null
 * when any part could name something else than a plain file inside the folder.
 */
export function ownPathSegments(
  rest: string,
  platform: string = process.platform,
): string[] | null {
  const segments: string[] = [];
  for (const raw of rest.split("/")) {
    if (raw === "") continue;
    let part: string;
    try {
      part = decodeURIComponent(raw);
    } catch {
      return null;
    }
    // Separators, drive and stream colons, control characters; `.`, `..` and dot files; the
    // trailing dots and spaces that Windows drops from a name.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is refused
    if (/[/\\:\u0000-\u001f]/.test(part) || part.startsWith(".") || /[. ]$/.test(part)) {
      return null;
    }
    if (platform === "win32" && /^(con|prn|aux|nul|com\d|lpt\d) *(\.|$)/i.test(part)) return null;
    segments.push(part);
  }
  return segments;
}

function pathOf(url: string): string {
  return url.split("?", 1)[0] ?? "";
}

function notFound(): ApiError {
  return new ApiError(404, ErrorCodes.notFound, "Not found.");
}

/** The 503 of `/own/`: the reason (it names no path), what to run, and the way back. */
function unusable(reply: FastifyReply, problem: string): FastifyReply {
  return reply
    .code(503)
    .header("cache-control", "no-store")
    .type("text/html; charset=utf-8")
    .send(
      '<!doctype html>\n<meta charset="utf-8">\n' +
        '<meta name="viewport" content="width=device-width">\n<title>agent-hub</title>\n' +
        `<p>This interface cannot be shown: ${problem}.</p>\n` +
        "<p>On the computer that runs the hub: <code>agent-hub interface show</code></p>\n" +
        '<p><a href="/?ui=standard">Open the standard interface</a></p>\n',
    );
}

/** `/?ui=standard|own`, and the redirect of the page `/` to `/own/`. Runs after the host guard. */
function chooseInterface(
  request: FastifyRequest,
  reply: FastifyReply,
  state: () => InterfaceCheck,
): FastifyReply | undefined {
  if (request.method !== "GET" && request.method !== "HEAD") return;
  if (pathOf(request.url) !== "/") return;
  const ui = new URLSearchParams(request.url.slice(1)).get("ui");
  if (ui === "standard" || ui === "own") {
    const age = ui === "standard" ? COOKIE_YEAR_S : 0;
    return reply
      .header("set-cookie", `${UI_COOKIE}=standard; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}`)
      .header("cache-control", "no-store")
      .redirect("/", 302);
  }
  if (!String(request.headers.accept ?? "").includes("text/html")) return;
  const cookies = String(request.headers.cookie ?? "").split(";");
  if (cookies.some((cookie) => cookie.trim() === `${UI_COOKIE}=standard`)) return;
  if (!state().ok) return;
  return reply.header("cache-control", "no-store").redirect("/own/", 302);
}

/** `state` is asked on every request, so a rebuild or a removed file shows without a restart. */
export async function registerOwnInterface(
  app: FastifyInstance,
  state: () => InterfaceCheck = () => NOT_SET,
): Promise<void> {
  app.addHook("onRequest", async (request, reply) => chooseInterface(request, reply, state));

  // `reply.sendFile` comes with the web client's static files; without a built one, add it here.
  if (!app.hasReplyDecorator("sendFile")) await app.register(fastifyStatic, { serve: false });

  app.get("/own", async (request, reply) =>
    reply.redirect(`/own/${request.url.slice("/own".length)}`, 302),
  );

  app.get("/own/*", async (request, reply) => {
    const path = pathOf(request.url);
    // The router also matches an encoded spelling of the prefix; only the plain one is served.
    if (!path.startsWith("/own/")) throw notFound();
    const folder = state();
    if (!folder.ok) return unusable(reply, folder.problem);
    const segments = ownPathSegments(path.slice("/own/".length));
    if (segments === null) throw notFound();
    let file = segments.length > 0 ? interfaceFile(folder.root, segments) : null;
    if (file === null) {
      // A missing file is not the page; every other path is a route of the interface's own.
      if (/\.[A-Za-z0-9]+$/.test(segments.at(-1) ?? "")) throw notFound();
      file = interfaceFile(folder.root, ["index.html"]);
      if (file === null) return unusable(reply, "it has no readable index.html");
    }
    // The static plugin encodes this before `send` decodes it: the file checked above is read.
    const name = relative(folder.root, file).split(sep).join("/");
    reply.header("cache-control", "no-cache");
    return reply.sendFile(name, folder.root, { cacheControl: false });
  });
}
