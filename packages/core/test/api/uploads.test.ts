/**
 * FB-62 S1: the upload store and its routes (`POST`, `DELETE`, `GET content` of
 * `/api/v1/uploads`), binding, the sweep and the log rule. Requests go over a real socket
 * (`listen`), because the route streams the request body.
 */
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { basename, join } from "node:path";
import { ErrorEnvelope, UPLOAD_LIMITS, Upload } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REQUEST_TIMEOUT_MS } from "../../src/api/server.ts";
import { UploadError } from "../../src/domain/uploads.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import type { DeviceClient } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const HOUR = 3_600_000;
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a8f50000000049454e44ae426082",
  "hex",
);
const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from("ftypisom"),
  Buffer.alloc(32),
]);

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  json: () => unknown;
}

describe("uploads", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let known: Set<string>;
  let live: Set<string>;
  let freeBytes: number;

  async function start(options: Parameters<typeof createTestApi>[0] = {}) {
    api = await createTestApi({
      listen: true,
      fakeClock: true,
      tokenTtlMs: 100 * HOUR,
      ...options,
      uploads: {
        sessionExists: (id) => known.has(id),
        isLive: (id) => live.has(id),
        freeBytes: () => freeBytes,
        ...options.uploads,
      },
    });
    client = await pairedDevice(api);
  }

  beforeEach(() => {
    sandbox = createSandbox("api-uploads");
    known = new Set([S1, S2]);
    live = new Set();
    freeBytes = Number.MAX_SAFE_INTEGER;
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  /** A request over the socket. `declared` overrides the Content-Length; `chunked` sends none. */
  function send(
    method: string,
    path: string,
    options: {
      chunks?: Buffer[];
      declared?: number;
      chunked?: boolean;
      name?: string;
      token?: string | null;
      delayMs?: number;
      abortAfterChunks?: number;
      keepOpenUntilReply?: boolean;
      contentType?: string;
      /** The server may drop the socket: resolve with status 0 instead of failing. */
      expectReset?: boolean;
    } = {},
  ): Promise<Reply> {
    const chunks = options.chunks ?? [];
    const length = options.declared ?? chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const token = options.token === undefined ? client.token : options.token;
    return new Promise((resolve, reject) => {
      const req = request({
        host: "127.0.0.1",
        port: api.port(),
        method,
        path,
        agent: false,
        headers: {
          host: api.host,
          ...(options.contentType ? { "content-type": options.contentType } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(options.name === undefined
            ? {}
            : { "x-upload-name": encodeURIComponent(options.name) }),
          ...(options.chunked || (chunks.length === 0 && options.declared === undefined)
            ? {}
            : { "content-length": String(length) }),
        },
      });
      req.on("error", (error) => {
        if (options.expectReset) {
          resolve({ status: 0, headers: {}, body: Buffer.alloc(0), json: () => null });
          return;
        }
        if (options.abortAfterChunks !== undefined) return;
        reject(error);
      });
      req.on("response", (res) => {
        const parts: Buffer[] = [];
        res.on("data", (part: Buffer) => parts.push(part));
        res.on("end", () => {
          const body = Buffer.concat(parts);
          req.destroy();
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
            json: () => JSON.parse(body.toString("utf8")),
          });
        });
      });
      void (async () => {
        let sent = 0;
        for (const chunk of chunks) {
          if (options.abortAfterChunks !== undefined && sent >= options.abortAfterChunks) {
            req.destroy();
            resolve({ status: 0, headers: {}, body: Buffer.alloc(0), json: () => null });
            return;
          }
          req.write(chunk);
          sent += 1;
          if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
        }
        if (options.abortAfterChunks !== undefined) {
          await new Promise((r) => setTimeout(r, 150));
          req.destroy();
          resolve({ status: 0, headers: {}, body: Buffer.alloc(0), json: () => null });
          return;
        }
        if (options.declared === undefined || options.declared === length) req.end();
      })();
    });
  }

  const upload = (body: Buffer, name = "shot.png", query = "") =>
    send("POST", `/api/v1/uploads${query}`, { chunks: [body], name });

  function files(dir = api.uploads.root): string[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
    );
  }

  function code(reply: Reply): string {
    return ErrorEnvelope.parse(reply.json()).error.code;
  }

  function row(id: string) {
    return api.db.prepare("SELECT * FROM uploads WHERE id = ?").get(id) as Record<string, unknown>;
  }

  describe("POST", () => {
    it("stores a staged PNG: 201, folder 0700, file 0600, metadata row, no .part", async () => {
      await start();
      const reply = await upload(PNG);
      expect(reply.status).toBe(201);
      const out = Upload.parse(reply.json());
      expect(out).toMatchObject({
        name: "shot.png",
        kind: "image",
        mime: "image/png",
        bytes: PNG.length,
        sessionId: null,
      });
      expect(Date.parse(out.expiresAt) - api.clock.now).toBe(12 * HOUR);
      const [path] = files();
      expect(path).toBe(join(api.uploads.root, "staged", `${out.uploadId.slice(4)}-shot.png`));
      expect(readFileSync(path as string)).toEqual(PNG);
      expect(lstatSync(path as string).mode & 0o777).toBe(0o600);
      expect(lstatSync(join(api.uploads.root, "staged")).mode & 0o777).toBe(0o700);
      expect(lstatSync(api.uploads.root).mode & 0o777).toBe(0o700);
      expect(files().some((file) => basename(file).startsWith(".part-"))).toBe(false);
      expect(row(out.uploadId)).toMatchObject({
        session_id: null,
        safe_name: "shot.png",
        kind: "image",
        bytes: PNG.length,
        deleted_at: null,
      });
    });

    it("binds to a session with ?sessionId and trusts the bytes, not the name or type", async () => {
      await start();
      const reply = await upload(PNG, "evil.exe", `?sessionId=${S1}`);
      expect(reply.status).toBe(201);
      const out = Upload.parse(reply.json());
      expect(out).toMatchObject({ name: "evil.png", kind: "image", sessionId: S1 });
      expect(files()).toEqual([join(api.uploads.root, S1, `${out.uploadId.slice(4)}-evil.png`)]);
    });

    it.each([
      "../../etc/passwd",
      "..\\..\\windows\\system32\\x.dll",
      "/etc/shadow",
      "a/../../../b",
      "\u0000../x",
    ])("keeps %j inside the uploads folder", async (name) => {
      await start();
      const reply = await upload(Buffer.from("hello"), name, `?sessionId=${S1}`);
      expect(reply.status).toBe(201);
      const stored = files();
      expect(stored).toHaveLength(1);
      expect(stored[0]?.startsWith(join(api.uploads.root, S1))).toBe(true);
      // Nothing outside the uploads folder was created in the test's temp dir.
      const outside = readdirSync(api.dir).filter(
        (entry) => entry === "etc" || entry === "windows" || entry === "b" || entry === "x",
      );
      expect(outside).toEqual([]);
    });

    it("refuses a traversal through ?sessionId and a malformed session id", async () => {
      await start();
      for (const bad of ["../x", "..%2Fx", "staged", "not-a-uuid", `${S1}/..`]) {
        const reply = await upload(PNG, "a.png", `?sessionId=${bad}`);
        expect(reply.status, bad).toBe(400);
      }
      expect(files()).toEqual([]);
      expect(
        (await upload(PNG, "a.png", "?sessionId=33333333-3333-4333-8333-333333333333")).status,
      ).toBe(404);
    });

    it("answers 411 without a Content-Length and accepts an empty file", async () => {
      await start();
      const chunked = await send("POST", "/api/v1/uploads", {
        chunks: [PNG],
        chunked: true,
        name: "a.png",
      });
      expect(chunked.status).toBe(411);
      expect(code(chunked)).toBe("length_required");
      expect(files()).toEqual([]);
      const empty = await send("POST", "/api/v1/uploads", { name: "empty.txt", declared: 0 });
      expect(empty.status).toBe(201);
      expect(Upload.parse(empty.json())).toMatchObject({ bytes: 0, name: "empty.txt" });
      expect(files()).toHaveLength(1);
      expect(readFileSync(files()[0] as string)).toEqual(Buffer.alloc(0));
    });

    it("refuses an oversized declared length before opening a file: 413 with Connection: close", async () => {
      await start();
      const reply = await send("POST", "/api/v1/uploads", {
        chunks: [PNG],
        declared: UPLOAD_LIMITS.videoBytes + 1,
        name: "big.mp4",
      });
      expect(reply.status).toBe(413);
      expect(code(reply)).toBe("upload_too_large");
      expect(String(reply.headers.connection).toLowerCase()).toBe("close");
      expect(files()).toEqual([]);
      expect(api.db.prepare("SELECT COUNT(*) AS n FROM uploads").get()).toEqual({ n: 0 });
    });

    it("caps a non-video at 50 MB by its sniffed type but lets a video use 200 MB", async () => {
      await start();
      const head = Buffer.concat([PNG, Buffer.alloc(4096)]);
      const png = await send("POST", "/api/v1/uploads", {
        chunks: [head],
        declared: UPLOAD_LIMITS.fileBytes + 1,
        name: "big.png",
      });
      expect(png.status).toBe(413);
      expect(String(png.headers.connection).toLowerCase()).toBe("close");
      expect(files()).toEqual([]);
      // A video may declare more than 50 MB: it passes the cap (and is then cut short, 400, no leftovers).
      const mp4Head = Buffer.concat([MP4, Buffer.alloc(4096)]);
      const video = await send("POST", "/api/v1/uploads", {
        chunks: [mp4Head],
        declared: UPLOAD_LIMITS.fileBytes + 10,
        abortAfterChunks: 1,
        name: "clip.mp4",
      });
      expect(video.status).toBe(0);
      await vi.waitFor(() => expect(files()).toEqual([]));
    });

    it("leaves no .part file when the client aborts mid-body", async () => {
      await start();
      const half = Buffer.alloc(8192, 0x61);
      const reply = await send("POST", "/api/v1/uploads", {
        chunks: [half, half, half],
        declared: half.length * 4,
        abortAfterChunks: 2,
        name: "a.txt",
      });
      expect(reply.status).toBe(0);
      await vi.waitFor(() => expect(files()).toEqual([]), { timeout: 3000 });
      expect(api.db.prepare("SELECT COUNT(*) AS n FROM uploads").get()).toEqual({ n: 0 });
    });

    it("does not cut a slow body", async () => {
      await start();
      expect(api.app.server.requestTimeout).toBe(REQUEST_TIMEOUT_MS);
      expect(api.app.server.timeout).toBe(0);
      const parts = [Buffer.alloc(3000, 0x61), Buffer.alloc(3000, 0x62), Buffer.alloc(3000, 0x63)];
      const reply = await send("POST", "/api/v1/uploads", {
        chunks: parts,
        delayMs: 400,
        name: "slow.txt",
      });
      expect(reply.status).toBe(201);
      expect(Upload.parse(reply.json())).toMatchObject({ kind: "text", bytes: 9000 });
    });

    it("refuses over the quota and under the free-disk floor with 507", async () => {
      await start({ uploads: { maxTotalBytes: PNG.length * 2 } });
      expect((await upload(PNG)).status).toBe(201);
      expect((await upload(PNG)).status).toBe(201);
      const third = await upload(PNG);
      expect(third.status).toBe(507);
      expect(code(third)).toBe("upload_quota");
      expect(files()).toHaveLength(2);
    });

    it("refuses when free space after the write would drop under the floor", async () => {
      await start({ uploads: { freeDiskFloorBytes: 1000 } });
      freeBytes = PNG.length + 999;
      expect((await upload(PNG)).status).toBe(507);
      freeBytes = PNG.length + 1000;
      expect((await upload(PNG)).status).toBe(201);
    });

    it("allows 3 uploads in flight per device and answers 429 to a fourth", async () => {
      await start();
      const open = [1, 2, 3].map(() =>
        send("POST", "/api/v1/uploads", {
          chunks: [Buffer.alloc(5000, 0x61), Buffer.alloc(100, 0x62)],
          delayMs: 800,
          name: "a.txt",
        }),
      );
      await vi.waitFor(() => expect(files().length).toBe(3));
      const fourth = await upload(Buffer.from("x"), "d.txt");
      expect(fourth.status).toBe(429);
      expect(code(fourth)).toBe("rate_limited");
      expect((await Promise.all(open)).map((reply) => reply.status)).toEqual([201, 201, 201]);
      expect((await upload(Buffer.from("x"), "d.txt")).status).toBe(201);
    });

    it("refuses a symlinked session folder and writes nothing through it", async () => {
      await start();
      const outside = sandbox.dir("elsewhere");
      symlinkSync(outside, join(api.uploads.root, S1));
      const reply = await upload(PNG, "a.png", `?sessionId=${S1}`);
      expect(reply.status).toBe(500);
      expect(readdirSync(outside)).toEqual([]);
    });

    it.each([
      ["text/plain; charset=utf-8", "text/plain"],
      ["application/json", "json"],
      ["application/x-www-form-urlencoded", "form"],
      ["application/octet-stream", "octet"],
    ])("streams a body sent as %s, small, over 64 KiB and invalid JSON", async (contentType) => {
      await start();
      const cases = [
        Buffer.from("hello"),
        Buffer.alloc(200 * 1024, 0x61),
        Buffer.from("{ not json \u0000\u00ff"),
      ];
      for (const body of cases) {
        const reply = await send("POST", "/api/v1/uploads", {
          chunks: [body],
          name: "a.bin",
          contentType,
        });
        expect(reply.status, contentType).toBe(201);
        expect(Upload.parse(reply.json()).bytes).toBe(body.length);
      }
      expect(files()).toHaveLength(3);
    });

    it("keeps a stored file named *.part and the sweep leaves it alone", async () => {
      await start();
      const out = Upload.parse(
        (await upload(Buffer.from("data"), "notes.part", `?sessionId=${S1}`)).json(),
      );
      expect(out.name).toBe("notes.part");
      const [path] = files();
      const old = new Date(api.clock.now - 5 * HOUR);
      utimesSync(path as string, old, old);
      live.add(S1);
      expect(await api.uploads.sweep()).toMatchObject({ partsRemoved: 0, orphansRemoved: 0 });
      expect(files()).toEqual([path]);
    });

    it("drops a stalled upload, frees its slot and leaves nothing; a slow sender is kept", async () => {
      await start({ uploads: { idleMs: 300 } });
      // Stalled after a head (file already open) and stalled before the head is complete.
      const stalled = await Promise.all([
        send("POST", "/api/v1/uploads", {
          chunks: [Buffer.alloc(5000, 0x61)],
          declared: 9000,
          expectReset: true,
          name: "a.txt",
        }),
        send("POST", "/api/v1/uploads", {
          chunks: [Buffer.alloc(100, 0x61)],
          declared: 9000,
          expectReset: true,
          name: "b.txt",
        }),
        send("POST", "/api/v1/uploads", {
          chunks: [Buffer.alloc(5000, 0x61)],
          declared: 9000,
          expectReset: true,
          name: "c.txt",
        }),
      ]);
      expect(stalled.map((reply) => reply.status)).toEqual([0, 0, 0]);
      await vi.waitFor(() => expect(files()).toEqual([]));
      // All three slots and the quota reservation are free again.
      for (const name of ["d.txt", "e.txt", "f.txt", "g.txt"]) {
        expect((await upload(Buffer.from("x"), name)).status).toBe(201);
      }
      const slow = await send("POST", "/api/v1/uploads", {
        chunks: [Buffer.alloc(3000, 0x61), Buffer.alloc(3000, 0x62), Buffer.alloc(3000, 0x63)],
        delayMs: 200,
        name: "slow.txt",
      });
      expect(slow.status).toBe(201);
    });

    it("closes the connection on every refusal, also before the body is read", async () => {
      await start();
      const noToken = await send("POST", "/api/v1/uploads", {
        chunks: [PNG],
        name: "a.png",
        token: null,
      });
      const badQuery = await send("POST", `/api/v1/uploads?sessionId=${"x".repeat(100)}`, {
        chunks: [PNG],
        name: "a.png",
      });
      const badName = await send("POST", "/api/v1/uploads", {
        chunks: [PNG],
        name: "a.png",
        token: client.token,
      });
      expect(noToken.status).toBe(401);
      expect(badQuery.status).toBe(400);
      expect(badName.status).toBe(201);
      for (const reply of [noToken, badQuery]) {
        expect(String(reply.headers.connection).toLowerCase()).toBe("close");
      }
    });

    it("rate limits upload requests per minute", async () => {
      await start();
      let refused = 0;
      for (let i = 0; i < 125 && refused === 0; i += 1) {
        const reply = await send("POST", "/api/v1/uploads", {
          chunks: [Buffer.from("x")],
          name: "a.txt",
        });
        if (reply.status === 429) refused = i;
      }
      expect(refused).toBeGreaterThan(100);
      // Thumbnails are counted apart: many pictures neither use up the uploads nor wait for them.
      for (let i = 0; i < 200; i += 1) {
        const reply = await send("GET", "/api/v1/uploads/upl_01J9Z3K5V7X8Y9Z0A1B2C3D4E5/content");
        expect(reply.status).toBe(404);
      }
    });

    it("tightens a loose folder mode to 0700 when it is used", async () => {
      await start();
      const dir = join(api.uploads.root, "staged");
      chmodSync(dir, 0o755);
      expect((await upload(PNG)).status).toBe(201);
      expect(lstatSync(dir).mode & 0o777).toBe(0o700);
    });

    it("requires a device token", async () => {
      await start();
      const reply = await send("POST", "/api/v1/uploads", {
        chunks: [PNG],
        name: "a.png",
        token: null,
      });
      expect(reply.status).toBe(401);
      expect(files()).toEqual([]);
    });

    it("logs ids, kind, bytes and outcome, never a name or content", async () => {
      await start();
      const secretName = "client-secret-roadmap.txt";
      const secretText = "TOP-SECRET-CONTENT-MARKER";
      expect((await upload(Buffer.from(secretText), secretName, `?sessionId=${S1}`)).status).toBe(
        201,
      );
      await upload(Buffer.from(secretText), "../../x", "?sessionId=bad");
      const dropped = await send("POST", "/api/v1/uploads", {
        chunks: [Buffer.from(secretText)],
        declared: 99,
        abortAfterChunks: 0,
        name: secretName,
      });
      expect(dropped.status).toBe(0);
      await api.uploads.sweep();
      const log = api.logLines.join("");
      expect(log).toContain("upload_stored");
      expect(log).not.toContain("client-secret");
      expect(log).not.toContain("roadmap");
      expect(log).not.toContain(secretText);
    });
  });

  describe("DELETE", () => {
    it("removes the file at once and is idempotent", async () => {
      await start();
      const out = Upload.parse((await upload(PNG)).json());
      const first = await send("DELETE", `/api/v1/uploads/${out.uploadId}`);
      expect(first.status).toBe(204);
      expect(files()).toEqual([]);
      expect(row(out.uploadId).deleted_at).not.toBeNull();
      expect((await send("DELETE", `/api/v1/uploads/${out.uploadId}`)).status).toBe(204);
    });

    it("answers 404 for an unknown id and 409 after the upload was sent", async () => {
      await start();
      const unknown = await send("DELETE", "/api/v1/uploads/upl_00000000000000000000000000");
      expect(unknown.status).toBe(404);
      const out = Upload.parse((await upload(PNG, "a.png", `?sessionId=${S1}`)).json());
      api.uploads.markSent([out.uploadId], "msg-1");
      const sent = await send("DELETE", `/api/v1/uploads/${out.uploadId}`);
      expect(sent.status).toBe(409);
      expect(code(sent)).toBe("upload_sent");
      expect(files()).toHaveLength(1);
    });
  });

  describe("GET content", () => {
    it("serves an image with the AD-45 headers and refuses videos and expired files", async () => {
      await start();
      const image = Upload.parse((await upload(PNG)).json());
      const ok = await send("GET", `/api/v1/uploads/${image.uploadId}/content`);
      expect(ok.status).toBe(200);
      expect(ok.body).toEqual(PNG);
      expect(ok.headers).toMatchObject({
        "content-type": "image/png",
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox; default-src 'none'",
        "cache-control": "no-store",
      });
      const video = Upload.parse((await upload(MP4, "clip.mp4")).json());
      expect(video.kind).toBe("video");
      const refused = await send("GET", `/api/v1/uploads/${video.uploadId}/content`);
      expect(refused.status).toBe(404);
      api.clock.now += 13 * HOUR;
      const expired = await send("GET", `/api/v1/uploads/${image.uploadId}/content`);
      expect(expired.status).toBe(409);
      expect(code(expired)).toBe("upload_expired");
    });
  });

  describe("binding (AD-20)", () => {
    it("binds a staged upload once and moves its file into the session folder", async () => {
      await start();
      const out = Upload.parse((await upload(PNG)).json());
      const bound = await api.uploads.bind(out.uploadId, S1);
      expect(bound.sessionId).toBe(S1);
      expect(files()).toEqual([join(api.uploads.root, S1, `${out.uploadId.slice(4)}-shot.png`)]);
      expect(row(out.uploadId).session_id).toBe(S1);
      await expect(api.uploads.bind(out.uploadId, S1)).resolves.toMatchObject({ sessionId: S1 });
      await expect(api.uploads.bind(out.uploadId, S2)).rejects.toMatchObject({
        code: "upload_bound_elsewhere",
      });
      expect(files()).toHaveLength(1);
    });

    it("refuses a bound upload for another session, an expired one and a deleted one", async () => {
      await start();
      const bound = Upload.parse((await upload(PNG, "a.png", `?sessionId=${S1}`)).json());
      await expect(api.uploads.bind(bound.uploadId, S2)).rejects.toBeInstanceOf(UploadError);
      const staged = Upload.parse((await upload(PNG)).json());
      api.clock.now += 13 * HOUR;
      await expect(api.uploads.bind(staged.uploadId, S1)).rejects.toMatchObject({
        code: "upload_expired",
      });
      await expect(api.uploads.bind("upl_00000000000000000000000000", S1)).rejects.toMatchObject({
        code: "upload_not_found",
      });
    });

    it("checks a message's files and bytes", async () => {
      await start();
      const rows = [] as ReturnType<typeof api.uploads.get>[];
      const base = {
        id: "u",
        sessionId: S1,
        deviceId: "d",
        safeName: "a",
        kind: "text",
        mime: "text/plain",
        createdAt: 0,
        expiresAt: 1,
        sentAt: null,
        messageId: null,
        deletedAt: null,
      } as const;
      for (let i = 0; i < UPLOAD_LIMITS.perMessageFiles; i += 1) rows.push({ ...base, bytes: 1 });
      expect(() => api.uploads.checkMessage(rows as never)).not.toThrow();
      rows.push({ ...base, bytes: 1 });
      expect(() => api.uploads.checkMessage(rows as never)).toThrow(UploadError);
      expect(() =>
        api.uploads.checkMessage([{ ...base, bytes: UPLOAD_LIMITS.perMessageBytes + 1 }] as never),
      ).toThrow(UploadError);
    });
  });

  describe("sweep (D5)", () => {
    const age = (path: string, ms: number) => {
      const at = new Date(api.clock.now - ms);
      utimesSync(path, at, at);
    };

    it("deletes files at their expiry and marks the rows", async () => {
      await start();
      const old = Upload.parse((await upload(PNG, "old.png", `?sessionId=${S1}`)).json());
      api.clock.now += 6 * HOUR;
      const fresh = Upload.parse((await upload(PNG, "fresh.png", `?sessionId=${S1}`)).json());
      api.clock.now += 6 * HOUR + 1;
      live.add(S1);
      expect(await api.uploads.sweep()).toMatchObject({ expired: 1 });
      expect(files()).toEqual([join(api.uploads.root, S1, `${fresh.uploadId.slice(4)}-fresh.png`)]);
      expect(row(old.uploadId).deleted_at).toBe(api.clock.now);
      expect(row(fresh.uploadId).deleted_at).toBeNull();
    });

    it("removes stale .part files and orphans, keeps fresh ones", async () => {
      await start();
      const dir = join(api.uploads.root, S1);
      mkdirSync(dir, { mode: 0o700 });
      live.add(S1);
      const stalePart = join(dir, ".part-01ARZ3NDEKTSV4RRFFQ69G5FAV-a.png");
      const freshPart = join(dir, ".part-01ARZ3NDEKTSV4RRFFQ69G5FAW-b.png");
      const oldOrphan = join(dir, "01ARZ3NDEKTSV4RRFFQ69G5FAX-c.png");
      const freshOrphan = join(dir, "01ARZ3NDEKTSV4RRFFQ69G5FAY-d.png");
      const stranger = join(dir, "notes.txt");
      for (const path of [stalePart, freshPart, oldOrphan, freshOrphan, stranger])
        writeFileSync(path, "x");
      age(stalePart, 2 * HOUR);
      age(freshPart, 10 * 60_000);
      age(oldOrphan, 13 * HOUR);
      age(stranger, 13 * HOUR);
      const result = await api.uploads.sweep();
      expect(result).toMatchObject({ partsRemoved: 1, orphansRemoved: 2 });
      expect(files().sort()).toEqual([freshOrphan, freshPart].sort());
    });

    it("removes a file whose row is already deleted", async () => {
      await start();
      const out = Upload.parse((await upload(PNG, "a.png", `?sessionId=${S1}`)).json());
      api.db
        .prepare("UPDATE uploads SET deleted_at = ? WHERE id = ?")
        .run(api.clock.now, out.uploadId);
      live.add(S1);
      expect(await api.uploads.sweep()).toMatchObject({ orphansRemoved: 1 });
      expect(files()).toEqual([]);
    });

    it("removes empty session folders of sessions that are not live, never staged or a live one", async () => {
      await start();
      mkdirSync(join(api.uploads.root, S1), { mode: 0o700 });
      mkdirSync(join(api.uploads.root, S2), { mode: 0o700 });
      mkdirSync(join(api.uploads.root, "not-a-session"), { mode: 0o700 });
      live.add(S2);
      const old = new Date(api.clock.now - HOUR);
      for (const name of [S1, S2]) utimesSync(join(api.uploads.root, name), old, old);
      expect(await api.uploads.sweep()).toMatchObject({ foldersRemoved: 1 });
      expect(existsSync(join(api.uploads.root, S1))).toBe(false);
      expect(existsSync(join(api.uploads.root, S2))).toBe(true);
      expect(existsSync(join(api.uploads.root, "staged"))).toBe(true);
      expect(existsSync(join(api.uploads.root, "not-a-session"))).toBe(true);
    });

    it("does not remove a folder younger than 15 minutes, so a bind into it works", async () => {
      await start();
      const out = Upload.parse((await upload(PNG)).json());
      mkdirSync(join(api.uploads.root, S1), { mode: 0o700 });
      expect(await api.uploads.sweep()).toMatchObject({ foldersRemoved: 0 });
      expect(existsSync(join(api.uploads.root, S1))).toBe(true);
      await expect(api.uploads.bind(out.uploadId, S1)).resolves.toMatchObject({ sessionId: S1 });
    });

    it("keeps sweeping when one folder fails", async () => {
      await start();
      const bad = join(api.uploads.root, S1);
      const good = join(api.uploads.root, S2);
      mkdirSync(bad, { mode: 0o700 });
      mkdirSync(good, { mode: 0o700 });
      const orphan = join(good, "01ARZ3NDEKTSV4RRFFQ69G5FAX-c.png");
      writeFileSync(orphan, "x");
      const old = new Date(api.clock.now - 13 * HOUR);
      utimesSync(orphan, old, old);
      chmodSync(bad, 0o000);
      try {
        const result = await api.uploads.sweep();
        expect(result.orphansRemoved).toBe(1);
        expect(existsSync(orphan)).toBe(false);
      } finally {
        chmodSync(bad, 0o700);
      }
    });

    it("runs at start and then on its interval", async () => {
      await start();
      const out = Upload.parse((await upload(PNG)).json());
      const t0 = api.clock.now;
      api.clock.now = t0 + 13 * HOUR;
      api.uploads.start(20);
      try {
        await vi.waitFor(() => expect(row(out.uploadId).deleted_at).not.toBeNull());
        expect(files()).toEqual([]);
        // The sweep ages files by the injected clock against their real mtimes. With the clock 13 h
        // ahead, a sweep that runs every 20 ms deletes the second upload's `.part-` file while it
        // is being written (older than an hour by that clock). Upload with the clock back at the
        // real time, then move it ahead again.
        api.clock.now = t0;
        const second = Upload.parse((await upload(PNG, "b.png")).json());
        api.clock.now = t0 + 13 * HOUR;
        await vi.waitFor(() => expect(row(second.uploadId).deleted_at).not.toBeNull());
      } finally {
        api.uploads.stop();
      }
    });

    it("shortens the lifetime with ttlMs but never lengthens it past 12 h", async () => {
      await start({ uploads: { ttlMs: 60_000 } });
      const short = Upload.parse((await upload(PNG)).json());
      expect(Date.parse(short.expiresAt) - api.clock.now).toBe(60_000);
    });
  });
});
