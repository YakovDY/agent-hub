/**
 * FB-62 S2: uploads delivered into sessions. `sessions.launch`, `sessions.sendMessage` and the
 * message sender against a fake session host (`test/support/fake-host.mjs`, no `claude`): the
 * composed `<hub-attachments>` text, images only to a host that takes them, the session's own
 * uploads folder as `additionalDirectories`, `set_additional_directories` once per link, the
 * refusals, a failed launch giving its uploads back, and the plugin route (text only).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CommandRejected,
  ProjectsRegisterAccepted,
  SessionsLaunchAccepted,
  SessionsSendMessageAccepted,
  type Upload,
} from "@agent-hub/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageSender } from "../../src/providers/claude/control/message-sender.ts";
import { createTestApi, pairedDevice, type TestApi, type TestApiOptions } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

const FAKE_HOST = fileURLToPath(new URL("../support/fake-host.mjs", import.meta.url));
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a8f50000000049454e44ae426082",
  "hex",
);
const HEIC = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from("ftypheic"),
  Buffer.alloc(32),
]);
const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from("ftypisom"),
  Buffer.alloc(32),
]);
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

interface Ctx {
  api: TestApi;
  client: DeviceClient;
  sandbox: Sandbox;
  projectId: string;
}
const open: Ctx[] = [];

async function setup(options: TestApiOptions = {}): Promise<Ctx> {
  const sandbox = createSandbox("api-attachments");
  const api = await createTestApi({
    homeDir: sandbox.dir("home"),
    ...options,
    launcher: { sessionHostEntry: FAKE_HOST, launchTimeoutMs: 5000, ...options.launcher },
  });
  const client = await pairedDevice(api);
  const root = sandbox.dir("home/proj");
  const registered = await client.command("projects.register", {
    commandId: newCommandId(),
    path: root,
  });
  const projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
  const ctx = { api, client, sandbox, projectId };
  open.push(ctx);
  return ctx;
}

afterEach(async () => {
  for (const ctx of open.splice(0)) {
    for (const line of ctx.api.logLines) {
      const parsed = JSON.parse(line) as { event?: string; hostPid?: number | null };
      if (parsed.event === "host_spawned" && typeof parsed.hostPid === "number") {
        try {
          process.kill(-parsed.hostPid, "SIGKILL");
        } catch {
          // gone
        }
      }
    }
    await ctx.api.close();
    ctx.sandbox.remove();
  }
});

async function store(
  ctx: Ctx,
  name: string,
  bytes: Buffer,
  sessionId: string | null = null,
): Promise<Upload> {
  return ctx.api.uploads.receive({
    deviceId: "dev_test",
    name,
    length: bytes.length,
    sessionId,
    body: (async function* () {
      yield bytes;
    })(),
  });
}

async function until(what: string, check: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function jsonl<T>(ctx: Ctx, sessionId: string, kind: "messages" | "dirs"): T[] {
  const path = `${ctx.api.hostHome.logs}/fake-${sessionId}.${kind}.jsonl`;
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as T);
}

type Message = { text: string; images?: Array<{ path: string; mediaType: string }> };

async function launched(ctx: Ctx, body: Record<string, unknown> = {}): Promise<string> {
  const answer = await ctx.client.command("sessions.launch", {
    commandId: newCommandId(),
    projectId: ctx.projectId,
    prompt: "Hello there",
    ...body,
  });
  expect(answer.status).toBe(200);
  return SessionsLaunchAccepted.parse(answer.body).result.sessionId;
}

function rejection(answer: { status: number; body: unknown }) {
  return { status: answer.status, ...CommandRejected.parse(answer.body).error };
}

function send(ctx: Ctx, sessionId: string, body: Record<string, unknown>) {
  return ctx.client.command("sessions.sendMessage", {
    commandId: newCommandId(),
    sessionId,
    ...body,
  });
}

describe("sessions.launch with uploads", { timeout: 30_000 }, () => {
  it("creates the session's own folder and passes only it as additionalDirectories", async () => {
    const ctx = await setup();
    const sessionId = await launched(ctx);
    const spec = JSON.parse(
      readFileSync(`${ctx.api.hostHome.logs}/fake-${sessionId}.spec.json`, "utf8"),
    ) as { spec: { additionalDirectories?: string[] } };
    expect(spec.spec.additionalDirectories).toEqual([`${ctx.api.uploads.root}/${sessionId}`]);
    expect(existsSync(`${ctx.api.uploads.root}/${sessionId}`)).toBe(true);
  });

  it("composes the block, binds the staged files and sends the image to a host that takes it", async () => {
    const ctx = await setup();
    const png = await store(ctx, "shot.png", PNG);
    const heic = await store(ctx, "photo.heic", HEIC);
    const sessionId = await launched(ctx, {
      prompt: "look at these",
      attachments: [png.uploadId, heic.uploadId],
    });
    const dir = `${ctx.api.uploads.root}/${sessionId}`;
    const [message] = jsonl<Message>(ctx, sessionId, "messages");
    expect(message?.text.startsWith("look at these\n\n<hub-attachments expires=")).toBe(true);
    expect(message?.text).toContain(`- ${dir}/${png.uploadId.slice(4)}-shot.png (image/png,`);
    expect(message?.text).toContain(`- ${dir}/${heic.uploadId.slice(4)}-photo.heic (image/heic,`);
    expect(message?.text).toContain("12 hours after upload");
    expect(message?.text).not.toContain("ffmpeg");
    // The image goes inline; HEIC goes by path only.
    expect(message?.images).toEqual([
      { path: `${dir}/${png.uploadId.slice(4)}-shot.png`, mediaType: "image/png" },
    ]);
    expect(existsSync(`${dir}/${png.uploadId.slice(4)}-shot.png`)).toBe(true);
    for (const upload of [png, heic]) {
      const row = ctx.api.uploads.get(upload.uploadId);
      expect(row?.sessionId).toBe(sessionId);
      expect(row?.sentAt).not.toBeNull();
    }
    // The ledger holds the hash of the composed text, so the hub origin matches (AD-46).
    const hashes = ctx.api.db.prepare("SELECT prompt_sha256 FROM hub_messages").all() as Array<{
      prompt_sha256: string;
    }>;
    expect(hashes.map((row) => row.prompt_sha256)).toContain(sha(message?.text ?? ""));
  });

  it("accepts attachments with an empty prompt, and still refuses an empty prompt alone", async () => {
    const ctx = await setup();
    const png = await store(ctx, "only.png", PNG);
    const sessionId = await launched(ctx, { prompt: "", attachments: [png.uploadId] });
    const [message] = jsonl<Message>(ctx, sessionId, "messages");
    expect(message?.text.startsWith("<hub-attachments")).toBe(true);
    const empty = await ctx.client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId: ctx.projectId,
      prompt: "",
    });
    expect(empty.status).toBe(400);
  });

  it("refuses an unknown upload and a launch that fails gives the uploads back", async () => {
    const ctx = await setup();
    const unknown = await ctx.client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId: ctx.projectId,
      prompt: "x",
      attachments: ["upl_01HZZZZZZZZZZZZZZZZZZZZZZZ"],
    });
    expect(rejection(unknown)).toMatchObject({ status: 404, code: "upload_not_found" });

    const png = await store(ctx, "retry.png", PNG);
    const failed = await ctx.client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId: ctx.projectId,
      prompt: "x",
      model: "exit-at-once",
      attachments: [png.uploadId],
    });
    expect(rejection(failed)).toMatchObject({ status: 502, code: "launch_failed" });
    const row = ctx.api.uploads.get(png.uploadId);
    expect(row?.sessionId).toBeNull();
    expect(row?.sentAt).toBeNull();
    expect(existsSync(ctx.api.uploads.pathOf(row as NonNullable<typeof row>))).toBe(true);
    // A retry with the same id works.
    const sessionId = await launched(ctx, { prompt: "again", attachments: [png.uploadId] });
    expect(ctx.api.uploads.get(png.uploadId)?.sessionId).toBe(sessionId);
  });
});

describe("sessions.sendMessage with uploads", { timeout: 30_000 }, () => {
  it("sends text and images to the host, grants the folder once, marks the uploads sent", async () => {
    const ctx = await setup();
    const sessionId = await launched(ctx);
    const png = await store(ctx, "a.png", PNG, sessionId);
    const mp4 = await store(ctx, "clip.mp4", MP4, sessionId);
    const first = await send(ctx, sessionId, {
      text: "what is this",
      attachments: [png.uploadId, mp4.uploadId],
    });
    expect(first.status).toBe(200);
    SessionsSendMessageAccepted.parse(first.body);
    await until("second turn idle", () => jsonl<Message>(ctx, sessionId, "messages").length === 2);
    const message = jsonl<Message>(ctx, sessionId, "messages")[1];
    expect(message?.text.startsWith("what is this\n\n<hub-attachments")).toBe(true);
    expect(message?.text).toContain("ffmpeg");
    expect(message?.images?.map((image) => image.mediaType)).toEqual(["image/png"]);
    expect(jsonl(ctx, sessionId, "dirs")).toEqual([
      { directories: [`${ctx.api.uploads.root}/${sessionId}`] },
    ]);
    expect(ctx.api.uploads.get(png.uploadId)?.sentAt).not.toBeNull();
    expect(ctx.api.uploads.get(mp4.uploadId)?.sentAt).not.toBeNull();

    // Second message: the folder is not granted again, and a sent upload cannot go twice.
    await until("idle", () => ctx.api.roster.entry(sessionId)?.record.state === "idle");
    const again = await send(ctx, sessionId, { text: "again", attachments: [png.uploadId] });
    expect(rejection(again)).toMatchObject({ status: 409, code: "upload_sent" });
    const txt = await store(ctx, "note.txt", Buffer.from("hello"), sessionId);
    expect((await send(ctx, sessionId, { text: "", attachments: [txt.uploadId] })).status).toBe(
      200,
    );
    await until("third", () => jsonl<Message>(ctx, sessionId, "messages").length === 3);
    expect(jsonl(ctx, sessionId, "dirs")).toHaveLength(1);
    expect(jsonl<Message>(ctx, sessionId, "messages")[2]?.images).toBeUndefined();
  });

  it("binds a staged upload to the session it is sent to, and refuses another session's", async () => {
    const ctx = await setup();
    const a = await launched(ctx);
    const b = await launched(ctx);
    const staged = await store(ctx, "s.png", PNG);
    expect((await send(ctx, a, { text: "hi", attachments: [staged.uploadId] })).status).toBe(200);
    expect(ctx.api.uploads.get(staged.uploadId)?.sessionId).toBe(a);
    const other = await store(ctx, "o.png", PNG, a);
    const refused = await send(ctx, b, { text: "hi", attachments: [other.uploadId] });
    expect(rejection(refused)).toMatchObject({ status: 409, code: "upload_bound_elsewhere" });
    const unknown = await send(ctx, a, {
      text: "hi",
      attachments: ["upl_01HZZZZZZZZZZZZZZZZZZZZZZZ"],
    });
    expect(rejection(unknown)).toMatchObject({ status: 404, code: "upload_not_found" });
  });

  it("refuses more than ten files and an empty message without files", async () => {
    const ctx = await setup();
    const sessionId = await launched(ctx);
    const ids = Array.from({ length: 11 }, (_, i) => `upl_${String(i).padStart(26, "0")}`);
    expect((await send(ctx, sessionId, { text: "x", attachments: ids })).status).toBe(400);
    expect((await send(ctx, sessionId, { text: "" })).status).toBe(400);
    expect((await send(ctx, sessionId, { text: "", attachments: [] })).status).toBe(400);
  });

  it("sends the paths as text only to a host older than 0.2.0", async () => {
    const ctx = await setup({ hostEnv: { ...process.env, FAKE_HOST_VERSION: "0.1.0" } });
    const sessionId = await launched(ctx);
    const png = await store(ctx, "old.png", PNG, sessionId);
    expect((await send(ctx, sessionId, { text: "x", attachments: [png.uploadId] })).status).toBe(
      200,
    );
    await until("message", () => jsonl<Message>(ctx, sessionId, "messages").length === 2);
    const message = jsonl<Message>(ctx, sessionId, "messages")[1];
    expect(message?.text).toContain("<hub-attachments");
    expect(message?.images).toBeUndefined();
    expect(jsonl(ctx, sessionId, "dirs")).toEqual([]);
  });

  it("still sends when the host refuses the folder grant", async () => {
    const ctx = await setup({ hostEnv: { ...process.env, FAKE_HOST_NO_DIRS: "1" } });
    const sessionId = await launched(ctx);
    const png = await store(ctx, "g.png", PNG, sessionId);
    expect((await send(ctx, sessionId, { text: "x", attachments: [png.uploadId] })).status).toBe(
      200,
    );
  });
});

describe("review fixes", { timeout: 30_000 }, () => {
  it("a launch with an expired second upload leaves the first staged and unreserved", async () => {
    const ctx = await setup();
    const a = await store(ctx, "a.png", PNG);
    const b = await store(ctx, "b.png", PNG);
    ctx.api.db.prepare("UPDATE uploads SET expires_at = 1 WHERE id = ?").run(b.uploadId);
    const refused = await ctx.client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId: ctx.projectId,
      prompt: "x",
      attachments: [a.uploadId, b.uploadId],
    });
    expect(rejection(refused)).toMatchObject({ status: 409, code: "upload_expired" });
    expect(ctx.api.uploads.get(a.uploadId)?.sessionId).toBeNull();
    // The first is usable at once (not reserved, not bound to a phantom session).
    const sessionId = await launched(ctx, { prompt: "ok", attachments: [a.uploadId] });
    expect(ctx.api.uploads.get(a.uploadId)?.sessionId).toBe(sessionId);
  });

  it("a failure while binding undoes the binds already made", async () => {
    const ctx = await setup();
    const a = await store(ctx, "a.png", PNG);
    const b = await store(ctx, "b.png", PNG);
    const real = ctx.api.uploads.bind.bind(ctx.api.uploads);
    let calls = 0;
    vi.spyOn(ctx.api.uploads, "bind").mockImplementation(async (id, sessionId) => {
      calls += 1;
      if (calls === 2) throw new Error("boom");
      return real(id, sessionId);
    });
    const answer = await ctx.client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId: ctx.projectId,
      prompt: "x",
      attachments: [a.uploadId, b.uploadId],
    });
    expect(answer.status).toBeGreaterThanOrEqual(500);
    expect(ctx.api.uploads.get(a.uploadId)?.sessionId).toBeNull();
    vi.restoreAllMocks();
  });

  it("without attachments a failing uploads folder does not fail the launch", async () => {
    const ctx = await setup();
    vi.spyOn(ctx.api.uploads, "prepareSessionDir").mockRejectedValue(
      Object.assign(new Error("full"), { code: "ENOSPC" }),
    );
    const sessionId = await launched(ctx);
    const started = JSON.parse(
      readFileSync(`${ctx.api.hostHome.logs}/fake-${sessionId}.spec.json`, "utf8"),
    ) as { spec: { additionalDirectories?: string[] } };
    expect(started.spec.additionalDirectories).toBeUndefined();
    vi.restoreAllMocks();
  });

  it("recreates a vanished uploads root", async () => {
    const ctx = await setup();
    rmSync(ctx.api.uploads.root, { recursive: true, force: true });
    const sessionId = await launched(ctx);
    expect(existsSync(`${ctx.api.uploads.root}/${sessionId}`)).toBe(true);
  });

  it("uploads the host acked stay sent when the launch fails later (no turn)", async () => {
    const ctx = await setup({ launcher: { launchTimeoutMs: 800 } });
    const a = await store(ctx, "a.png", PNG);
    const failed = await ctx.client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId: ctx.projectId,
      prompt: "[[silent]]",
      attachments: [a.uploadId],
    });
    expect(rejection(failed)).toMatchObject({ code: "launch_failed" });
    const row = ctx.api.uploads.get(a.uploadId);
    expect(row?.sentAt).not.toBeNull();
    expect(row?.sessionId).not.toBeNull();
  });

  it("two concurrent sends of the same upload: the second is refused", async () => {
    const ctx = await setup();
    const sessionId = await launched(ctx);
    const png = await store(ctx, "a.png", PNG, sessionId);
    const [one, two] = await Promise.all([
      send(ctx, sessionId, { text: "one", attachments: [png.uploadId] }),
      send(ctx, sessionId, { text: "two", attachments: [png.uploadId] }),
    ]);
    const statuses = [one.status, two.status].sort();
    expect(statuses).toEqual([200, 409]);
  });

  it("sendMessage on the host route records the hash of the composed text", async () => {
    const ctx = await setup();
    const sessionId = await launched(ctx);
    const png = await store(ctx, "h.png", PNG, sessionId);
    await send(ctx, sessionId, { text: "hash me", attachments: [png.uploadId] });
    await until("sent", () => jsonl<Message>(ctx, sessionId, "messages").length === 2);
    const text = jsonl<Message>(ctx, sessionId, "messages")[1]?.text ?? "";
    const hashes = (
      ctx.api.db.prepare("SELECT prompt_sha256 FROM hub_messages").all() as Array<{
        prompt_sha256: string;
      }>
    ).map((row) => row.prompt_sha256);
    expect(hashes).toContain(sha(text));
  });
});

describe("the plugin route", () => {
  it("sends the composed text with paths and no images", async () => {
    const ctx = await setup();
    const sessionId = "5f0c2a8e-3b1d-4c6e-9a7f-2d4b8e1c0a93";
    const png = await store(ctx, "p.png", PNG);
    const sent: Array<{ action: string; text?: string; images?: unknown }> = [];
    const hashes: string[] = [];
    const sender = new MessageSender({
      roster: {
        hostView: () => undefined,
        pluginRoute: () => ({ state: "ok", actions: ["send_message"] }),
        entry: () => ({ record: { projectId: null } }),
      } as never,
      store: {
        entry: () => ({
          record: { live: true, holder: "plugin", state: "idle", origin: "ide", pid: 4711 },
        }),
      } as never,
      links: { get: () => undefined } as never,
      plugin: {
        send: async (_target: unknown, request: { action: string; text?: string }) => {
          sent.push(request);
          return { ok: true };
        },
        rescan: async () => undefined,
      } as never,
      answers: {
        begin: (_session: string, hash: string) => {
          hashes.push(hash);
          return {};
        },
        commit: () => undefined,
        abort: () => undefined,
        now: () => 0,
      } as never,
      uploads: ctx.api.uploads,
    });
    // The session must exist for the upload to bind (a session row is not needed: bind checks the id).
    const outcome = await sender.send({ sessionId, text: "see", attachments: [png.uploadId] });
    expect(outcome).toMatchObject({ ok: true, delivery: "plugin" });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain("see\n\n<hub-attachments");
    expect(sent[0]?.text).toContain(`${ctx.api.uploads.root}/${sessionId}/`);
    expect(sent[0]).not.toHaveProperty("images");
    expect(hashes).toEqual([sha(sent[0]?.text ?? "")]);
    expect(ctx.api.uploads.get(png.uploadId)?.sentAt).not.toBeNull();
  });
});
