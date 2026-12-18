/**
 * `subagents.askStatus` and the status ask end to end (E04 story 3, requirements 1, 2, 5, 6, 8):
 * hooks in with an injected watchdog clock, the command over HTTP, the real router-backed sender,
 * a fake session host (host channel) or the real Swttch adapter on a fake control route (plugin
 * channel). No `claude` and no Swttch run here.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  CommandRejected,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  SubagentEventData,
  SubagentsAskStatusAccepted,
} from "@agent-hub/contract";
import type { AgentRow } from "@agent-hub/provider-claude/agents-poller/row";
import type { HookEventName, HookMeta } from "@agent-hub/provider-claude/hook-ingress/meta";
import type { RegistryFs } from "@agent-hub/provider-claude/swttch/registry";
import { afterEach, describe, expect, it } from "vitest";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type AskHarness, createAskHarness, NoFiles } from "../support/ask-harness.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

const rejection = (answer: { status: number; body: unknown }) => ({
  status: answer.status,
  ...CommandRejected.parse(answer.body).error,
});

const ask = (
  client: DeviceClient,
  sessionId: string,
  agentId: string,
  commandId = newCommandId(),
) => client.command("subagents.askStatus", { commandId, sessionId, agentId });

describe("subagents.askStatus over the host channel", () => {
  let h: AskHarness;
  afterEach(async () => {
    await h?.close();
    h = undefined as never;
  });

  async function silent(agentId = "a1", background = true): Promise<void> {
    if (!h) h = await createAskHarness({});
    h.startAgent(agentId, { background });
    h.agentTool(agentId, `t_${agentId}`);
    h.hook("Stop");
    h.tick(15_000);
  }

  it("req 1: accepted with {delivery host, messageId}; the host gets the fixed text; rows and metric; clock unchanged", async () => {
    await silent();
    const before = h.one("a1");
    expect(before.state).toBe("silent");
    h.events.length = 0;
    const answer = await ask(h.client, h.sessionId, "a1");
    expect(answer.status).toBe(200);
    const result = SubagentsAskStatusAccepted.parse(answer.body).result;
    expect(result).toMatchObject({ delivery: "host" });
    expect(result.messageId).toMatch(/^msg_[0-9A-HJKMNP-TV-Z]{26}$/);
    const texts = h.hostMessages();
    expect(texts).toHaveLength(2); // the launch prompt and the ask
    const text = texts[1] ?? "";
    expect(text).toMatch(
      /^agent-hub status check: your background agent general-purpose \(started \d\d:\d\d\) has shown no activity for 1 min\. Check on it with your own tools and reply in one line; change nothing else\. Answer in the language of this conversation's previous messages\.$/,
    );
    const after = h.one("a1");
    expect(after).toMatchObject({ state: "status_asked", lastSignAt: before.lastSignAt });
    expect(after.episode?.askedAt).not.toBeNull();
    expect(after.ask).toEqual({ possible: false, reason: "already_asked" });
    const sent = h.logRows().find((row) => row.kind === "ask_sent");
    expect(sent).toMatchObject({ detail: { origin: "manual", channel: "host" } });
    expect(h.asksRows()).toEqual([
      expect.objectContaining({ session_id: h.sessionId, origin: "manual", detail: "host" }),
    ]);
    // The ask is a hub message for the answer ledger, never an `answer.*` metric (OKR-1).
    const ledger = h.api.db
      .prepare("SELECT kind, channel, prompt_sha256 FROM hub_messages WHERE kind = 'watchdog'")
      .all();
    expect(ledger).toEqual([
      {
        kind: "watchdog",
        channel: "host",
        prompt_sha256: createHash("sha256").update(text, "utf8").digest("hex"),
      },
    ]);
    const answers = h.api.db
      .prepare("SELECT name FROM metric_events WHERE name LIKE 'answer.%'")
      .all() as Array<{ name: string }>;
    expect(answers.map((row) => row.name)).toEqual(["answer.launch"]);
    // `subagent.updated` carries the ask and askedAt.
    const updates = h.events
      .filter((event: EventEnvelope) => event.type === "subagent.updated")
      .map((event) => SubagentEventData.parse(event.data).subagent);
    expect(updates.at(-1)).toMatchObject({
      state: "status_asked",
      ask: { possible: false, reason: "already_asked" },
    });
    expect(updates.at(-1)?.episode?.askedAt).not.toBeNull();
    // Idempotent: the same commandId again sends nothing.
    const commandId = newCommandId();
    const first = await ask(h.client, h.sessionId, "a1", commandId);
    expect(rejection(first)).toMatchObject({ status: 422, details: { reason: "already_asked" } });
    const again = await ask(h.client, h.sessionId, "a1", commandId);
    expect(again.body).toEqual(first.body);
    expect(h.hostMessages()).toHaveLength(2);
  });

  it("req 1/8: no row of the store or the log holds the ask text", async () => {
    await silent();
    await ask(h.client, h.sessionId, "a1");
    const dump = JSON.stringify([
      h.api.db.prepare("SELECT * FROM watchdog_events").all(),
      h.api.db.prepare("SELECT * FROM metric_events").all(),
      h.api.db.prepare("SELECT * FROM hub_messages").all(),
      h.api.db.prepare("SELECT * FROM subagents").all(),
      h.api.logLines,
    ]);
    expect(dump).not.toContain("status check");
    expect(dump).not.toContain("Check on it with your own tools");
  });

  it("a user sessions.sendMessage still records kind message and the answer.message metric", async () => {
    await silent();
    const answer = await h.client.command("sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId: h.sessionId,
      text: "Next please",
    });
    expect(answer.status).toBe(200);
    expect(
      h.api.db.prepare("SELECT kind, channel FROM hub_messages ORDER BY sent_at, rowid").all(),
    ).toEqual([
      { kind: "launch", channel: "host" },
      { kind: "message", channel: "host" },
    ]);
    expect(
      (
        h.api.db
          .prepare("SELECT name, origin FROM metric_events WHERE name = 'answer.message'")
          .all() as Array<{ origin: string }>
      ).map((row) => row.origin),
    ).toEqual(["hub"]);
  });

  it("req 2: a silent foreground subagent is refused ask_not_possible parent_in_subagent_call", async () => {
    h = await createAskHarness({});
    await silent("fg", false);
    expect(h.one("fg").ask).toEqual({ possible: false, reason: "parent_in_subagent_call" });
    expect(rejection(await ask(h.client, h.sessionId, "fg"))).toMatchObject({
      status: 422,
      code: "ask_not_possible",
      details: { reason: "parent_in_subagent_call" },
    });
    expect(h.hostMessages()).toHaveLength(1);
  });

  it("unknown subagent 404, a running one not_silent, a missing token 401", async () => {
    h = await createAskHarness({});
    h.startAgent("a1");
    h.agentTool("a1", "t1");
    h.hook("Stop");
    expect(rejection(await ask(h.client, h.sessionId, "nope"))).toMatchObject({
      status: 404,
      code: "subagent_not_found",
    });
    expect(rejection(await ask(h.client, h.sessionId, "a1"))).toMatchObject({
      status: 422,
      code: "ask_not_possible",
      details: { reason: "not_silent" },
    });
    const noToken = await h.api.http({
      method: "POST",
      url: "/api/v1/commands/subagents.askStatus",
      body: { commandId: newCommandId(), sessionId: h.sessionId, agentId: "a1" },
    });
    expect(noToken.status).toBe(401);
  });

  it("req 5: a session that is no longer live is refused session_not_live", async () => {
    await silent();
    const stopped = await h.client.command("sessions.stop", {
      commandId: newCommandId(),
      sessionId: h.sessionId,
    });
    expect(stopped.status).toBe(200);
    const deadline = Date.now() + 5000;
    while (h.api.roster.entry(h.sessionId)?.record.live) {
      if (Date.now() > deadline) throw new Error("session never ended");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(rejection(await ask(h.client, h.sessionId, "a1"))).toMatchObject({
      status: 409,
      code: "session_not_live",
    });
  });

  it("a host link that is gone refuses the ask (the router's own refusal) and records nothing", async () => {
    await silent();
    h.api.links.closeAll();
    const refused = rejection(await ask(h.client, h.sessionId, "a1"));
    expect(refused.status).toBeGreaterThanOrEqual(422);
    expect(["ask_not_possible", "channel_failed"]).toContain(refused.code);
    expect(h.kinds()).not.toContain("ask_sent");
    expect(h.asksRows()).toEqual([]);
    expect(h.one("a1").state).toBe("silent");
  });
});

// ---- plugin and terminal channels (req 6) --------------------------------------------------------

const SESSION = "5f0c2a8e-3b1d-4c6e-9a7f-2d4b8e1c0a93";
const TERMINAL = "6a1d3b9f-4c2e-4d7f-8b8a-3e5c9f2d1b04";
const PID = 4711;
const OWNER = 4702;
const DIR = "/reg";
const ALL_ACTIONS = JSON.parse(
  readFileSync(new URL("../../fixtures/swttch-0.39.1/capabilities.json", import.meta.url), "utf8"),
) as { actions: string[] };
const fixture = (name: string): string =>
  readFileSync(new URL(`../../fixtures/swttch-0.39.1/${name}.json`, import.meta.url), "utf8");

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

class FakeRoute {
  readonly seen: Array<{ action: string; text?: string }> = [];
  actions: string[] = ALL_ACTIONS.actions;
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
        };
        this.seen.push(body);
        res.setHeader("content-type", "application/json");
        res.end(
          body.action === "capabilities"
            ? JSON.stringify({ ok: true, actions: this.actions })
            : fixture("send-message"),
        );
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

describe("subagents.askStatus over the plugin route and for a terminal session", () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  async function setup() {
    const sandbox: Sandbox = createSandbox("api-watchdog-ask");
    const fs = new FakeFs();
    const route = new FakeRoute();
    await route.listen();
    let wall = Date.now();
    let mono = 100_000;
    const api: TestApi = await createTestApi({
      homeDir: sandbox.dir("home"),
      swttch: { fs, dir: DIR, isAlive: () => true },
      subagentFiles: new NoFiles(),
      watchdog: { silentMs: 15_000, askMs: 20_000, flagMs: 30_000 },
      watchdogClock: { wall: () => wall, mono: () => mono },
    });
    const client = await pairedDevice(api);
    const root = sandbox.dir("home/proj");
    ProjectsRegisterAccepted.parse(
      (await client.command("projects.register", { commandId: newCommandId(), path: root })).body,
    );
    closers.push(async () => {
      await api.close();
      await route.close();
      sandbox.remove();
    });
    const hook = (
      event: HookEventName,
      sessionId: string,
      pid: number,
      meta: Record<string, string> = {},
      subagent?: { runInBackground: boolean | null },
    ) => {
      wall += 10;
      mono += 10;
      api.apply({
        kind: "hook",
        event,
        meta: { session_id: sessionId, cwd: root, hook_event_name: event, ...meta } as HookMeta,
        fields: [],
        pid,
        at: { wall, mono },
        ...(subagent ? { subagent } : {}),
      });
    };
    const silentAgent = (sessionId: string, pid: number) => {
      hook("SessionStart", sessionId, pid);
      hook(
        "PreToolUse",
        sessionId,
        pid,
        { tool_name: "Agent", tool_use_id: "toolu_1" },
        {
          runInBackground: true,
        },
      );
      hook("SubagentStart", sessionId, pid, { agent_id: "a1", agent_type: "general-purpose" });
      hook("PostToolUse", sessionId, pid, { tool_name: "Agent", tool_use_id: "toolu_1" });
      hook("PreToolUse", sessionId, pid, {
        agent_id: "a1",
        agent_type: "general-purpose",
        tool_name: "Bash",
        tool_use_id: "t1",
      });
      hook("Stop", sessionId, pid);
      wall += 15_000;
      mono += 15_000;
      api.watchdog.tick();
    };
    return { api, client, route, fs, root, silentAgent };
  }

  it("req 6: a plugin-held session gets the ask through send_message (delivery plugin, channel route)", async () => {
    const ctx = await setup();
    const now = Date.now();
    ctx.api.apply({
      kind: "poll",
      rows: [
        {
          cwd: ctx.root,
          kind: "interactive",
          startedAt: now - 60_000,
          pid: PID,
          status: "idle",
          sessionId: SESSION,
        },
      ] as AgentRow[],
      startedAt: { wall: now, mono: now },
      endedAt: { wall: now, mono: now },
    });
    const entry = JSON.parse(fixture("registry-entry")) as Record<string, unknown>;
    ctx.fs.files.set(
      "entry.json",
      JSON.stringify({
        ...entry,
        pid: PID,
        sessionId: SESSION,
        workingDir: ctx.root,
        owner: { pid: OWNER, argv1: "/path/to/backend.js" },
        control: { port: ctx.route.port, token: `tok-${randomBytes(12).toString("hex")}` },
      }),
    );
    await ctx.api.registry?.rescan();
    const deadline = Date.now() + 5000;
    while (ctx.api.roster.pluginRoute(SESSION)?.state === "pending") {
      if (Date.now() > deadline) throw new Error("capabilities never answered");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    ctx.silentAgent(SESSION, PID);
    const summary = ctx.api.watchdog.summaries(Date.now() + 60_000).find((s) => s.agentId === "a1");
    expect(summary?.state).toBe("silent");
    const answer = await ask(ctx.client, SESSION, "a1");
    expect(answer.status).toBe(200);
    expect(SubagentsAskStatusAccepted.parse(answer.body).result).toMatchObject({
      delivery: "plugin",
    });
    const sent = ctx.route.seen.filter((call) => call.action === "send_message");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain(
      "agent-hub status check: your background agent general-purpose",
    );
    const row = ctx.api.db
      .prepare("SELECT detail_json FROM watchdog_events WHERE kind = 'ask_sent'")
      .get() as { detail_json: string };
    expect(JSON.parse(row.detail_json)).toEqual({ origin: "manual", channel: "route" });
  });

  it("req 6: a terminal session is refused ask_not_possible no_message_channel / terminal_session", async () => {
    const ctx = await setup();
    ctx.silentAgent(TERMINAL, 4800);
    const found = ctx.api.watchdog
      .summaries(Date.now() + 60_000)
      .find((s) => s.sessionId === TERMINAL);
    expect(found).toMatchObject({
      state: "silent",
      ask: { possible: false, reason: "no_message_channel" },
    });
    expect(rejection(await ask(ctx.client, TERMINAL, "a1"))).toMatchObject({
      status: 422,
      code: "ask_not_possible",
      details: { reason: "no_message_channel", steerReason: "terminal_session" },
    });
    expect(ctx.route.seen.filter((call) => call.action === "send_message")).toEqual([]);
  });
});
