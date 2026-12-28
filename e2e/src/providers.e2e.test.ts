/**
 * FB-49 P9 and P12: provider plugins end to end with the reference plugin
 * (`examples/provider-reference`) and its fake agent. NO real `claude` runs: the cores below
 * point `claudeBin` at a stub that lists no agents, so this file may run beside anything and
 * never counts against the one-real-`claude`-at-a-time rule. Each case starts a dev core on a
 * temp home.
 *
 * Asserted here: hello/negotiation, session upsert/ended into the roster and snapshot, notices,
 * capability changes, usage, plugin storage, restart policy, flood, a v1 plugin beside it, the
 * control side (launch, message, interrupt, stop, continue, model), the read side
 * (conversation, outline, live nudges, artifacts, commands) and, since P12, the events any
 * plugin sends for attention, subagents and turns: a permission request listed, answered once
 * (CAS) and never kept in the store, a suggestion and a question answered, invalid answers,
 * a request answered elsewhere, a request reopened under the same id after a plugin crash and
 * after a core restart, the subagent tree with silence, status ask, flag, false alarm and the
 * watchdog log (short `watchdog*Ms` values), turn ends and the hub-message ledger
 * (`hub_messages`, `turn.end`), and an upload delivered beside the text, bound and shown in
 * the conversation. FB-83: a request with its detail on demand (nowhere in the database files)
 * and subagents reported by the agent's own watchdog.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Database } from "node:sqlite";
import {
  AdminProviders,
  type Attention,
  AttentionList,
  type AttentionSummary,
  ConversationPage,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  type ProviderInfo,
  type Session,
  type Snapshot,
  type SubagentSummary,
  Upload,
  WatchdogLogPage,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { adminRequest, type EventStream, HubClient } from "./support/hub-client.ts";
import { e2eDir, REPO_ROOT } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const PLUGIN = join(REPO_ROOT, "examples", "provider-reference", "plugin.ts");
/** A fake `claude` behind the real session host (no model, no tokens). */
const FAKE_CLAUDE = join(REPO_ROOT, "packages", "session-host", "test", "fake-claude.mjs");
const FAKE_AGENT = join(REPO_ROOT, "examples", "provider-reference", "fake-agent.ts");
/** Restart backoff of the dev cores (the real one is 1 s, 5 s, 30 s). */
const FAST_RESTARTS = { AGENT_HUB_PROVIDER_RESTART_MS: "600,600,600" };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<T>(
  what: string,
  probe: () => T | Promise<T>,
  ms = 15_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}

/** The fake agent as its own process, plus a script client for `emit`. */
class FakeAgent {
  readonly dir = mkdtempSync(join(tmpdir(), "ah-ag-"));
  readonly socket = join(this.dir, "a.sock");
  private child: ChildProcess | null = null;

  async start(): Promise<void> {
    this.child = spawn(
      process.execPath,
      [FAKE_AGENT, "--socket", this.socket, "--exit-with-parent"],
      {
        stdio: ["pipe", "pipe", "inherit"],
      },
    );
    await new Promise<void>((resolve) => this.child?.stdout?.once("data", () => resolve()));
  }

  async script(cmd: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const socket = createConnection(this.socket);
    await new Promise((resolve) => socket.once("connect", resolve));
    const answer = new Promise<Record<string, unknown>>((resolve) =>
      socket.once("data", (chunk) => resolve(JSON.parse(String(chunk)))),
    );
    socket.write(`${JSON.stringify({ rid: 1, cmd, ...body })}\n`);
    const reply = await answer;
    socket.destroy();
    return reply;
  }

  emit(event: Record<string, unknown>) {
    return this.script("script.emit", { event });
  }

