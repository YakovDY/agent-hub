/**
 * FB-49 P9: provider plugins end to end with the reference plugin (`examples/provider-reference`)
 * and its fake agent. NO real `claude` runs: the cores below point `claudeBin` at a stub that
 * lists no agents, so this file may run beside anything and never counts against the
 * one-real-`claude`-at-a-time rule. Each case starts a dev core on a temp home.
 *
 * What the current core can serve is asserted here (hello/negotiation, session upsert/ended into
 * the roster and snapshot, notices, capability changes, usage, plugin storage, restart policy,
 * flood, a v1 plugin beside it). Steps that need the API routes of P5 (read side) and P6
 * (control side) are `it.todo` with the story that enables them.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "node:sqlite";
import {
  AdminProviders,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  type ProviderInfo,
  type Session,
  type Snapshot,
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
  const snapshot = () => client.snapshot();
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
      AdminProviders.parse((await adminRequest(core.adminSock, "GET", "/admin/v1/providers")).body),
    state(provider, key) {
      const db = new Database(join(core.home, "hub.db"), { readOnly: true });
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
      stream.close();
      await core.dispose();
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

      // Needs the API routes of P5 (read side) and P6 (control side) on the plugin ops.
      // The reference plugin has no `uploads` capability (its agent reads text only): the
      // attachment path needs the P6 control ops and an uploads-capable plugin.
      it.todo("upload attachment delivered to the agent and enriched in the conversation (P6)");
      it.todo(
        "permission request answered in the hub: CAS, already_resolved on the second answer (P4/P6)",
      );
      it.todo("question answered; request answered elsewhere (P4/P6)");
      it.todo(
        "subagent start, silence, ask (fixed text reaches the agent), flag, false alarm (P4/P6)",
      );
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
        const launched = await r.client.command("sessions.launch", { projectId, prompt: "hello" });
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
        expect(sessionId).toMatch(/^reference:ag-/);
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
