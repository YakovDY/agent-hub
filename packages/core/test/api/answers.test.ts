/**
 * Answer origin for OKR-1 (E02 story 7, AD-46; criteria 1–3, 7): hub sends, `UserPromptSubmit`
 * matching, the weekly `answers`, `hub_messages` holding hashes only, and `origin` in the
 * conversation. Host sessions use the fake session host, plugin sessions a fake Swttch control
 * route; no `claude` runs here.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import {
  ConversationFrame,
  ConversationPage,
  ProjectsRegisterAccepted,
  SessionsContinueAccepted,
  SessionsLaunchAccepted,
  WeeklyMetrics,
} from "@agent-hub/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HistoryEntry } from "../../src/providers/claude/transcript/index.ts";
import { createLogger } from "../../src/log.ts";
import type { AgentRow } from "../../src/providers/claude/agents-poller/row.ts";
import { buildHookIngress } from "../../src/providers/claude/hook-ingress/ingress.ts";
import type { HookMeta } from "../../src/providers/claude/hook-ingress/meta.ts";
import type { RegistryFs } from "../../src/providers/claude/swttch/registry.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";
import { userMessage } from "../support/transcript.ts";
import { authed } from "../support/ws.ts";

const FAKE_HOST = fileURLToPath(new URL("../support/fake-host.mjs", import.meta.url));
const PLUGIN_SESSION = "5f0c2a8e-3b1d-4c6e-9a7f-2d4b8e1c0a93";
const PHPSTORM_SESSION = "6a1d3b9f-4c2e-4d7f-8b8a-3e5c9f2d1b04";
const PID = 4711;
const OWNER = 4702;
const DIR = "/reg";
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const fixture = (name: string): string =>
  readFileSync(new URL(`../../fixtures/swttch-0.39.1/${name}.json`, import.meta.url), "utf8");
const ACTIONS = (JSON.parse(fixture("capabilities")) as { actions: string[] }).actions;

class FakeFs implements RegistryFs {
  readonly files = new Map<string, string>();
  async readDir(): Promise<string[]> {
    return [...this.files.keys()];
  }
  async readFile(path: string): Promise<string> {
    const text = this.files.get(path.slice(DIR.length + 1));
    if (text === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return text;
  }
  watch() {
    return { close() {} };
  }
}

/** A fake control route recording every `send_message` body. */
class FakeRoute {
  readonly sent: Array<{ action: string; text?: string; messageUuid?: string }> = [];
  server: Server;
  port = 0;
  constructor() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          action: string;
          text?: string;
          messageUuid?: string;
        };
        res.setHeader("content-type", "application/json");
        if (body.action === "capabilities") {
          res.end(JSON.stringify({ ok: true, actions: ACTIONS }));
        } else {
          this.sent.push(body);
          res.end(fixture("send-message"));
        }
      });
    });
  }
  async listen(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }
  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

interface Ctx {
  api: TestApi;
  client: DeviceClient;
  sandbox: Sandbox;
  root: string;
  projectId: string;
  route: FakeRoute;
  fs: FakeFs;
}

const open: Ctx[] = [];

async function setup(): Promise<Ctx> {
  const sandbox = createSandbox("api-answers");
  const fs = new FakeFs();
  const route = new FakeRoute();
  await route.listen();
  const api = await createTestApi({
    listen: true,
    conversation: { debounceMs: 20 },
    homeDir: sandbox.dir("home"),
    swttch: { fs, dir: DIR, isAlive: () => true },
    launcher: { sessionHostEntry: FAKE_HOST, launchTimeoutMs: 5000 },
  });
  const client = await pairedDevice(api);
  const root = sandbox.dir("home/proj");
  const registered = await client.command("projects.register", {
    commandId: newCommandId(),
    path: root,
  });
  const projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
  const ctx = { api, client, sandbox, root, projectId, route, fs };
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
    await ctx.route.close();
    ctx.sandbox.remove();
  }
});