  stop(): void {
    this.child?.kill();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** A `claude` that lists no agents: the hand-wired Claude poller finds nothing and runs nothing. */
function stubClaude(dir: string): string {
  const path = join(dir, "claude");
  writeFileSync(path, "#!/bin/sh\necho '[]'\n");
  chmodSync(path, 0o755);
  return path;
}

/** A v1 (FB-15) plugin: one watch-only session in `root`. */
function v1Plugin(dir: string, root: string): string {
  const path = join(dir, "watcher.mjs");
  writeFileSync(
    path,
    `export default { id: "watcher", name: "Watcher", start(ctx) {
  // Repeated: the project may be registered after the plugin starts (an unknown cwd is dropped).
  const report = () => ctx.report({ type: "session", sessionId: "w1", cwd: ${JSON.stringify(root)}, state: "working", title: "legacy" });
  report();
  setInterval(report, 300).unref();
} };\n`,
  );
  return path;
}

interface Rig {
  dir: string;
  agent: FakeAgent;
  core: DevCore;
  client: HubClient;
  stream: EventStream;
  root: string;
  snapshot(): Promise<Snapshot>;
  session(id: string): Promise<Session | undefined>;
  provider(id: string): Promise<ProviderInfo | undefined>;
  admin(): Promise<AdminProviders>;
  state(provider: string, key: string): unknown;
  dispose(): Promise<void>;
}

async function rig(
  name: string,
  config: (c: { dir: string; agent: FakeAgent; root: string }) => Record<string, unknown>,
  env: Record<string, string> = {},
  home?: string,
): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), "ah-prov-"));
  const root = e2eDir(`providers-${name}`);
  const agent = new FakeAgent();
  await agent.start();
  const core = await startDevCore(config({ dir, agent, root }), {
    env,
    ...(home === undefined ? {} : { home }),
  });
  const client = await HubClient.pair(core.baseUrl, core.adminSock);
  const registered = await client.command("projects.register", { path: root });
  expect(registered.status, JSON.stringify(registered.body)).toBe(200);
  ProjectsRegisterAccepted.parse(registered.body);
  const stream = await client.events();
  // `self` is read at call time: a restart swaps `core`, `client` and `stream` (`restartCore`).
  const snapshot = () => self.client.snapshot();
  const self: Rig = {
    dir,
    agent,
    core,
    client,
    stream,
    root,
    snapshot,
    session: async (id) => (await snapshot()).sessions.find((s) => s.sessionId === id),
    provider: async (id) => (await snapshot()).providers?.find((p) => p.id === id),
    admin: async () =>
      AdminProviders.parse(
        (await adminRequest(self.core.adminSock, "GET", "/admin/v1/providers")).body,
      ),
    state(provider, key) {
      const db = new Database(join(self.core.home, "hub.db"), { readOnly: true });
      try {
        const row = db
          .prepare("SELECT value_json FROM provider_state WHERE provider = ? AND key = ?")
          .get(provider, key) as { value_json: string } | undefined;
        return row ? JSON.parse(row.value_json) : undefined;
      } finally {
        db.close();
      }
    },
    async dispose() {
      self.stream.close();
      await self.core.dispose();
      agent.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return self;
}

/** The reference plugin in a v2 config; Claude is not connected, its poller runs a stub. */
const referenceOnly = ({ dir, agent }: { dir: string; agent: FakeAgent }) => ({
  configVersion: 2,
  providers: [PLUGIN],
  providerOptions: {
    reference: { agentSocket: agent.socket },
    claude: { claudeBin: stubClaude(dir) },
  },
});

const frames = (rig: Rig, type: string): EventEnvelope[] =>
  rig.stream.events.filter((e) => e.type === type);

/** Stops the core cleanly and starts it again on the same home and ports (the agent lives on). */
async function restartCore(r: Rig): Promise<void> {
  r.stream.close();
  const { home, offset } = r.core;
  await r.core.stop();
  r.core = await startDevCore({}, { reuse: { home, offset } });
  r.client = await HubClient.pair(r.core.baseUrl, r.core.adminSock);
  r.stream = await r.client.events();
}

/** Reads the hub's database read-only (the way `rig.state` does). */
function queryDb<T>(r: Rig, sql: string, ...params: Array<string | number>): T[] {
  const db = new Database(join(r.core.home, "hub.db"), { readOnly: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

const errorCode = (body: unknown): string | undefined =>
  (body as { error?: { code?: string } }).error?.code;

/** The fake agent's inbox: what the plugin sent it, without the listing calls. */
async function inboxOf(r: Rig): Promise<Array<Record<string, unknown>>> {
  return ((await r.agent.script("script.inbox")).inbox as Array<Record<string, unknown>>).filter(
    (request) => request.cmd !== "models",
  );
}

/** Every attention request the hub shows, open or resolved, newest first. */
async function attentionOf(r: Rig, state: "open" | "recent" = "open"): Promise<AttentionSummary[]> {
  const answer = await r.client.http("GET", `/api/v1/attention?state=${state}`);
  expect(answer.status).toBe(200);
  return AttentionList.parse(answer.body).items;
}

async function attentionById(r: Rig, id: string): Promise<Attention> {
  const answer = await r.client.http("GET", `/api/v1/attention/${id}`);
  expect(answer.status).toBe(200);
  return answer.body as Attention;
}

/** The agent asks; resolves with the hub's summary of the request (found by its tool name). */
async function askAndFind(
  r: Rig,
  sessionId: string,
  key: string,
  extra: Record<string, unknown> = {},
): Promise<AttentionSummary> {
  await r.agent.emit({
    ev: "ask",
    key,
    id: sessionId,
    type: "permission",
    tool: `tool-${key}`,
    input: `input of ${key}`,
    ...extra,
  });
  return until(`attention ${key}`, async () =>
    (await attentionOf(r)).find((a) => a.toolName === `tool-${key}`),
  );
}

const answerOf = (r: Rig, attentionId: string, body: Record<string, unknown> = {}) =>
  r.client.command("attention.answer", { attentionId, behavior: "allow", ...body });

describe.skipIf(!ENABLED)(
  "provider plugins (reference plugin, fake agent)",
  { timeout: 60_000 },
  () => {
    mkdirSync(join(REPO_ROOT, "sandbox", "e2e"), { recursive: true });

    describe("a single plugin: roster, notices, capabilities, usage, storage", () => {
      let r: Rig;
      beforeAll(async () => {
        r = await rig("single", referenceOnly);
      });
      afterAll(async () => {
        await r?.dispose();
      });

      it("negotiates API v2: one provider, on, with its manifest data", async () => {
        const info = await until("reference on", async () => {
          const p = await r.provider("reference");
          return p?.state === "on" ? p : null;
        });
        expect((await r.snapshot()).providers?.map((p) => p.id)).toEqual(["reference"]);
        expect(info.name).toBe("Reference Agent");
        expect(info.capabilities).toMatchObject({
          sessions: true,
          launch: true,
          models: { effort: true, switchRunning: true },
          context: { categories: true },
          suggestions: true,
          usage: true,
        });
        expect(info.texts.held_elsewhere?.en).toBe("Held in the IDE");
        expect(info.notices).toEqual([]);
        const admin = await r.admin();
        expect(admin.providers).toEqual([
          expect.objectContaining({
            id: "reference",
            api: 2,
            agent: "fake-agent",
            state: "on",
            offReason: null,
          }),
        ]);
      });

      it("keeps plugin storage (metadata) in provider_state", async () => {
        expect(await until("boots", () => r.state("reference", "boots"))).toBe(1);
      });

      it("admits a session upsert in a registered project, prefixed, with steer and model", async () => {
        await r.agent.emit({
          ev: "session",
          id: "s1",
          cwd: r.root,
          title: "first",
          status: "busy",
          model: "smart",
          effort: "high",
        });
        const session = await until("session", () => r.session("reference:s1"));
        expect(session).toMatchObject({
          provider: "reference",
          title: "first",
          state: "working",
          live: true,
          steer: { message: true, interrupt: true, stop: true, model: true },
          model: { value: "smart", displayName: "Smart One" },
          effort: "high",
        });
        expect(session.projectId).toMatch(/^prj_/);
        expect(frames(r, "session.added").length).toBeGreaterThan(0);
      });

      it("seeded the plugin with no stored sessions: one empty chunk, done", async () => {
        expect(await until("seeded", () => r.state("reference", "seeded"))).toEqual({
          ids: [],
          chunks: 1,
        });
      });

      it("applies one session.batch of three sessions (two upserts and one ended) at once", async () => {
        const before = frames(r, "session.added").length;
        await r.agent.emit({
          ev: "sessions",
          list: [
            { id: "b1", cwd: r.root, title: "one", status: "busy" },
            { id: "b2", cwd: r.root, title: "two", status: "idle" },
            { id: "b3", cwd: r.root, title: "three", status: "gone" },
          ],
        });
        const b1 = await until("b1", () => r.session("reference:b1"));
        const b2 = await until("b2", () => r.session("reference:b2"));
        expect(b1).toMatchObject({ state: "working", title: "one", live: true });
        expect(b2).toMatchObject({ state: "idle", title: "two" });
        // The gone one was never live: no session, no event.
        expect(await r.session("reference:b3")).toBeUndefined();
        expect(frames(r, "session.added").length).toBe(before + 2);
        const origins = frames(r, "session.added")
          .slice(before)
          .map((e) => (e.data as { session: { sessionId: string } }).session.sessionId);
        expect(origins.sort()).toEqual(["reference:b1", "reference:b2"]);
      });

      it("drops a session outside every registered project", async () => {
        await r.agent.emit({ ev: "session", id: "stray", cwd: tmpdir(), status: "idle" });
        await sleep(500);
        expect(await r.session("reference:stray")).toBeUndefined();
      });

      it("maps the agent's tool activity to activity kinds", async () => {
        const kinds: Array<[string, string]> = [
          ["think", "thinking"],
          ["write", "writing"],
          ["search", "searching"],
          ["run", "running"],
          ["ask", "calling_user"],
        ];
        for (const [kind, expected] of kinds) {
          await r.agent.emit({ ev: "tool", id: "s1", kind, tool: "t" });
          await until(`activity ${expected}`, async () => {
            return (await r.session("reference:s1"))?.activity.kind === expected;
          });
        }
      });

      it("marks a failed tool call (toolErrorAt)", async () => {
        await r.agent.emit({ ev: "tool", id: "s1", kind: "run", tool: "bash", failed: true });
        await until("toolErrorAt", async () => (await r.session("reference:s1"))?.toolErrorAt);
      });

      it("carries the context fill (AD-118)", async () => {
        await r.agent.emit({ ev: "fill", id: "s1", used: 50_000, limit: 200_000 });
        const session = await until(
          "context",
          async () => (await r.session("reference:s1"))?.context,
        );
        expect(session).toMatchObject({ usedTokens: 50_000, limitTokens: 200_000, pct: 25 });
      });

      it("serves the context categories route: 200 with a free row, 404 unknown, 422 withdrawn (P11)", async () => {
        const ok = await r.client.http("GET", "/api/v1/sessions/reference:s1/context");
        expect(ok.status, JSON.stringify(ok.body)).toBe(200);
        const rows = (ok.body as { categories: Array<{ kind: string; label: string }> }).categories;
        expect(rows.length).toBeGreaterThan(1);
        expect(rows.some((row) => row.kind === "free")).toBe(true);
        expect(rows.every((row) => row.label.length > 0)).toBe(true);
        const unknown = await r.client.http("GET", "/api/v1/sessions/reference:nope/context");
        expect(unknown.status).toBe(404);
        expect(unknown.body).toMatchObject({ error: { code: "session_not_found" } });
        await r.agent.emit({ ev: "caps", patch: { context: { categories: false } } });
        try {
          await until("context withdrawn", async () => {
            const p = await r.provider("reference");
            return p?.capabilities.context?.categories === false ? p : null;
          });
          const refused = await r.client.http("GET", "/api/v1/sessions/reference:s1/context");
          expect(refused.status).toBe(422);
          expect(refused.body).toMatchObject({ error: { code: "unsupported" } });
        } finally {
          await r.agent.emit({ ev: "caps", patch: { context: { categories: true } } });
        }
      });

      it("shows waiting, then idle, and a session held elsewhere as watch-only", async () => {
        await r.agent.emit({ ev: "session", id: "s1", status: "blocked" });
        await until("waiting", async () => (await r.session("reference:s1"))?.state === "waiting");
        expect((await r.session("reference:s1"))?.waitingFor).toBe("permission");
        await r.agent.emit({ ev: "session", id: "s1", status: "idle", heldBy: "ide" });
        const held = await until("held", async () => {
          const s = await r.session("reference:s1");
          return s?.steer.reason === "held_elsewhere" ? s : null;
        });
        expect(held).toMatchObject({
          state: "idle",
          holder: "plugin",
          steer: {
            message: false,
            interrupt: false,
            takeOver: true,
            settingsReason: "held_elsewhere",
          },
        });
      });

      it("sends sessions asleep when the agent says they are gone", async () => {
        await r.agent.emit({ ev: "session", id: "s1", heldBy: null, status: "gone" });
        const gone = await until("asleep", async () => {
          const s = await r.session("reference:s1");
          return s?.state === "asleep" ? s : null;
        });
        expect(gone).toMatchObject({ live: false, steer: { message: false } });
      });

      it("turns a notice into provider.updated and back", async () => {
        await r.agent.emit({ ev: "notice", code: "notice.quota", tone: "warn", active: true });
        const on = await until("notice on", async () => {
          const p = await r.provider("reference");
          return p?.notices.length ? p : null;
        });
        expect(on.notices).toEqual([{ code: "notice.quota", tone: "warn" }]);
        expect(on.texts["notice.quota"]?.en).toBe("Usage limit almost reached");
        expect(frames(r, "provider.updated").length).toBeGreaterThan(0);
        await r.agent.emit({ ev: "notice", code: "notice.quota", tone: "warn", active: false });
        await until(
          "notice off",
          async () => (await r.provider("reference"))?.notices.length === 0,
        );
      });

      it("applies capabilities.changed to the provider info", async () => {
        await r.agent.emit({ ev: "caps", patch: { usage: false, commands: false } });
        const info = await until("caps", async () => {
          const p = await r.provider("reference");
          return p?.capabilities.usage === false ? p : null;
        });
        expect(info.capabilities.commands).toBe(false);
        expect(info.capabilities.launch).toBe(true);
      });

      it("publishes usage.updated as provider.usage", async () => {
        await r.agent.emit({
          ev: "usage",
          plan: "Pro",
          windows: [
            {
              name: "5 hours",
              usedPct: 40,
              resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
            },
            {
              name: "Week",
              usedPct: 85,
              resetsAt: new Date(Date.now() + 86_400_000).toISOString(),
            },
          ],
        });
        const frame = await r.stream.waitFor(
          (e) =>
            e.type === "provider.usage" &&
            (e.data as { usage: { indicator?: { valuePct: number } } | null }).usage?.indicator
              ?.valuePct === 15,
          8000,
        );
        const data = frame.data as { provider: string; usage: { indicator: { tone: string } } };
        expect(data.provider).toBe("reference");
        expect(data.usage.indicator.tone).toBe("warn");
      });
    });

    describe("attention of a plugin: requests, answers, suggestions and questions (P12)", () => {
      let r: Rig;
      beforeAll(async () => {
        r = await rig("attention", referenceOnly);
        await until("on", async () => (await r.provider("reference"))?.state === "on");
        await r.agent.emit({ ev: "session", id: "s1", cwd: r.root, status: "idle" });
        await until("session", () => r.session("reference:s1"));
      });
      afterAll(async () => {
        await r?.dispose();
      });

      it("lists a permission request with a readable detail; two answers at once give one 200 and one 409; the store keeps no detail", async () => {
        const summary = await askAndFind(r, "s1", "k1");
        expect(summary).toMatchObject({
          sessionId: "reference:s1",
          kind: "permission",
          state: "open",
          channel: "host",
          answerable: true,
        });
        expect((await r.session("reference:s1"))?.attentionCount).toBe(1);
        expect((await attentionById(r, summary.id)).detail).toMatchObject({
          inputText: "input of k1",
          questions: [],
          suggestions: [],
        });

        const [first, second] = await Promise.all([
          answerOf(r, summary.id),
          answerOf(r, summary.id),
        ]);
        const statuses = [first.status, second.status].sort();
        expect(statuses, JSON.stringify([first.body, second.body])).toEqual([200, 409]);
        const loser = first.status === 409 ? first : second;
        expect(errorCode(loser.body)).toBe("already_resolved");

        // The agent heard one answer.
        const answers = (await inboxOf(r)).filter((q) => q.cmd === "answer" && q.key === "k1");
        expect(answers).toEqual([expect.objectContaining({ behavior: "allow" })]);
        expect((await attentionById(r, summary.id)).summary).toMatchObject({
          state: "answered_in_hub",
          resolvedBy: "hub",
          decision: "allow",
        });
        expect((await attentionById(r, summary.id)).detail).toBeNull();
        const [row] = queryDb<{ detail_json: string | null; input_json: string | null }>(
          r,
          "SELECT detail_json, input_json FROM attention_requests WHERE id = ?",
          summary.id,
        );
        expect(row).toEqual({ detail_json: null, input_json: null });
        expect((await r.session("reference:s1"))?.attentionCount).toBe(0);
      });

      it("answers with a suggestion; an unknown suggestion is a 400 and nothing reaches the agent", async () => {
        const summary = await askAndFind(r, "s1", "k2", {
          rules: [{ id: "r1", label: "Always allow bash", scope: "rules", subject: "bash" }],
        });
        expect((await attentionById(r, summary.id)).detail?.suggestions).toEqual([
          expect.objectContaining({ suggestionId: "r1", label: "Always allow bash" }),
        ]);
        const bad = await answerOf(r, summary.id, { suggestionId: "nope" });
        expect(bad.status, JSON.stringify(bad.body)).toBe(400);
        expect((await attentionById(r, summary.id)).summary.state).toBe("open");
        expect((await inboxOf(r)).filter((q) => q.cmd === "answer" && q.key === "k2")).toEqual([]);

        const good = await answerOf(r, summary.id, { suggestionId: "r1" });
        expect(good.status, JSON.stringify(good.body)).toBe(200);
        expect((await inboxOf(r)).filter((q) => q.cmd === "answer" && q.key === "k2")).toEqual([
          expect.objectContaining({ behavior: "allow", suggestionId: "r1" }),
        ]);
      });

      it("answers a question; answers that do not match the questions are a 400", async () => {
        const summary = await askAndFind(r, "s1", "k3", {
          type: "question",
          questions: [{ text: "Pick one?", header: "Pick", options: ["A", "B"] }],
        });
        expect(summary.kind).toBe("question");
        expect((await attentionById(r, summary.id)).detail?.questions).toEqual([
          expect.objectContaining({
            question: "Pick one?",
            header: "Pick",
            options: [
              { label: "A", description: null },
              { label: "B", description: null },
            ],
          }),
        ]);
        for (const answers of [{}, { "Another question?": "A" }]) {
          const bad = await answerOf(r, summary.id, { answers });
          expect(bad.status, JSON.stringify(bad.body)).toBe(400);
          expect(errorCode(bad.body)).toBe("invalid_answers");
        }
        expect((await attentionById(r, summary.id)).summary.state).toBe("open");
        expect((await inboxOf(r)).filter((q) => q.cmd === "answer" && q.key === "k3")).toEqual([]);

        const good = await answerOf(r, summary.id, { answers: { "Pick one?": "B" } });
        expect(good.status, JSON.stringify(good.body)).toBe(200);
        expect((await inboxOf(r)).filter((q) => q.cmd === "answer" && q.key === "k3")).toEqual([
          expect.objectContaining({ answers: { "Pick one?": "B" } }),
        ]);
      });

      it("a rev reaches the agent with the answer; another rev under the same key is another request (P13)", async () => {
        const first = await askAndFind(r, "s1", "k7", { rev: "r1" });
        // The agent changes the content under the same key and bumps the rev: a new request.
        await r.agent.emit({
          ev: "ask",
          key: "k7",
          id: "s1",
          type: "permission",
          tool: "tool-k7",
          input: "other content of k7",
          rev: "r2",
        });
        const second = await until("a new request", async () =>
          (await attentionOf(r)).find((a) => a.toolName === "tool-k7" && a.id !== first.id),
        );
        expect((await attentionById(r, first.id)).summary.state).toBe("gone");
        // Nobody can approve what they did not see: the old card is closed.
        const late = await answerOf(r, first.id);
        expect(late.status, JSON.stringify(late.body)).toBe(409);
        expect((await inboxOf(r)).filter((q) => q.cmd === "answer" && q.key === "k7")).toEqual([]);

        const good = await answerOf(r, second.id);
        expect(good.status, JSON.stringify(good.body)).toBe(200);
        expect((await inboxOf(r)).filter((q) => q.cmd === "answer" && q.key === "k7")).toEqual([
          expect.objectContaining({ behavior: "allow", rev: "r2" }),
        ]);
        // A request with no rev sends none.
        const plain = await askAndFind(r, "s1", "k8");
        expect((await answerOf(r, plain.id)).status).toBe(200);
        const [sent] = (await inboxOf(r)).filter((q) => q.cmd === "answer" && q.key === "k8");
        expect(sent).toBeDefined();
        expect(sent?.rev ?? null).toBeNull();
      });

      it("a request answered elsewhere ends answered_elsewhere, and a late answer is a 409", async () => {
        const summary = await askAndFind(r, "s1", "k4");
        await r.agent.emit({ ev: "ask_done", key: "k4", by: "elsewhere" });
        const done = await until("answered elsewhere", async () => {
          const found = await attentionById(r, summary.id);
          return found.summary.state === "answered_elsewhere" ? found : null;
        });
        expect(done.summary.resolvedBy).toBe("elsewhere");
        expect(done.detail).toBeNull();
        const late = await answerOf(r, summary.id);
        expect(late.status).toBe(409);
        expect(errorCode(late.body)).toBe("already_resolved");
      });

      it("an answer to a request the agent no longer holds is already_resolved, not a failure", async () => {
        const summary = await askAndFind(r, "s1", "k5");
        // The agent drops it without telling the plugin (a script client plays "the terminal").
        expect((await r.agent.script("answer", { key: "k5", behavior: "allow" })).known).toBe(true);
        const late = await answerOf(r, summary.id);
        expect(late.status, JSON.stringify(late.body)).toBe(409);
        expect(errorCode(late.body)).toBe("already_resolved");
        const found = await attentionById(r, summary.id);
        expect(found.summary.state).not.toBe("open");
        expect(found.summary.resolvedBy).toBe("elsewhere");
      });

      it("drops a request of a session the roster does not know, without naming it in the log", async () => {
        await r.agent.emit({
          ev: "ask",
          key: "k6",
          id: "nobody",
          type: "permission",
          tool: "tool-k6",
        });
        await sleep(500);
        expect((await attentionOf(r)).some((a) => a.toolName === "tool-k6")).toBe(false);
        // The log names no unknown session id and no key.
        expect(r.core.logs().some((l) => JSON.stringify(l).includes("nobody"))).toBe(false);
      });
    });

    describe("a request survives a plugin crash and a core restart (P12)", () => {
      let r: Rig;
      beforeAll(async () => {
        r = await rig("attention-restart", referenceOnly, FAST_RESTARTS);
        await until("on", async () => (await r.provider("reference"))?.state === "on");
        await r.agent.emit({ ev: "session", id: "s1", cwd: r.root, status: "idle" });
        await until("session", () => r.session("reference:s1"));
      });
      afterAll(async () => {
        await r?.dispose();
      });

      it("a crash ends the open request gone, and the restarted plugin reopens it under the same id", async () => {
        const summary = await askAndFind(r, "s1", "kc");
        await r.agent.emit({ ev: "crash" });
        const ended = await r.stream.waitFor(
          (e) =>
            e.type === "attention.resolved" &&
            (e.data as { attention: AttentionSummary }).attention.id === summary.id,
          15_000,
        );
        expect((ended.data as { attention: AttentionSummary }).attention).toMatchObject({
          state: "gone",
          resolvedBy: "session_end",
        });
        // The agent still holds the request: the plugin sends it again after its restart.
        const back = await until("reopened", async () => {
          const found = (await attentionOf(r)).find((a) => a.id === summary.id);
          return found ?? null;
        });
        expect(back).toMatchObject({ state: "open", resolvedAt: null, resolvedBy: null });
        expect((await attentionOf(r)).filter((a) => a.toolName === "tool-kc")).toHaveLength(1);
        expect((await r.session("reference:s1"))?.attentionCount).toBe(1);
        const answered = await answerOf(r, summary.id);
        expect(answered.status, JSON.stringify(answered.body)).toBe(200);
        expect((await inboxOf(r)).filter((q) => q.cmd === "answer" && q.key === "kc")).toHaveLength(
          1,
        );
      });

      it("a core restart with an open request reopens it under the same id once the plugin is back", async () => {
        const summary = await askAndFind(r, "s1", "kr");
        await restartCore(r);
        const back = await until(
          "reopened after the restart",
          async () => (await attentionOf(r)).find((a) => a.id === summary.id) ?? null,
          25_000,
        );
        expect(back).toMatchObject({ state: "open", sessionId: "reference:s1", answerable: true });
        expect((await attentionOf(r)).filter((a) => a.toolName === "tool-kr")).toHaveLength(1);
        // The restart did not leave a second row for the same request.
        const rows = queryDb<{ id: string; state: string }>(
          r,
          "SELECT id, state FROM attention_requests WHERE tool_name = ?",
          "tool-kr",
        );
        expect(rows).toEqual([{ id: summary.id, state: "open" }]);
        const answered = await answerOf(r, summary.id);
        expect(answered.status, JSON.stringify(answered.body)).toBe(200);
        expect((await inboxOf(r)).filter((q) => q.cmd === "answer" && q.key === "kr")).toHaveLength(
          1,
        );
      });
    });

    describe("subagents of a plugin: tree, silence, status ask, flag, false alarm (P12)", () => {
      let r: Rig;
      const subagent = async (): Promise<SubagentSummary | undefined> =>
        (await r.snapshot()).subagents.find(
          (s) => s.sessionId === "reference:s1" && s.agentId === "w1",
        );
      const log = async () => {
        const answer = await r.client.http(
          "GET",
          `/api/v1/sessions/${encodeURIComponent("reference:s1")}/watchdog?limit=100`,
        );
        expect(answer.status).toBe(200);
        return WatchdogLogPage.parse(answer.body).items;
      };
      beforeAll(async () => {
        // The tick is 10 s: silence after 2 s, the ask from 3 s, the flag from 12 s of silence.
        r = await rig("subagents", (c) => ({
          ...referenceOnly(c),
          watchdogSilentMs: 2000,
          watchdogAskMs: 3000,
          watchdogFlagMs: 12_000,
          watchdogAutoAsk: true,
        }));
        await until("on", async () => (await r.provider("reference"))?.state === "on");
        await r.agent.emit({ ev: "session", id: "s1", cwd: r.root, status: "idle" });
        await until("session", () => r.session("reference:s1"));
      });
      afterAll(async () => {
        await r?.dispose();
      });

      it("shows a background worker in the tree, then silence, the fixed status ask, the flag and a false alarm", async () => {
        await r.agent.emit({
          ev: "worker",
          id: "s1",
          workerId: "w1",
          status: "running",
          kind: "researcher",
        });
        const tracked = await until("tracked", subagent);
        expect(tracked).toMatchObject({
          sessionId: "reference:s1",
          agentType: "researcher",
          shape: "background",
          state: "running",
          endedAt: null,
        });

        // Silence: no sign of life. The ask goes to the parent session, with the fixed text.
        await until(
          "silent",
          async () => ((await subagent())?.state !== "running" ? true : null),
          40_000,
        );
        const asked = await until(
          "ask_sent",
          async () => (await log()).find((e) => e.kind === "ask_sent"),
          40_000,
        );
        expect(asked.detail).toMatchObject({ origin: "auto" });
        const ask = (await inboxOf(r)).find(
          (q) => q.cmd === "message" && String(q.text).startsWith("agent-hub status check:"),
        );
        expect(ask).toMatchObject({ session: "s1" });
        expect(String(ask?.text)).toContain("researcher");
        expect(String(ask?.text)).toContain("has shown no activity for");

        // The flag, then the user calls it a false alarm.
        const flagged = await until(
          "flagged",
          async () => {
            const sub = await subagent();
            return sub?.state === "flagged_stuck" ? sub : null;
          },
          60_000,
        );
        expect(flagged.episode).toMatchObject({ flagReason: "no_output", falseAlarm: false });
        const marked = await r.client.command("subagents.markFalseAlarm", {
          sessionId: "reference:s1",
          agentId: "w1",
          episodeId: flagged.episode?.episodeId,
          falseAlarm: true,
        });
        expect(marked.status, JSON.stringify(marked.body)).toBe(200);
        expect((await subagent())?.episode?.falseAlarm).toBe(true);

        // A sign of life ends the episode.
        await r.agent.emit({ ev: "worker_beat", id: "s1", workerId: "w1", beat: "event" });
        await until("running again", async () =>
          (await subagent())?.state === "running" ? true : null,
        );

        const kinds = (await log()).map((e) => e.kind);
        expect(kinds).toEqual(
          expect.arrayContaining([
            "silence_start",
            "ask_sent",
            "flagged",
            "false_alarm",
            "cleared",
          ]),
        );
        // No ask text and no content in the log rows.
        expect(JSON.stringify(await log())).not.toContain("status check");
      });

      it("ends the row when the worker finishes, and when the session goes away", async () => {
        await r.agent.emit({ ev: "worker", id: "s1", workerId: "w1", status: "done" });
        const done = await until("finished", async () => {
          const sub = await subagent();
          return sub?.state === "finished" ? sub : null;
        });
        expect(done.endedAt).not.toBeNull();
        await r.agent.emit({ ev: "worker", id: "s1", workerId: "w2", status: "running" });
        await until("w2", async () =>
          (await r.snapshot()).subagents.find((s) => s.agentId === "w2"),
        );
        await r.agent.emit({ ev: "session", id: "s1", status: "gone" });
        const gone = await until("w2 ended", async () => {
          const sub = (await r.snapshot()).subagents.find((s) => s.agentId === "w2");
          return sub?.state === "finished" ? sub : null;
        });
        expect(gone.endReason).toBe("session_gone");
      });
    });

    describe("detail on demand and reported subagents (FB-83)", () => {
      let r: Rig;
      const reported = async (): Promise<SubagentSummary[]> =>
        (await r.snapshot()).subagents.filter((s) => s.sessionId === "reference:s1");
      beforeAll(async () => {
        r = await rig("on-demand", referenceOnly);
        await until("on", async () => (await r.provider("reference"))?.state === "on");
        await r.agent.emit({ ev: "session", id: "s1", cwd: r.root, status: "idle" });
        await until("session", () => r.session("reference:s1"));
      });
      afterAll(async () => {
        await r?.dispose();
      });

      /** The bytes of the database and its WAL, as text. */
      const databaseText = () =>
        ["hub.db", "hub.db-wal"]
          .map((name) => join(r.core.home, name))
          .filter((path) => existsSync(path))
          .map((path) => readFileSync(path).toString("latin1"))
          .join("");
      const secret = "SECRET-ON-DEMAND-7f3a";

      it("reads and answers a request whose content is never stored", async () => {
        const summary = await askAndFind(r, "s1", "od1", {
          input: secret,
          rev: "r1",
          onDemand: true,
        });
        expect((await attentionById(r, summary.id)).detail).toMatchObject({ inputText: secret });
        expect(databaseText()).not.toContain(secret);
        const answered = await answerOf(r, summary.id);
        expect(answered.status, JSON.stringify(answered.body)).toBe(200);
        const answers = (await inboxOf(r)).filter((q) => q.cmd === "answer" && q.key === "od1");
        expect(answers).toEqual([expect.objectContaining({ behavior: "allow", rev: "r1" })]);
        expect(databaseText()).not.toContain(secret);
      });

      it("keeps the request open when the detail does not come, and ends it when it is gone", async () => {
        const hung = await askAndFind(r, "s1", "od2", { rev: "r1", onDemand: true, mute: true });
        const read = await r.client.http("GET", `/api/v1/attention/${hung.id}`);
        expect(read.status).toBe(503);
        const answered = await answerOf(r, hung.id);
        expect(answered.status, JSON.stringify(answered.body)).toBe(503);
        expect((await attentionOf(r)).some((a) => a.id === hung.id)).toBe(true);
        expect((await inboxOf(r)).some((q) => q.cmd === "answer" && q.key === "od2")).toBe(false);

        const dropped = await askAndFind(r, "s1", "od3", { rev: "r1", onDemand: true });
        await r.agent.script("script.drop_ask", { key: "od3" });
        const late = await answerOf(r, dropped.id);
        expect(late.status, JSON.stringify(late.body)).toBe(409);
        expect((await attentionById(r, dropped.id)).summary.state).toBe("gone");
      });

      it("shows the agent's own watchdog verdicts, asks and marks through it, and drops them", async () => {
        const capabilities = (await r.provider("reference"))?.capabilities;
        await r.agent.emit({
          ev: "caps",
          patch: { ...capabilities, subagents: { reported: true } },
        });
        await until(
          "reported",
          async () => (await r.provider("reference"))?.capabilities.subagents?.reported,
        );
        await r.agent.emit({
          ev: "report",
          id: "s1",
          complete: true,
          workers: [
            {
              workerId: "w1",
              kind: "researcher",
              phase: "stuck",
              episodeId: "epi_01J00000000000000000000001",
            },
            { workerId: "w2", phase: "running" },
          ],
        });
        await until("two", async () => ((await reported()).length === 2 ? true : null));
        expect((await r.session("reference:s1"))?.subagentCounts).toMatchObject({
          running: 2,
          flagged: 1,
        });

        const asked = await r.client.command("subagents.askStatus", {
          sessionId: "reference:s1",
          agentId: "w1",
        });
        expect(asked.status, JSON.stringify(asked.body)).toBe(200);
        const marked = await r.client.command("subagents.markFalseAlarm", {
          sessionId: "reference:s1",
          agentId: "w1",
          episodeId: "epi_01J00000000000000000000001",
          falseAlarm: true,
        });
        expect(marked.status, JSON.stringify(marked.body)).toBe(200);
        expect((await reported()).find((s) => s.agentId === "w1")?.episode?.falseAlarm).toBe(true);
        const inbox = await inboxOf(r);
        expect(inbox.map((q) => q.cmd)).toEqual(
          expect.arrayContaining(["worker_ask", "worker_false_alarm"]),
        );
        expect(
          queryDb<{ n: number }>(
            r,
            "SELECT COUNT(*) AS n FROM watchdog_events WHERE session_id = ?",
            "reference:s1",
          ),
        ).toEqual([{ n: 0 }]);

        // `complete`: the list replaces what was held.
        await r.agent.emit({
          ev: "report",
          id: "s1",
          complete: true,
          workers: [{ workerId: "w2", phase: "running" }],
        });
        await until("one", async () => ((await reported()).length === 1 ? true : null));
        await r.agent.emit({ ev: "session", id: "s1", status: "gone" });
        await until("none", async () => ((await reported()).length === 0 ? true : null));
      });
    });

    describe("turns and uploads of a plugin: the hub-message ledger and attachments (P12)", () => {
      let r: Rig;
      const count = (sql: string, ...params: Array<string | number>) =>
        queryDb<{ n: number }>(r, sql, ...params)[0]?.n ?? 0;
      beforeAll(async () => {
        r = await rig("turns", referenceOnly);
        await until("on", async () => (await r.provider("reference"))?.state === "on");
        await r.agent.emit({ ev: "session", id: "s1", cwd: r.root, status: "idle" });
        await until("session", () => r.session("reference:s1"));
      });
      afterAll(async () => {
        await r?.dispose();
      });

      it("a hub message is matched by the turn that starts: one hub_messages row, one hub answer, one hub turn.end, an unseen turn end", async () => {
        const sent = await r.client.command("sessions.sendMessage", {
          sessionId: "reference:s1",
          text: "hello from the hub",
        });
        expect(sent.status, JSON.stringify(sent.body)).toBe(200);
        const sha = createHash("sha256").update("hello from the hub").digest("hex");
        await until("matched", () =>
          count(
            "SELECT COUNT(*) AS n FROM hub_messages WHERE session_id = ? AND prompt_sha256 = ? AND matched_at IS NOT NULL",
            "reference:s1",
            sha,
          ),
        );
        expect(
          count("SELECT COUNT(*) AS n FROM hub_messages WHERE session_id = ?", "reference:s1"),
        ).toBe(1);

        expect((await r.session("reference:s1"))?.unseenTurnEndAt ?? null).toBeNull();
        await r.agent.emit({ ev: "session", id: "s1", status: "idle" });
        await r.agent.emit({ ev: "turn", edge: "end", id: "s1" });
        const unseen = await until(
          "unseen turn end",
          async () => (await r.session("reference:s1"))?.unseenTurnEndAt,
        );
        expect(Date.parse(unseen)).toBeGreaterThan(Date.now() - 60_000);

        await until("turn.end", () =>
          count(
            "SELECT COUNT(*) AS n FROM metric_events WHERE name = 'turn.end' AND session_id = ?",
            "reference:s1",
          ),
        );
        expect(
          queryDb<{ origin: string }>(
            r,
            "SELECT origin FROM metric_events WHERE name = 'turn.end' AND session_id = ?",
            "reference:s1",
          ),
        ).toEqual([{ origin: "hub" }]);
        expect(
          queryDb<{ origin: string }>(
            r,
            "SELECT origin FROM metric_events WHERE name = 'answer.message' AND session_id = ?",
            "reference:s1",
          ),
        ).toEqual([{ origin: "hub" }]);
      });

      it("a turn typed at the agent itself is counted elsewhere, once", async () => {
        await sleep(30);
        await r.agent.emit({
          ev: "turn",
          edge: "start",
          id: "s1",
          prompt: "typed in the terminal",
        });
        await until("elsewhere message", () =>
          count(
            "SELECT COUNT(*) AS n FROM metric_events WHERE name = 'answer.message' AND origin = 'elsewhere' AND session_id = ?",
            "reference:s1",
          ),
        );
        await sleep(30);
        await r.agent.emit({ ev: "turn", edge: "end", id: "s1" });
        await until(
          "second turn.end",
          () =>
            count(
              "SELECT COUNT(*) AS n FROM metric_events WHERE name = 'turn.end' AND session_id = ?",
              "reference:s1",
            ) === 2,
        );
        const turns = queryDb<{ origin: string }>(
          r,
          "SELECT origin FROM metric_events WHERE name = 'turn.end' AND session_id = ? ORDER BY ended_at, id",
          "reference:s1",
        );
        expect(turns.map((t) => t.origin)).toEqual(["hub", "elsewhere"]);
        // Still one hub message and one hub answer.
        expect(
          count("SELECT COUNT(*) AS n FROM hub_messages WHERE session_id = ?", "reference:s1"),
        ).toBe(1);
      });

      it("an upload goes to the agent beside the text, is bound as sent, and shows in the conversation", async () => {
        const uploaded = await fetch(
          `${r.client.baseUrl}/api/v1/uploads?sessionId=${encodeURIComponent("reference:s1")}`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${r.client.token}`,
              "content-type": "application/octet-stream",
              "x-upload-name": encodeURIComponent("notes.txt"),
            },
            body: "the attached notes\n",
          },
        );
        expect(uploaded.status).toBe(201);
        const upload = Upload.parse(await uploaded.json());

        const sent = await r.client.command("sessions.sendMessage", {
          sessionId: "reference:s1",
          text: "read the file",
          attachments: [upload.uploadId],
        });
        expect(sent.status, JSON.stringify(sent.body)).toBe(200);

        // The agent got the text as written and the file beside it, not folded into the text.
        const message = (await inboxOf(r)).find(
          (q) => q.cmd === "message" && q.text === "read the file",
        );
        expect(message).toBeDefined();
        const files = message?.attachments as Array<{
          uploadId: string;
          name: string;
          path: string;
        }>;
        expect(files).toEqual([
          expect.objectContaining({ uploadId: upload.uploadId, name: "notes.txt" }),
        ]);
        expect(readFileSync(files[0]?.path ?? "", "utf8")).toBe("the attached notes\n");

        // The hash of the text alone matched the turn the agent started.
        const sha = createHash("sha256").update("read the file").digest("hex");
        await until("matched", () =>
          count(
            "SELECT COUNT(*) AS n FROM hub_messages WHERE session_id = ? AND prompt_sha256 = ? AND matched_at IS NOT NULL",
            "reference:s1",
            sha,
          ),
        );

        // The upload is sent now: it cannot be deleted any more.
        const refused = await fetch(`${r.client.baseUrl}/api/v1/uploads/${upload.uploadId}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${r.client.token}` },
        });
        expect(refused.status).toBe(409);
        expect(errorCode(await refused.json())).toBe("upload_sent");

        const page = await r.client.http(
          "GET",
          `/api/v1/sessions/${encodeURIComponent("reference:s1")}/conversation?limit=100`,
        );
        expect(page.status, JSON.stringify(page.body)).toBe(200);
        const item = ConversationPage.parse(page.body).items.find(
          (i) => i.kind === "user_text" && i.text === "read the file",
        );
        expect(item).toMatchObject({ origin: "hub" });
        expect(item?.attachments).toEqual([
          expect.objectContaining({
            uploadId: upload.uploadId,
            name: "notes.txt",
            kind: "text",
            expired: false,
            preview: false,
          }),
        ]);
        // No path and no name in the core's log.
        expect(r.core.stderr()).not.toContain("notes.txt");
      });

      it("a file attached to a launch goes to the agent, is bound to the new session, marked sent and shown in the chat (P13)", async () => {
        const uploaded = await fetch(`${r.client.baseUrl}/api/v1/uploads`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${r.client.token}`,
            "content-type": "application/octet-stream",
            "x-upload-name": encodeURIComponent("launch-notes.txt"),
          },
          body: "notes given at launch\n",
        });
        expect(uploaded.status).toBe(201);
        const upload = Upload.parse(await uploaded.json());
        const { projectId } = (await r.snapshot()).projects[0] as { projectId: string };

        const launched = await r.client.command("sessions.launch", {
          projectId,
          prompt: "start with the file",
          attachments: [upload.uploadId],
        });
        expect(launched.status, JSON.stringify(launched.body)).toBe(200);
        const { sessionId } = (launched.body as { result: { sessionId: string } }).result;
        await until("launched session", () => r.session(sessionId));

        // The agent got the staged path beside the prompt, and can read it after the launch.
        const request = (await inboxOf(r)).find(
          (q) => q.cmd === "launch" && q.prompt === "start with the file",
        );
        const files = request?.attachments as Array<{ uploadId: string; path: string }>;
        expect(files).toEqual([expect.objectContaining({ uploadId: upload.uploadId })]);
        const path = files[0]?.path ?? "";
        expect(readFileSync(path, "utf8")).toBe("notes given at launch\n");

        // Bound to the session by a second name for the same bytes, marked sent with a message id.
        const [row] = queryDb<{ session_id: string; sent_at: number | null; message_id: string }>(
          r,
          "SELECT session_id, sent_at, message_id FROM uploads WHERE id = ?",
          upload.uploadId,
        );
        expect(row?.session_id).toBe(sessionId);
        expect(row?.sent_at).not.toBeNull();
        expect(row?.message_id).toMatch(/^msg_/);
        const folder = `p-${createHash("sha256").update(sessionId, "utf8").digest("hex").slice(0, 32)}`;
        const linked = join(dirname(dirname(path)), folder, basename(path));
        expect(statSync(linked).ino).toBe(statSync(path).ino);

        // It shows in the conversation under the prompt.
        const page = await r.client.http(
          "GET",
          `/api/v1/sessions/${encodeURIComponent(sessionId)}/conversation?limit=100`,
        );
        const item = ConversationPage.parse(page.body).items.find(
          (i) => i.kind === "user_text" && i.text === "start with the file",
        );
        expect(item?.attachments).toEqual([
          expect.objectContaining({ uploadId: upload.uploadId, name: "launch-notes.txt" }),
        ]);

        // A second send of the same file is refused, and it cannot be deleted any more.
        const again = await r.client.command("sessions.sendMessage", {
          sessionId,
          text: "once more",
          attachments: [upload.uploadId],
        });
        expect(again.status, JSON.stringify(again.body)).toBe(409);
        expect(errorCode(again.body)).toBe("upload_sent");
        const refused = await fetch(`${r.client.baseUrl}/api/v1/uploads/${upload.uploadId}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${r.client.token}` },
        });
        expect(refused.status).toBe(409);
        expect(r.core.stderr()).not.toContain("launch-notes.txt");
      });
    });

    describe("Claude's context fill through its session host (P11)", () => {
      let r: Rig;
      beforeAll(async () => {
        // A host's socket path must fit 103 bytes: the macOS temp folder is too long for it.
        const home = mkdtempSync("/tmp/ahp-");
        r = await rig(
          "claude-context",
          () => ({
            configVersion: 2,
            providers: ["@agent-hub/provider-claude"],
            providerOptions: { claude: { claudeBin: FAKE_CLAUDE } },
          }),
          {},
          home,
        );
      });
      afterAll(async () => {
        await r?.dispose();
      });

      it("answers the last turn's categories, labelled by the plugin, and learns the window", async () => {
        const { projectId } = (await r.snapshot()).projects[0] as { projectId: string };
        const launched = await r.client.command("sessions.launch", {
          projectId,
          prompt: "hello",
          // The profile of whoever runs this may not trust the folder (FB-95).
          trustFolder: true,
        });
        expect(launched.status, JSON.stringify(launched.body)).toBe(200);
        const { sessionId } = (launched.body as { result: { sessionId: string } }).result;
        try {
          const detail = await until("context detail", async () => {
            const answer = await r.client.http("GET", `/api/v1/sessions/${sessionId}/context`);
            return answer.status === 200 ? answer.body : null;
          });
          expect(detail).toEqual({
            categories: [
              { id: "system_prompt", label: "Системний промпт", tokens: 5000, kind: "used" },
              { id: "messages", label: "Повідомлення", tokens: 14_210, kind: "used" },
              { id: "free_space", label: "Вільно", tokens: 380_790, kind: "free" },
              {
                id: "autocompact_buffer",
                label: "Резерв стиснення",
                tokens: 20_000,
                kind: "buffer",
              },
              { id: "other", label: "Інше", tokens: 10, kind: "used" },
            ],
          });
          const windows = await until("stored window", () => r.state("claude", "contextWindows"));
          expect(JSON.stringify(windows)).toContain("400000");
          // The ring's value on the session itself: exact, from the host.
          const session = await until("context on the session", async () => {
            const row = await r.session(sessionId);
            return row?.context ? row : null;
          });
          expect(session.context).toMatchObject({
            usedTokens: 19_210,
            limitTokens: 400_000,
            pct: 4.8,
            approximate: false,
          });
        } finally {
          // The host outlives its core by design: stop it here.
          await r.client.command("sessions.stop", { sessionId, interrupt: true });
          await until("stopped", async () => !(await r.session(sessionId))?.live);
        }
      });
    });

    describe("usage routes and the refresh throttle (P8)", () => {
      let r: Rig;
      const usageAsks = async () =>
        ((await r.agent.script("script.inbox")).inbox as Array<Record<string, unknown>>).filter(
          (request) => request.cmd === "usage",
        ).length;
      beforeAll(async () => {
        r = await rig("usage", referenceOnly);
        await until("on", async () => (await r.provider("reference"))?.state === "on");
      });
      afterAll(async () => {
        await r?.dispose();
      });

      it("serves the snapshot of a usage provider and 404 for an unknown one", async () => {
        // The paired events socket made the core refresh once at connect.
        const got = await until("usage route", async () => {
          const answer = await r.client.http("GET", "/api/v1/providers/reference/usage");
          return answer.status === 200 ? answer : null;
        });
        expect(got.body).toMatchObject({ refreshable: true, panel: { title: expect.any(String) } });
        expect((await r.client.http("GET", "/api/v1/providers/nope/usage")).status).toBe(404);
      });

      it("providers.refreshUsage answers the agent's snapshot and does not ask again within 30 s", async () => {
        const before = await usageAsks();
        const first = await r.client.command("providers.refreshUsage", { provider: "reference" });
        expect(first.status, JSON.stringify(first.body)).toBe(200);
        // The first command asks only when the connect did not (a snapshot the agent pushed before
        // the socket opened is fresh, so connecting asks nothing).
        const asked = await usageAsks();
        expect(asked - before).toBeLessThanOrEqual(1);
        expect(asked).toBeGreaterThanOrEqual(1);
        const second = await r.client.command("providers.refreshUsage", { provider: "reference" });
        expect(second.status).toBe(200);
        const usage = (first.body as { result: { usage: unknown } }).result.usage;
        expect(usage).toMatchObject({ refreshable: true });
        expect((second.body as { result: { usage: unknown } }).result.usage).toEqual(usage);
        expect(await usageAsks()).toBe(asked);
        const unknown = await r.client.command("providers.refreshUsage", { provider: "nope" });
        expect(unknown.status).toBe(422);
      });
    });

    describe("the control side through the gateway (P6)", () => {
      let r: Rig;
      const inbox = async () =>
        ((await r.agent.script("script.inbox")).inbox as Array<Record<string, unknown>>).filter(
          (request) => request.cmd !== "models",
        );
      const send = async (name: string, body: Record<string, unknown>) => {
        const answer = await r.client.command(name, body);
        return {
          status: answer.status,
          body: answer.body as { result?: { sessionId?: string }; sessionId?: string },
        };
      };
      beforeAll(async () => {
        r = await rig("control", referenceOnly);
        await until("on", async () => (await r.provider("reference"))?.state === "on");
      });
      afterAll(async () => {
        await r?.dispose();
      });

      it("lists one launch candidate with its option descriptors and markersMatch", async () => {
        const project = (await r.snapshot()).projects[0];
        const answer = await r.client.http("GET", `/api/v1/projects/${project?.projectId}/launch`);
        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({
          providers: [
            {
              provider: "reference",
              available: true,
              markersMatch: false,
              options: [{ id: "mode", kind: "choice", default: "safe" }],
            },
          ],
        });
        expect((await r.client.http("GET", "/api/v1/projects/prj_nope/launch")).status).toBe(404);
      });

      it("launches without `provider` for a single plugin, with options, model and effort", async () => {
        const project = (await r.snapshot()).projects[0];
        const launched = await send("sessions.launch", {
          projectId: project?.projectId,
          prompt: "build it",
          model: "smart",
          effort: "high",
          options: { mode: "fast" },
        });
        expect(launched.status, JSON.stringify(launched.body)).toBe(200);
        const sessionId = String(launched.body.result?.sessionId ?? launched.body.sessionId);
        // `proposedIds`: the hub named the session, and the agent took the name (FB-94 B1).
        expect(sessionId).toMatch(/^reference:[0-9a-f-]{36}$/);
        const session = await until("launched session", () => r.session(sessionId));
        expect(session).toMatchObject({ provider: "reference", model: { value: "smart" } });
        expect(
          frames(r, "session.added").some((e) => JSON.stringify(e.data).includes(sessionId)),
        ).toBe(true);
        expect(await inbox()).toContainEqual(
          expect.objectContaining({
            cmd: "launch",
            prompt: "build it",
            model: "smart",
            effort: "high",
            mode: "fast",
          }),
        );
      });

      it("refuses an unknown project and a provider that cannot launch", async () => {
        expect((await send("sessions.launch", { projectId: "prj_nope", prompt: "x" })).status).toBe(
          404,
        );
        const project = (await r.snapshot()).projects[0];
        const bad = await send("sessions.launch", {
          projectId: project?.projectId,
          prompt: "x",
          provider: "ghost",
        });
        expect(bad.status).toBe(422);
      });

      it("sends a message, interrupts the turn, stops and continues from the asleep session", async () => {
        const project = (await r.snapshot()).projects[0];
        const launched = await send("sessions.launch", {
          projectId: project?.projectId,
          prompt: "one",
        });
        const sessionId = String(launched.body.result?.sessionId ?? launched.body.sessionId);
        // The fake agent's turn stays busy until the hub interrupts it.
        const interrupted = await send("sessions.interrupt", { sessionId });
        expect(interrupted.status, JSON.stringify(interrupted.body)).toBe(200);
        // Not working any more: the plugin's code reaches the client as the API's.
        const again = await send("sessions.interrupt", { sessionId });
        expect(again.status).toBe(409);
        expect(JSON.stringify(again.body)).toContain("session_not_working");

        const message = await send("sessions.sendMessage", { sessionId, text: "second thing" });
        expect(message.status, JSON.stringify(message.body)).toBe(200);
        // The v1 wire names two channels: any plugin delivery other than the IDE route is `host`.
        expect(message.body.result).toMatchObject({
          delivery: "host",
          messageId: expect.any(String),
        });
        expect(await inbox()).toContainEqual(
          expect.objectContaining({ cmd: "message", text: "second thing" }),
        );

        const stopped = await send("sessions.stop", { sessionId });
        expect(stopped.status, JSON.stringify(stopped.body)).toBe(200);
        await until("asleep", async () => (await r.session(sessionId))?.state === "asleep");
        expect(
          (await send("sessions.sendMessage", { sessionId, text: "x" })).status,
        ).toBeGreaterThanOrEqual(409);

        const continued = await send("sessions.continue", { sessionId, text: "welcome back" });
        expect(continued.status, JSON.stringify(continued.body)).toBe(200);
        await until("live again", async () => (await r.session(sessionId))?.live === true);
        expect(await inbox()).toContainEqual(
          expect.objectContaining({ cmd: "continue", text: "welcome back" }),
        );
        // A live session cannot be continued: the plugin's `live` is the API's `session_live`.
        const live = await send("sessions.continue", { sessionId, text: "again" });
        expect(live.status).toBe(409);
        expect(JSON.stringify(live.body)).toContain("session_live");
      });

      it("switches the model: steer, the session's model and a setting_change record", async () => {
        const project = (await r.snapshot()).projects[0];
        const launched = await send("sessions.launch", {
          projectId: project?.projectId,
          prompt: "m",
        });
        const sessionId = String(launched.body.result?.sessionId ?? launched.body.sessionId);
        await until("session", () => r.session(sessionId));
        expect((await r.session(sessionId))?.steer.model).toBe(true);
        const switched = await send("sessions.setModel", {
          sessionId,
          model: "smart",
          effort: "low",
        });
        expect(switched.status, JSON.stringify(switched.body)).toBe(200);
        await until("model", async () => (await r.session(sessionId))?.model?.value === "smart");
        expect(await inbox()).toContainEqual(
          expect.objectContaining({ cmd: "set_model", model: "smart", effort: "low" }),
        );
        const page = await r.client.http(
          "GET",
          `/api/v1/sessions/${encodeURIComponent(sessionId)}/conversation`,
        );
        const items = (page.body as { items: Array<{ kind: string }> }).items;
        expect(items.some((item) => item.kind === "setting_change")).toBe(true);
      });
    });

    describe("the read side through the gateway (P5)", () => {
      let r: Rig;
      const id = "reference:s1";
      const get = async (path: string) => {
        const answer = await r.client.http("GET", path);
        return answer;
      };
      beforeAll(async () => {
        r = await rig("readside", referenceOnly);
        await r.agent.emit({
          ev: "session",
          id: "s1",
          cwd: r.root,
          title: "reads",
          status: "idle",
        });
        await until("session", () => r.session(id));
        for (const [role, text] of [
          ["user", "first question"],
          ["assistant", "first answer"],
          ["user", "second question"],
        ] as const) {
          await r.agent.script("script.line", { session: "s1", role, text });
        }
        await r.agent.script("script.line", {
          session: "s1",
          role: "tool",
          text: "ls",
          tool: { name: "bash", failed: false },
        });
      });
      afterAll(async () => {
        await r?.dispose();
      });

      it("serves the conversation page, an older page and the outline from the plugin", async () => {
        const newest = await get(`/api/v1/sessions/${encodeURIComponent(id)}/conversation`);
        expect(newest.status).toBe(200);
        const body = newest.body as {
          items: Array<{ itemId: string; kind: string; text?: string }>;
          headItemId: string | null;
          olderCursor: string | null;
          live: boolean;
        };
        expect(body.items.map((i) => i.itemId)).toEqual(["1:0", "2:0", "3:0", "4:0", "4:1"]);
        expect(body.items[0]).toMatchObject({ kind: "user_text", text: "first question" });
        expect(body).toMatchObject({ headItemId: "4:1", olderCursor: null, live: true });

        const small = await get(`/api/v1/sessions/${encodeURIComponent(id)}/conversation?limit=2`);
        const smallBody = small.body as { items: Array<{ itemId: string }>; olderCursor: string };
        expect(smallBody.items.map((i) => i.itemId)).toEqual(["4:0", "4:1"]);
        const older = await get(
          `/api/v1/sessions/${encodeURIComponent(id)}/conversation?limit=2&before=${encodeURIComponent(smallBody.olderCursor)}`,
        );
        expect(
          (older.body as { items: Array<{ itemId: string }> }).items.map((i) => i.itemId),
        ).toEqual(["2:0", "3:0"]);
        expect(
          (await get(`/api/v1/sessions/${encodeURIComponent(id)}/conversation?before=nope`)).status,
        ).toBe(400);

        const outline = await get(
          `/api/v1/sessions/${encodeURIComponent(id)}/conversation/outline`,
        );
        expect(outline.status).toBe(200);
        expect(
          (outline.body as { entries: Array<{ text: string }> }).entries.map((e) => e.text),
        ).toEqual(["first question", "second question"]);
        expect((await get("/api/v1/sessions/reference:nope/conversation")).status).toBe(404);
      });

      it("streams a new line live from conversation.changed, and resets on an unknown anchor", async () => {
        const socket = await r.client.frames();
        try {
          const isSub = (f: Record<string, unknown>) =>
            f.op === "subscription" && f.sessionId === id;
          socket.send({ op: "subscribe", sessionId: id, after: "4:1" });
          expect((await socket.waitFor(isSub, 5000)).status).toBe("active");
          const from = socket.frames.length;
          await r.agent.script("script.line", {
            session: "s1",
            role: "assistant",
            text: "live one",
          });
          const live = await socket.waitFor(
            (f) => f.op === "conversation" && f.sessionId === id,
            8000,
            from,
          );
          expect(live).toMatchObject({ reset: false, headItemId: "5:0" });
          expect((live.items as Array<{ itemId: string; text: string }>)[0]).toMatchObject({
            itemId: "5:0",
            text: "live one",
          });
          // A second socket with an anchor the agent never had gets a reset.
          const other = await r.client.frames();
          try {
            other.send({ op: "subscribe", sessionId: id, after: "99:0" });
            const reset = await other.waitFor(
              (f) => f.op === "conversation" && f.sessionId === id,
              8000,
            );
            expect(reset).toMatchObject({ reset: true, items: [] });
          } finally {
            await other.close();
          }
        } finally {
          await socket.close();
        }
      });

      it("records a shared file once inside the project and refuses one outside", async () => {
        const inside = join(r.root, "report.md");
        writeFileSync(inside, "# report\n");
        const outsideDir = mkdtempSync(join(tmpdir(), "ah-out-"));
        const outside = join(outsideDir, "secret.md");
        writeFileSync(outside, "secret\n");
        try {
          await r.agent.emit({ ev: "shared", id: "s1", path: outside, title: "Leak" });
          await r.agent.emit({ ev: "shared", id: "s1", path: inside, title: "Report" });
          const list = await until("artifact", async () => {
            const answer = await get(`/api/v1/sessions/${encodeURIComponent(id)}/artifacts`);
            const items = (answer.body as { items: Array<{ title: string; path: string }> }).items;
            return items.length > 0 ? items : null;
          });
          expect(list.map((a) => a.title)).toEqual(["Report"]);
          expect(list[0]?.path.endsWith("report.md")).toBe(true);
          expect(frames(r, "artifact.shared")).toHaveLength(1);
        } finally {
          rmSync(outsideDir, { recursive: true, force: true });
        }
      });

      it("lists a session's commands through the plugin; project reads stay Claude's", async () => {
        const commands = await get(`/api/v1/sessions/${encodeURIComponent(id)}/commands`);
        expect(commands.status).toBe(200);
        const body = commands.body as { source: string; commands: Array<{ name: string }> };
        expect(body.source).toBe("listing");
        expect(body.commands.map((c) => c.name)).toEqual(["review", "clear"]);
        expect((await get("/api/v1/sessions/reference:nope/commands")).status).toBe(404);
        // No Claude connected: the project-level lists keep their empty answers.
        const project = (await r.snapshot()).projects[0]?.projectId;
        const empty = await get(`/api/v1/projects/${project}/models`);
        expect(empty.body).toMatchObject({ source: "none", models: [] });
        const emptyCommands = await get(`/api/v1/projects/${project}/commands`);
        expect(emptyCommands.body).toMatchObject({ source: "none", commands: [] });
      });

      it("answers the project's commands and models of the provider named in `?provider=` (P14)", async () => {
        const project = (await r.snapshot()).projects[0]?.projectId;
        const commands = await get(`/api/v1/projects/${project}/commands?provider=reference`);
        expect(commands.status).toBe(200);
        expect(
          (commands.body as { commands: Array<{ name: string }> }).commands.map((c) => c.name),
        ).toEqual(["review", "clear"]);
        const models = await get(`/api/v1/projects/${project}/models?provider=reference`);
        expect(models.status).toBe(200);
        expect((models.body as { models: unknown[] }).models.length).toBeGreaterThan(0);
        // A provider that is not connected, or never was: the empty answers, never Claude's list.
        for (const other of ["claude", "ghost"]) {
          expect(
            (await get(`/api/v1/projects/${project}/commands?provider=${other}`)).body,
          ).toMatchObject({ source: "none", commands: [] });
          expect(
            (await get(`/api/v1/projects/${project}/models?provider=${other}`)).body,
          ).toMatchObject({ source: "none", models: [] });
        }
        expect((await get(`/api/v1/projects/${project}/models?provider=Bad_Id`)).status).toBe(400);
      });
    });

    describe("history of a plugin's sessions (P14)", () => {
      let r: Rig;
      const get = (path: string) => r.client.http("GET", path);
      beforeAll(async () => {
        r = await rig("history-plugin", referenceOnly);
        await until("on", async () => (await r.provider("reference"))?.state === "on");
      });
      afterAll(async () => {
        await r?.dispose();
      });

      it("lists a plugin's session in the project history, opens it and continues it (P14)", async () => {
        await r.agent.emit({
          ev: "session",
          id: "h1",
          cwd: r.root,
          title: "from history",
          status: "gone",
        });
        await r.agent.script("script.line", { session: "h1", role: "user", text: "old question" });
        const project = (await r.snapshot()).projects[0]?.projectId;
        const items = await until("history item", async () => {
          const answer = await get(`/api/v1/projects/${project}/history`);
          expect(answer.status).toBe(200);
          const list = (answer.body as { items: Array<{ sessionId: string }> }).items;
          return list.some((item) => item.sessionId === "reference:h1") ? list : null;
        });
        expect(items.find((item) => item.sessionId === "reference:h1")).toMatchObject({
          provider: "reference",
          state: "asleep",
          title: "from history",
        });
        const opened = await get("/api/v1/sessions/reference:h1/conversation");
        expect(opened.status).toBe(200);
        expect(JSON.stringify(opened.body)).toContain("old question");
        // An id the plugin's history does not list never reaches the plugin.
        const ghost = await r.client.command("sessions.continue", {
          sessionId: "reference:ghost",
          text: "hello?",
        });
        expect(ghost.status).toBe(404);
        const continued = await r.client.command("sessions.continue", {
          sessionId: "reference:h1",
          text: "back again",
        });
        expect(continued.status, JSON.stringify(continued.body)).toBe(200);
        const inbox = (await r.agent.script("script.inbox")).inbox as Array<
          Record<string, unknown>
        >;
        expect(inbox).toContainEqual(
          expect.objectContaining({ cmd: "continue", text: "back again" }),
        );
        // Live now: it leaves the history.
        await until("left the history", async () => {
          const answer = await get(`/api/v1/projects/${project}/history`);
          const list = (answer.body as { items: Array<{ sessionId: string }> }).items;
          return list.some((item) => item.sessionId === "reference:h1") ? null : true;
        });
      });
    });

    describe("a crashing plugin", () => {
      let r: Rig;
      beforeAll(async () => {
        r = await rig("crash", referenceOnly, FAST_RESTARTS);
      });
      afterAll(async () => {
        await r?.dispose();
      });

      it("restarts with its sessions asleep meanwhile, then switches off for good: crash_loop", async () => {
        await until("on", async () => (await r.provider("reference"))?.state === "on");
        await r.agent.emit({ ev: "session", id: "c1", cwd: r.root, status: "idle" });
        await until("session", () => r.session("reference:c1"));

        for (let crash = 1; crash <= 3; crash += 1) {
          await r.agent.emit({ ev: "crash" });
          await until(
            `restarting #${crash}`,
            async () => (await r.provider("reference"))?.state !== "on",
          );
          expect((await r.session("reference:c1"))?.state).toBe("asleep");
          if (crash === 1) {
            // The restarted plugin is seeded with the session the core stored for it.
            await until("seeded with c1", async () => {
              const seeded = r.state("reference", "seeded") as { ids: string[] } | undefined;
              return seeded?.ids.includes("c1");
            });
          }
          // The plugin welcomes again and re-reads the agent's sessions.
          await until(`back on #${crash}`, async () => {
            const s = await r.session("reference:c1");
            return (await r.provider("reference"))?.state === "on" && s?.state === "idle";
          });
          expect(await until("boots", () => r.state("reference", "boots"))).toBeGreaterThanOrEqual(
            crash,
          );
        }
        // The fourth crash within ten minutes: off.
        await r.agent.emit({ ev: "crash" });
        await until("off", async () => (await r.provider("reference"))?.state === "off");
        expect((await r.admin()).providers[0]).toMatchObject({
          state: "off",
          offReason: "crash_loop",
        });
        expect((await r.session("reference:c1"))?.state).toBe("asleep");
        expect(
          r.core.logs().some((l) => l.event === "provider_off" && l.reason === "crash_loop"),
        ).toBe(true);
      });
    });

    describe("a flooding plugin", () => {
      let r: Rig;
      beforeAll(async () => {
        r = await rig("flood", referenceOnly);
      });
      afterAll(async () => {
        await r?.dispose();
      });

      it("is switched off for good: flood, sessions asleep", async () => {
        await until("on", async () => (await r.provider("reference"))?.state === "on");
        await r.agent.emit({ ev: "session", id: "f1", cwd: r.root, status: "idle" });
        await until("session", () => r.session("reference:f1"));
        await r.agent.emit({ ev: "flood", n: 1200 });
        await until("off", async () => (await r.provider("reference"))?.state === "off");
        expect((await r.admin()).providers[0]).toMatchObject({ state: "off", offReason: "flood" });
        expect((await r.session("reference:f1"))?.state).toBe("asleep");
        // No restart after a flood.
        await sleep(600);
        expect((await r.provider("reference"))?.state).toBe("off");
      });
    });

    describe("a v1 plugin beside a v2 plugin (and the built-in Claude)", () => {
      let r: Rig;
      beforeAll(async () => {
        r = await rig("v1", ({ dir, agent, root }) => ({
          // Legacy config: Claude is listed first, `claudeBin` is its old top-level key.
          claudeBin: stubClaude(dir),
          providers: [PLUGIN, v1Plugin(dir, root)],
          providerOptions: { reference: { agentSocket: agent.socket } },
          configVersion: 1,
        }));
      });
      afterAll(async () => {
        await r?.dispose();
      });

      it("lists Claude, the v2 plugin and the v1 plugin; the v1 session is watch-only", async () => {
        const session = await until("watcher session", () => r.session("watcher:w1"));
        expect((await r.snapshot()).providers?.map((p) => p.id)).toEqual([
          "claude",
          "reference",
          "watcher",
        ]);
        expect(session).toMatchObject({
          provider: "watcher",
          state: "working",
          steer: { message: false, interrupt: false, reason: "watch_only" },
        });
        const admin = await r.admin();
        expect(admin.providers.map((p) => [p.id, p.api])).toEqual([
          ["claude", 2],
          ["reference", 2],
          ["watcher", 1],
        ]);
      });

      it("keeps the v2 plugin's sessions beside it", async () => {
        await r.agent.emit({ ev: "session", id: "v1", cwd: r.root, status: "idle" });
        expect(await until("reference session", () => r.session("reference:v1"))).toMatchObject({
          provider: "reference",
          steer: { message: true },
        });
      });

      it("lists both launch candidates with markersMatch and needs `provider` to launch", async () => {
        const project = (await r.snapshot()).projects[0];
        const path = `/api/v1/projects/${project?.projectId}/launch`;
        const before = await r.client.http("GET", path);
        expect(before.status).toBe(200);
        const rows = (
          before.body as {
            providers: Array<{
              provider: string;
              available: boolean;
              markersMatch: boolean;
              options: unknown[];
            }>;
          }
        ).providers;
        // The v1 plugin cannot launch: it is not a candidate.
        expect(rows.map((row) => row.provider)).toEqual(["claude", "reference"]);
        expect(rows.every((row) => row.available)).toBe(true);
        expect(rows.find((row) => row.provider === "claude")?.options[0]).toMatchObject({
          id: "permissions",
        });
        const ambiguous = await r.client.command("sessions.launch", {
          projectId: project?.projectId,
          prompt: "which one",
        });
        expect(ambiguous.status).toBe(400);
        expect(JSON.stringify(ambiguous.body)).toContain("provider_required");
        const named = await r.client.command("sessions.launch", {
          projectId: project?.projectId,
          prompt: "this one",
          provider: "reference",
        });
        expect(named.status, JSON.stringify(named.body)).toBe(200);
      });

      it("ranks by marker files: CLAUDE.md in a project root sets markersMatch for Claude only", async () => {
        const marked = e2eDir("providers-markers");
        writeFileSync(join(marked, "CLAUDE.md"), "# marker\n");
        const registered = await r.client.command("projects.register", { path: marked });
        expect(registered.status, JSON.stringify(registered.body)).toBe(200);
        const projectId = (registered.body as { result: { project: { projectId: string } } }).result
          .project.projectId;
        const got = await r.client.http("GET", `/api/v1/projects/${projectId}/launch`);
        const rows = (got.body as { providers: Array<{ provider: string; markersMatch: boolean }> })
          .providers;
        expect(rows.map((row) => [row.provider, row.markersMatch])).toEqual([
          ["claude", true],
          ["reference", false],
        ]);
      });
    });
  },
);
