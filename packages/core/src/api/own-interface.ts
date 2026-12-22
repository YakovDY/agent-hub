/**
 * FB-106: the user's own interface at `/own/`, served from a local folder beside the standard
 * one, which keeps all its addresses. `/` opened as a page goes to `/own/` while the folder is
 * usable; `/?ui=standard` (a cookie, a choice of view and never a right) always brings the
 * standard one back. `/own/` is served without sign-in, so only regular files whose real path is
 * inside the folder, none of them starting with a dot, ever leave through it. The core itself
 * never touches the folder: `OwnInterface` does, in a child process.
 */
import { Readable } from "node:stream";
import { ErrorCodes } from "@agent-hub/contract";
import send from "@fastify/send";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { OwnFile, OwnInterface } from "../domain/interface-child.ts";
import { ApiError } from "./errors.ts";

/** Remembers in one browser that the user wants the standard interface. */
export const UI_COOKIE = "agent_hub_ui";
const COOKIE_YEAR_S = 31_536_000;
const INDEX = ["index.html"];
const CHUNK_BYTES = 256 * 1024;
const NOT_SET: OwnInterface = { ask: async () => ({ problem: "no folder is set" }) };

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
    if (
      platform === "win32" &&
      /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[\d¹²³]) *(\.|$)/i.test(part)
    )
      return null;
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
      '<!doctype html>\n<html lang="en">\n<meta charset="utf-8">\n' +
        '<meta name="viewport" content="width=device-width">\n<title>agent-hub</title>\n' +
        `<p>This interface cannot be shown: ${problem}.</p>\n` +
        "<p>On the computer that runs the hub: <code>agent-hub interface show</code></p>\n" +
        '<p><a href="/?ui=standard">Open the standard interface</a></p>\n',
    );
}

/** `/?ui=standard|own`, and the redirect of the page `/` to `/own/`. Runs after the host guard. */
async function chooseInterface(
  request: FastifyRequest,
  reply: FastifyReply,
  own: OwnInterface,
): Promise<FastifyReply | undefined> {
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
  if ((await own.ask({ op: "check" })).problem !== undefined) return;
  return reply.header("cache-control", "no-store").redirect("/own/", 302);
}

/** One `bytes=a-b` of a file; null: the whole file; "none": nothing of it lies in the range. */
function rangeOf(request: FastifyRequest, size: number): [number, number] | null | "none" {
  // The ETag is weak, so `If-Range` never matches; several ranges may be answered with the whole.
  if (request.headers["if-range"] !== undefined) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "");
  if (!match || (match[1] === "" && match[2] === "")) return null;
  const last = match[2] === "" ? size - 1 : Number(match[2]);
  const [from, to] =
    match[1] === "" ? [Math.max(0, size - last), size - 1] : [Number(match[1]), last];
  if (match[1] !== "" && match[2] !== "" && to < from) return null;
  return from >= size ? "none" : [from, Math.min(to, size - 1)];
}

/** Sends the file as it was opened; a file that changes on the way breaks the answer off. */
async function sendOwn(
  request: FastifyRequest,
  reply: FastifyReply,
  own: OwnInterface,
  segments: readonly string[],
  file: OwnFile,
): Promise<FastifyReply> {
  const etag = `W/"${file.version}"`;
  const type = send.mime.getType(file.name) ?? "application/octet-stream";
  reply.header("cache-control", "no-cache").header("etag", etag).header("accept-ranges", "bytes");
  const known = String(request.headers["if-none-match"] ?? "").split(",");
  if (known.some((tag) => tag.trim() === etag || tag.trim() === "*")) return reply.code(304).send();
  const range = rangeOf(request, file.size);
  if (range === "none") {
    return reply.code(416).header("content-range", `bytes */${file.size}`).send();
  }
  const [from, to] = range ?? [0, file.size - 1];
  const read = async (offset: number) => {
    const length = Math.min(CHUNK_BYTES, to + 1 - offset);
    return own.ask({ op: "read", segments, version: file.version, offset, length });
  };
  // The first part is read before the headers go, so a disk that died is still a 503.
  const empty = request.method === "HEAD" || to < from;
  const first = empty ? {} : await read(from);
  if (first.problem !== undefined) return unusable(reply, first.problem);
  if (first.data === null) throw notFound();
  async function* parts() {
    let { data } = first;
    for (let offset = from; data; ) {
      yield data;
      offset += data.length;
      if (offset > to) return;
      data = (await read(offset)).data;
      if (!data) throw new Error("the file changed or cannot be read");
    }
  }
  if (range !== null) {
    reply.code(206).header("content-range", `bytes ${from}-${to}/${file.size}`);
  }
  return reply
    .type(send.isUtf8MimeType(type) ? `${type}; charset=utf-8` : type)
    .header("content-length", to + 1 - from)
    .send(Readable.from(parts(), { objectMode: false }));
}

/** The folder is judged on every request, so a rebuild or a removed file shows without a restart. */
export async function registerOwnInterface(
  app: FastifyInstance,
  own: OwnInterface = NOT_SET,
): Promise<void> {
  app.addHook("onRequest", (request, reply) => chooseInterface(request, reply, own));

  app.get("/own", async (request, reply) =>
    reply.redirect(`/own/${request.url.slice("/own".length)}`, 302),
  );

  app.get("/own/*", async (request, reply) => {
    const path = pathOf(request.url);
    // The router also matches an encoded spelling of the prefix; only the plain one is served.
    if (!path.startsWith("/own/")) throw notFound();
    const wanted = ownPathSegments(path.slice("/own/".length));
    let segments = wanted ?? [];
    let answer = await own.ask({ op: "open", segments });
    if (answer.problem === undefined && wanted === null) throw notFound();
    if (answer.problem === undefined && !answer.file) {
      // A missing file is not the page; every other path is a route of the interface's own.
      if (/\.[A-Za-z0-9]+$/.test(segments.at(-1) ?? "")) throw notFound();
      segments = INDEX;
      answer = await own.ask({ op: "open", segments });
    }
    if (answer.problem !== undefined || !answer.file) {
      return unusable(reply, answer.problem ?? "it has no readable index.html");
    }
    return sendOwn(request, reply, own, segments, answer.file);
  });
}