async function until(what: string, check: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function weekly(ctx: Ctx) {
  const response = await ctx.client.http({
    method: "GET",
    url: "/api/v1/metrics/weekly",
    token: ctx.client.token ?? undefined,
  });
  expect(response.status).toBe(200);
  return WeeklyMetrics.parse(response.body);
}

function kinds(read: WeeklyMetrics): Record<string, [number, number]> {
  return Object.fromEntries(read.answers.byKind.map((k) => [k.kind, [k.hub, k.elsewhere]]));
}

function pollRows(ctx: Ctx, rows: Array<Partial<AgentRow>>): void {
  const now = Date.now();
  ctx.api.apply({
    kind: "poll",
    rows: rows.map((row) => ({
      cwd: ctx.root,
      kind: "interactive",
      startedAt: now - 60_000,
      pid: PID,
      status: "idle",
      ...row,
    })) as AgentRow[],
    startedAt: { wall: now, mono: now },
    endedAt: { wall: now, mono: now },
  });
}

function prompt(ctx: Ctx, sessionId: string, text: string, pid: number | null = PID): void {
  ctx.api.apply({
    kind: "hook",
    event: "UserPromptSubmit",
    meta: { session_id: sessionId, cwd: ctx.root } as HookMeta,
    fields: ["prompt"],
    pid,
    at: { wall: Date.now(), mono: performance.now() },
    promptSha256: sha(text),
  });
}

/** A `UserPromptSubmit` through the real hook ingress (hashing included), applied like the core. */
async function ingressPrompt(ctx: Ctx, sessionId: string, text: string): Promise<void> {
  const token = "dGVzdHRva2VudGVzdHRva2VudGVzdHRva2VudGVzdHQ";
  const app = buildHookIngress({
    token,
    onHook: (signal) => ctx.api.apply(signal).some((change) => change.kind === "hookSeen"),
    log: createLogger({ dir: null }),
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/hook/v1/UserPromptSubmit",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-agent-hub-pid": String(PID),
      },
      payload: JSON.stringify({
        hook_event_name: "UserPromptSubmit",
        session_id: sessionId,
        cwd: ctx.root,
        prompt: text,
      }),
    });
    expect(response.statusCode).toBe(204);
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    await app.close();
  }
}

describe("answers: hub sends on a host session", { timeout: 30_000 }, () => {
  it("counts a launch, two messages, an interrupt and a continue; stores hashes only", async () => {
    const ctx = await setup();
    const texts = ["First prompt SECRET-1", "second SECRET-2", "[[long]]", "Continue SECRET-4"];
    const launched = await ctx.client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId: ctx.projectId,
      prompt: texts[0],
    });
    const { sessionId } = SessionsLaunchAccepted.parse(launched.body).result;
    await until("idle", () => ctx.api.roster.wireSession(sessionId)?.state === "idle");
    const send = (text: string) =>
      ctx.client.command("sessions.sendMessage", {
        commandId: newCommandId(),
        sessionId,
        text,
      });
    expect((await send(texts[1] as string)).status).toBe(200);
    await until("idle again", () => ctx.api.roster.wireSession(sessionId)?.state === "idle");
    expect((await send(texts[2] as string)).status).toBe(200);
    await until("working", () => ctx.api.roster.wireSession(sessionId)?.state === "working");
    const interrupted = await ctx.client.command("sessions.interrupt", {
      commandId: newCommandId(),
      sessionId,
    });
    expect(interrupted.status).toBe(200);
    await until(
      "idle after interrupt",
      () => ctx.api.roster.wireSession(sessionId)?.state === "idle",
    );

    await ctx.client.command("sessions.stop", { commandId: newCommandId(), sessionId });
    await until("asleep", () => ctx.api.roster.wireSession(sessionId)?.holder === "none");
    await until("host gone", () => ctx.api.links.get(sessionId) === undefined);
    const entry: HistoryEntry = {
      sessionId,
      title: "t",
      lastModified: Date.now() - 60_000,
      createdAt: Date.now() - 600_000,
      gitBranch: null,
      cwd: ctx.root,
    };
    ctx.api.reader.set(ctx.root, [entry]);
    const continued = await ctx.client.command("sessions.continue", {
      commandId: newCommandId(),
      sessionId,
      text: texts[3],
    });
    SessionsContinueAccepted.parse(continued.body);

    // Prompts of host sessions without a match are not counted elsewhere (host-only input).
    prompt(ctx, sessionId, texts[0] as string, null);
    prompt(ctx, sessionId, "not sent by the hub", null);

    const read = await weekly(ctx);
    expect(kinds(read)).toEqual({
      message: [2, 0],
      interrupt: [1, 0],
      launch: [1, 0],
      continue: [1, 0],
      approval: [0, 0],
      question: [0, 0],
    });
    expect(read.answers).toMatchObject({ hub: 5, elsewhere: 0, hubSharePct: 100 });

    const rows = ctx.api.db
      .prepare("SELECT * FROM hub_messages ORDER BY sent_at, id")
      .all() as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(4);
    expect(rows.map((row) => row.kind).sort()).toEqual([
      "continue",
      "launch",
      "message",
      "message",
    ]);
    for (const row of rows) {
      expect(row.prompt_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(row.channel).toBe("host");
      expect(row.sdk_uuid).toEqual(expect.any(String));
    }
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual([
      "channel",
      "id",
      "kind",
      "matched_at",
      "prompt_sha256",
      "sdk_uuid",
      "sent_at",
      "session_id",
    ]);
    expect(rows.map((row) => row.prompt_sha256).sort()).toEqual(texts.map(sha).sort());
    const dump = JSON.stringify(ctx.api.db.prepare("SELECT * FROM metric_events").all());
    for (const text of texts) {
      expect(dump).not.toContain(text);
      expect(ctx.api.logLines.join("")).not.toContain(text);
    }
  });

  it("reads a host session's hub message back as hub, on the page and in the stream", async () => {
    const ctx = await setup();
    const launched = await ctx.client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId: ctx.projectId,
      prompt: "hello",
    });
    const { sessionId } = SessionsLaunchAccepted.parse(launched.body).result;
    await until("idle", () => ctx.api.roster.wireSession(sessionId)?.state === "idle");
    // The fake host acks every message with this uuid (the SDK's own message uuid).
    const ackUuid = "00000000-0000-4000-8000-000000000000";
    ctx.api.conversationSdk.set(
      sessionId,
      [
        userMessage(sessionId, "launch text as the SDK saw it", { uuid: ackUuid }),
        userMessage(sessionId, "typed elsewhere"),
      ],
      [],
    );
    const page = await ctx.client.http({
      method: "GET",
      url: `/api/v1/sessions/${sessionId}/conversation`,
      token: ctx.client.token ?? undefined,
    });
    expect(page.status).toBe(200);
    const parsed = ConversationPage.parse(page.body);
    expect(parsed.items.map((item) => item.origin)).toEqual(["hub", "elsewhere"]);

    const { socket } = await authed(ctx.api, ctx.client.token ?? "");
    socket.ws.send(JSON.stringify({ op: "subscribe", sessionId, after: parsed.headItemId }));
    await socket.next((f) => (f as { op?: string }).op === "subscription");
    const text = "streamed hub message";
    const sent = await ctx.client.command("sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId,
      text,
    });
    expect(sent.status).toBe(200);
    ctx.api.conversationSdk.append(sessionId, userMessage(sessionId, text));
    ctx.api.conversationHub.notify(sessionId);
    const frame = ConversationFrame.parse(
      await socket.next((f) => (f as { op?: string }).op === "conversation"),
    );
    expect(frame.items.map((item) => item.origin)).toEqual(["hub"]);
    socket.ws.close();
  });

  it("records nothing when the launch is rejected after the host started (no wire session)", async () => {
    const ctx = await setup();
    vi.spyOn(ctx.api.roster, "wireSession").mockReturnValue(null);
    const launched = await ctx.client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId: ctx.projectId,
      prompt: "doomed launch",
    });
    expect(launched.status).toBe(502);
    expect(ctx.api.db.prepare("SELECT count(*) AS n FROM hub_messages").get()).toEqual({ n: 0 });
    expect(
      ctx.api.db
        .prepare("SELECT count(*) AS n FROM metric_events WHERE name LIKE 'answer.%'")
        .get(),
    ).toEqual({ n: 0 });
  });

  it("records nothing for a failed send", async () => {
    const ctx = await setup();
    const launched = await ctx.client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId: ctx.projectId,
      prompt: "hello",
    });
    const { sessionId } = SessionsLaunchAccepted.parse(launched.body).result;
    await until("idle", () => ctx.api.roster.wireSession(sessionId)?.state === "idle");
    const before = (await weekly(ctx)).answers;
    const refused = await ctx.client.command("sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId,
      text: "[[busy]]",
    });
    expect(refused.status).toBe(409);
    expect((await weekly(ctx)).answers).toEqual(before);
    expect(ctx.api.db.prepare("SELECT count(*) AS n FROM hub_messages").get()).toEqual({ n: 1 });
  });
});

describe("answers: plugin and PhpStorm sessions", { timeout: 30_000 }, () => {
  it("matches a routed message once, counts a typed prompt elsewhere, marks origins", async () => {
    const ctx = await setup();
    const token = `tok-${randomBytes(12).toString("hex")}`;
    pollRows(ctx, [{ sessionId: PLUGIN_SESSION }, { sessionId: PHPSTORM_SESSION, pid: 7777 }]);
    ctx.fs.files.set(
      "entry.json",
      JSON.stringify({
        ...(JSON.parse(fixture("registry-entry")) as Record<string, unknown>),
        pid: PID,
        sessionId: PLUGIN_SESSION,
        workingDir: ctx.root,
        owner: { pid: OWNER, argv1: "/path/to/backend.js" },
        control: { port: ctx.route.port, token },
      }),
    );
    await ctx.api.registry?.rescan();
    await until(
      "capabilities",
      () => ctx.api.roster.pluginRoute(PLUGIN_SESSION)?.state !== "pending",
    );
    expect(ctx.api.roster.wireSession(PHPSTORM_SESSION)?.holder).toBe("none");

    const text = "Hello from the hub, plugin route";
    const sent = await ctx.client.command("sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId: PLUGIN_SESSION,
      text,
    });
    expect(sent.status).toBe(200);
    const messageUuid = ctx.route.sent[0]?.messageUuid;
    expect(messageUuid).toMatch(/^[0-9a-f-]{36}$/);
    const row = ctx.api.db.prepare("SELECT * FROM hub_messages").get() as Record<string, unknown>;
    expect(row).toMatchObject({
      session_id: PLUGIN_SESSION,
      kind: "message",
      channel: "plugin",
      sdk_uuid: messageUuid,
      prompt_sha256: sha(text),
      matched_at: null,
    });

    // The plugin's UserPromptSubmit of that text, and a prompt typed in PhpStorm elsewhere.
    await ingressPrompt(ctx, PLUGIN_SESSION, text);
    await until(
      "matched",
      () =>
        (
          ctx.api.db.prepare("SELECT matched_at FROM hub_messages").get() as {
            matched_at: number | null;
          }
        ).matched_at !== null,
    );
    const typed = "typed in the IDE, not the hub";
    prompt(ctx, PHPSTORM_SESSION, typed, 7777);

    const read = await weekly(ctx);
    expect(kinds(read).message).toEqual([1, 1]);
    expect(read.answers).toMatchObject({ hub: 1, elsewhere: 1, hubSharePct: 50 });
    expect(
      (ctx.api.db.prepare("SELECT matched_at FROM hub_messages").get() as { matched_at: number })
        .matched_at,
    ).toEqual(expect.any(Number));
    const dump = JSON.stringify(ctx.api.db.prepare("SELECT * FROM hub_messages").all());
    expect(dump).not.toContain("Hello from the hub");

    // Conversations: hub-sent text (by hash) and a message uuid (by uuid) read `hub`.
    ctx.api.conversationSdk.set(
      PLUGIN_SESSION,
      [
        userMessage(PLUGIN_SESSION, text),
        userMessage(PLUGIN_SESSION, "plugin rewrote this", { uuid: messageUuid }),
        userMessage(PLUGIN_SESSION, "typed in plugin elsewhere"),
      ],
      [],
    );
    ctx.api.conversationSdk.set(PHPSTORM_SESSION, [userMessage(PHPSTORM_SESSION, typed)], []);
    const origins = async (sessionId: string) => {
      const page = await ctx.client.http({
        method: "GET",
        url: `/api/v1/sessions/${sessionId}/conversation`,
        token: ctx.client.token ?? undefined,
      });
      expect(page.status, JSON.stringify(page.body)).toBe(200);
      return ConversationPage.parse(page.body).items.map((item) => item.origin);
    };
    expect(await origins(PLUGIN_SESSION)).toEqual(["hub", "hub", "elsewhere"]);
    expect(await origins(PHPSTORM_SESSION)).toEqual(["elsewhere"]);
  });
});
