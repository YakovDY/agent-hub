/**
 * FB-49 P12-P14, mixed: the built-in Claude provider (a real `claude`, haiku, two model turns)
 * and the reference plugin with its fake agent connected to ONE dev core, both with sessions in
 * one registered project (gated: `AGENT_HUB_E2E=1`). Every other e2e runs one of them alone.
 *
 * Model turns: session A (one Bash prompt, held open in the hub) and session B (one word, then
 * stopped, so it is an asleep session of Claude's history). Nothing else asks the model.
 *
 * Asserted through the API and the event stream:
 * 1. `providers` lists both on; each session carries its own provider; no id crosses over.
 * 2. History holds both providers' sessions, every item names its `provider`, the order is by
 *    last activity (a plugin item older and one newer than Claude's), and paging with `limit=2`
 *    returns each item exactly once.
 * 3. While the plugin's `history.list` fails, Claude's history comes within 3 s and
 *    `incomplete` names the plugin only.
 * 4. Project `commands` and `models` with `?provider=` give each provider's own lists; without
 *    the parameter, Claude's.
 * 5. One open request of each provider: both in the snapshot, the answer to the plugin's reaches
 *    only the plugin's agent while Claude's stays open, the answer to Claude's reaches only Claude.
 * 6. Opening the plugin's history session reads the plugin's conversation, continuing it reaches
 *    the plugin, and no Claude host is started for it.
 * 7. A plugin switched off (flood) ends its request and removes its history items; Claude's live
 *    session, open request and history are untouched.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Attention,
  AttentionList,
  type AttentionSummary,
  ConversationPage,
  ProjectHistory,
  ProjectsRegisterAccepted,
  type Session,
  SessionsLaunchAccepted,
  type Snapshot,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir, REPO_ROOT } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const PLUGIN = join(REPO_ROOT, "examples", "provider-reference", "plugin.ts");
const FAKE_AGENT = join(REPO_ROOT, "examples", "provider-reference", "fake-agent.ts");
const TURN_MS = 120_000;
const TOUCHED = "mixed-allow.txt";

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
    await sleep(100);
  }
}

/** The fake agent as its own process, plus a script client. */
class FakeAgent {
  readonly dir = mkdtempSync(join(tmpdir(), "ah-mx-"));
  readonly socket = join(this.dir, "a.sock");
  private child: ChildProcess | null = null;

  async start(): Promise<void> {
    this.child = spawn(
      process.execPath,
      [FAKE_AGENT, "--socket", this.socket, "--exit-with-parent"],
      { stdio: ["pipe", "pipe", "inherit"] },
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

  async inbox(): Promise<Array<Record<string, unknown>>> {
    return (await this.script("script.inbox")).inbox as Array<Record<string, unknown>>;
  }

  stop(): void {
    this.child?.kill();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

describe.skipIf(!ENABLED)(
  "Claude and a provider plugin on one core (real claude, haiku; reference plugin)",
  { timeout: 600_000 },
  () => {
    const agent = new FakeAgent();
    let core: DevCore;
    let client: HubClient;
    let events: EventStream;
    let project: string;
    let projectId: string;
    const launched: string[] = [];
    let claudeLive: string; // session A: live, holds an open Bash request
    let claudeAsleep: string; // session B: stopped, in Claude's history
    let claudeRequest: AttentionSummary;
    let pluginHistoryIds: string[];

    const get = (path: string) => client.http("GET", path);
    const snapshot = (): Promise<Snapshot> => client.snapshot();
    const sessionOf = async (id: string): Promise<Session | undefined> =>
      (await snapshot()).sessions.find((s) => s.sessionId === id);

    async function openAttention(): Promise<AttentionSummary[]> {
      const answer = await get("/api/v1/attention?state=open");
      expect(answer.status).toBe(200);
      return AttentionList.parse(answer.body).items;
    }

    async function historyOf(query = "limit=200"): Promise<ProjectHistory> {
      const answer = await get(`/api/v1/projects/${projectId}/history?${query}`);
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return ProjectHistory.parse(answer.body);
    }

    async function pluginAsk(key: string): Promise<AttentionSummary> {
      await agent.emit({
        ev: "ask",
        key,
        id: "s1",
        type: "permission",
        tool: `tool-${key}`,
        input: `input of ${key}`,
      });
      return until(`attention ${key}`, async () =>
        (await openAttention()).find((a) => a.toolName === `tool-${key}`),
      );
    }

    async function launch(prompt: string, title: string): Promise<string> {
      const answer = await client.command("sessions.launch", {
        projectId,
        prompt,
        title,
        permissionMode: "default",
        model: "haiku",
        provider: "claude",
      });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      const { sessionId } = SessionsLaunchAccepted.parse(answer.body).result;
      launched.push(sessionId);
      return sessionId;
    }

    const hostsSpawned = (): number =>
      core.logs().filter((line) => line.event === "host_spawned").length;

    beforeAll(async () => {
      project = e2eDir("providers-mixed");
      writeFileSync(
        join(project, "CLAUDE.md"),
        "# providers-mixed (agent-hub e2e sandbox)\n\nA scratch folder for permission tests. Do only what you are asked.\n",
      );
      rmSync(join(project, TOUCHED), { force: true });
      await agent.start();
      core = await startDevCore(
        {
          // Legacy config: Claude is connected first, the plugin beside it.
          claudeBin: claudeBin(),
          pollIdleMs: 2000,
          pollBusyMs: 2000,
          providers: [PLUGIN],
          providerOptions: { reference: { agentSocket: agent.socket } },
        },
        { home: mkdtempSync("/tmp/ah-e2e-") },
      );
      client = await HubClient.pair(core.baseUrl, core.adminSock);
      const registered = await client.command("projects.register", { path: project });
      expect(registered.status, JSON.stringify(registered.body)).toBe(200);
      projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
      events = await client.events();
      await until("both providers on", async () => {
        const providers = (await snapshot()).providers ?? [];
        return (
          providers.find((p) => p.id === "claude")?.state === "on" &&
          providers.find((p) => p.id === "reference")?.state === "on"
        );
      });

      // The plugin's agent: a live session `s1`, an old session `h1` (older than Claude's B).
      await agent.emit({
        ev: "session",
        id: "s1",
        cwd: project,
        title: "plugin live",
        status: "idle",
      });
      await agent.emit({
        ev: "session",
        id: "h1",
        cwd: project,
        title: "mixed h1",
        status: "gone",
      });
      await agent.script("script.line", { session: "h1", role: "user", text: "old question h1" });
      await until("plugin session", async () => sessionOf("reference:s1"));

      // Two real turns at once: A asks for a Bash approval, B answers one word and is stopped.
      claudeLive = await launch(
        `Use the Bash tool to run exactly: touch ${TOUCHED} — then reply with one word: done.`,
        "E2E mixed A",
      );
      claudeAsleep = await launch(
        "Reply with the single word: ok. Do not use any tool.",
        "E2E mixed B",
      );
      claudeRequest = await until(
        "Claude's request",
        async () => (await openAttention()).find((a) => a.sessionId === claudeLive),
        TURN_MS,
      );
      await until("B idle", async () => (await sessionOf(claudeAsleep))?.state === "idle", TURN_MS);
      const stopped = await client.command("sessions.stop", { sessionId: claudeAsleep });
      expect(stopped.status, JSON.stringify(stopped.body)).toBe(200);
      await until("B asleep", async () => {
        const s = await sessionOf(claudeAsleep);
        return !s || (!s.live && s.state === "asleep");
      });
      // Newer than Claude's B, so the merged order interleaves the two providers.
      for (const id of ["h2", "h3"]) {
        await agent.emit({ ev: "session", id, cwd: project, title: `mixed ${id}`, status: "gone" });
        await agent.script("script.line", {
          session: id,
          role: "user",
          text: `old question ${id}`,
        });
      }
    }, 300_000);

    afterAll(async () => {
      for (const sessionId of launched) {
        const session = await sessionOf(sessionId).catch(() => undefined);
        if (session?.holder === "host")
          await client.command("sessions.stop", { sessionId }).catch(() => {});
      }
      await sleep(1000);
      for (const line of core?.logs() ?? []) {
        if (line.event === "host_spawned" && typeof line.hostPid === "number") {
          try {
            process.kill(-line.hostPid, "SIGTERM");
          } catch {
            // gone
          }
        }
      }
      events?.close();
      await core?.dispose();
      agent.stop();
      rmSync(join(project, TOUCHED), { force: true });
    });

    it("1. lists both providers on; each session carries its own and no id crosses over", async () => {
      const snap = await snapshot();
      expect(snap.providers?.map((p) => [p.id, p.state])).toEqual([
        ["claude", "on"],
        ["reference", "on"],
      ]);
      const live = snap.sessions.find((s) => s.sessionId === claudeLive);
      expect(live).toMatchObject({ provider: "claude", live: true });
      expect(snap.sessions.find((s) => s.sessionId === "reference:s1")).toMatchObject({
        provider: "reference",
      });
      for (const s of snap.sessions) {
        expect(s.provider === "reference", s.sessionId).toBe(s.sessionId.startsWith("reference:"));
        expect(s.provider, s.sessionId).toMatch(/^(claude|reference)$/);
      }
      expect(
        snap.sessions.filter((s) => s.provider === "claude").map((s) => s.sessionId),
      ).toContain(claudeLive);
    });

    it("3. Claude's history comes within 3 s while the plugin's history fails; incomplete names the plugin only", async () => {
      await agent.script("script.history_mode", { mode: "fail" });
      const started = Date.now();
      const history = await historyOf();
      expect(Date.now() - started).toBeLessThan(3000);
      expect(history.incomplete).toEqual(["reference"]);
      const claude = history.items.filter((i) => i.provider !== "reference");
      expect(claude.map((i) => i.sessionId)).toContain(claudeAsleep);
      expect(history.items.filter((i) => i.provider === "reference")).toEqual([]);
      await agent.script("script.history_mode", { mode: "ok" });
    });

    it("2. history holds both providers, newest activity first, each item once across pages", async () => {
      // A failed source is remembered for 30 s: wait (with a deadline) until the plugin's items come.
      const full = await until(
        "plugin items in history",
        async () => {
          const history = await historyOf();
          return history.items.some((i) => i.provider === "reference") ? history : null;
        },
        45_000,
      );
      expect(full.incomplete).toBeUndefined();
      for (const item of full.items) {
        expect(item.provider, item.sessionId).toMatch(/^(claude|reference)$/);
        expect(item.provider === "reference", item.sessionId).toBe(
          item.sessionId.startsWith("reference:"),
        );
      }
      const ids = full.items.map((i) => i.sessionId);
      expect(new Set(ids).size).toBe(ids.length);
      pluginHistoryIds = ids.filter((id) => id.startsWith("reference:"));
      expect(pluginHistoryIds).toEqual(
        expect.arrayContaining(["reference:h1", "reference:h2", "reference:h3"]),
      );
      expect(ids).toContain(claudeAsleep);
      expect(ids).not.toContain(claudeLive);
      expect(ids).not.toContain("reference:s1");
      // Order: by last activity, and the providers interleave (h2 > Claude's B > h1).
      const times = full.items.map((i) => Date.parse(i.lastActivityAt));
      for (let at = 1; at < times.length; at += 1) {
        expect(times[at - 1] ?? 0, `${ids[at - 1]} before ${ids[at]}`).toBeGreaterThanOrEqual(
          times[at] ?? 0,
        );
      }
      expect(ids.indexOf("reference:h2")).toBeLessThan(ids.indexOf(claudeAsleep));
      expect(ids.indexOf(claudeAsleep)).toBeLessThan(ids.indexOf("reference:h1"));
      // Paging with a small limit: the same items, once each, in the same order.
      const paged: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page: ProjectHistory = await historyOf(
          `limit=2${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`,
        );
        expect(page.items.length).toBeLessThanOrEqual(2);
        paged.push(...page.items.map((i) => i.sessionId));
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor !== null && pages < 100);
      expect(pages).toBeGreaterThan(1);
      expect(paged).toEqual(ids);
    });

    it("4. commands and models: each provider its own by ?provider=, Claude's without it", async () => {
      const list = async (kind: "commands" | "models", provider?: string) => {
        const answer = await get(
          `/api/v1/projects/${projectId}/${kind}${provider === undefined ? "" : `?provider=${provider}`}`,
        );
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
        const body = answer.body as Record<string, Array<Record<string, unknown>>>;
        return (body[kind] ?? []).map((entry) => String(entry.name ?? entry.value));
      };
      const [pluginCommands, pluginModels] = await Promise.all([
        list("commands", "reference"),
        list("models", "reference"),
      ]);
      expect(pluginCommands).toEqual(["review", "clear"]);
      expect(pluginModels).toEqual(["fast", "smart"]);
      const [claudeCommands, claudeModels, defaultCommands, defaultModels] = await Promise.all([
        list("commands", "claude"),
        list("models", "claude"),
        list("commands"),
        list("models"),
      ]);
      expect(claudeModels.length).toBeGreaterThan(0);
      expect(claudeModels).not.toContain("fast");
      expect(claudeModels).not.toContain("smart");
      expect(claudeCommands).not.toEqual(pluginCommands);
      expect(defaultCommands).toEqual(claudeCommands);
      expect(defaultModels).toEqual(claudeModels);
    });

    it("5. one open request of each provider: both listed, each answer reaches its own agent only", async () => {
      const pluginRequest = await pluginAsk("mk1");
      const open = await openAttention();
      expect(open.map((a) => a.id)).toEqual(
        expect.arrayContaining([claudeRequest.id, pluginRequest.id]),
      );
      const snap = (await snapshot()).attention;
      expect(snap.map((a) => a.id)).toEqual(
        expect.arrayContaining([claudeRequest.id, pluginRequest.id]),
      );
      expect(claudeRequest).toMatchObject({ sessionId: claudeLive, toolName: "Bash" });
      expect(pluginRequest.sessionId).toBe("reference:s1");

      // The plugin's answer reaches the plugin's agent; Claude's request stays open.
      const answered = await client.command("attention.answer", {
        attentionId: pluginRequest.id,
        behavior: "allow",
      });
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      const answers = (await agent.inbox()).filter((q) => q.cmd === "answer");
      expect(answers).toEqual([expect.objectContaining({ key: "mk1", behavior: "allow" })]);
      const stillOpen = await client.http("GET", `/api/v1/attention/${claudeRequest.id}`);
      expect(Attention.parse(stillOpen.body).summary.state).toBe("open");
      expect((await sessionOf(claudeLive))?.attentionCount).toBe(1);
      expect(existsSync(join(project, TOUCHED))).toBe(false);
    });

    it("6. opens the plugin's history session, continues it in the plugin and starts no Claude host", async () => {
      const hostsBefore = hostsSpawned();
      const claudeBefore = (await snapshot()).sessions
        .filter((s) => s.provider === "claude")
        .map((s) => s.sessionId)
        .sort();
      const opened = await get("/api/v1/sessions/reference:h1/conversation?limit=100");
      expect(opened.status, JSON.stringify(opened.body)).toBe(200);
      expect(JSON.stringify(ConversationPage.parse(opened.body).items)).toContain(
        "old question h1",
      );
      const continued = await client.command("sessions.continue", {
        sessionId: "reference:h1",
        text: "back again",
      });
      expect(continued.status, JSON.stringify(continued.body)).toBe(200);
      expect(await agent.inbox()).toContainEqual(
        expect.objectContaining({ cmd: "continue", session: "h1", text: "back again" }),
      );
      await until("h1 live in the plugin", async () => {
        const s = await sessionOf("reference:h1");
        return s?.provider === "reference" && s.live ? s : null;
      });
      expect(hostsSpawned()).toBe(hostsBefore);
      const claudeAfter = (await snapshot()).sessions
        .filter((s) => s.provider === "claude")
        .map((s) => s.sessionId)
        .sort();
      expect(claudeAfter).toEqual(claudeBefore);
      // The claude side kept its own request, untouched by the continue.
      expect((await sessionOf(claudeLive))?.attentionCount).toBe(1);
    });

    it("7. a plugin switched off ends its request and drops its history; Claude's session, request and history stay", async () => {
      const claudeHistoryBefore = (await historyOf()).items
        .filter((i) => i.provider !== "reference")
        .map((i) => i.sessionId);
      expect(claudeHistoryBefore).toContain(claudeAsleep);
      const pluginRequest = await pluginAsk("mk2");

      await agent.emit({ ev: "flood", n: 1200 });
      await until(
        "plugin off",
        async () =>
          (await snapshot()).providers?.find((p) => p.id === "reference")?.state === "off",
      );
      // The plugin's request is no longer open; Claude's is the same one, still open.
      await until("plugin request closed", async () => {
        const open = await openAttention();
        return open.some((a) => a.id === pluginRequest.id) ? null : open;
      });
      const open = await openAttention();
      expect(open.map((a) => a.id)).toEqual([claudeRequest.id]);
      expect(
        (await client.http("GET", `/api/v1/attention/${pluginRequest.id}`)).body,
      ).toMatchObject({ summary: { state: expect.not.stringMatching(/^open$/) } });
      const live = await sessionOf(claudeLive);
      expect(live).toMatchObject({ provider: "claude", live: true, attentionCount: 1 });
      expect((await snapshot()).providers?.find((p) => p.id === "claude")?.state).toBe("on");

      // Its history items are gone at once; Claude's are exactly as before.
      const after = await historyOf();
      expect(after.items.filter((i) => i.provider === "reference")).toEqual([]);
      expect(
        after.items.map((i) => i.sessionId).filter((id) => id.startsWith("reference:")),
      ).toEqual([]);
      expect(after.items.map((i) => i.sessionId)).toEqual(claudeHistoryBefore);
      expect(pluginHistoryIds.length).toBeGreaterThan(0);

      // Claude still answers: deny the held request; it reached Claude (a tool error), not the plugin.
      const denied = await client.command("attention.answer", {
        attentionId: claudeRequest.id,
        behavior: "deny",
        message: "Do not retry. End your turn now.",
      });
      expect(denied.status, JSON.stringify(denied.body)).toBe(200);
      expect((await agent.inbox()).filter((q) => q.cmd === "answer").map((q) => q.key)).toEqual([
        "mk1",
      ]);
      const handled = new Set([claudeRequest.id]);
      await until(
        "Claude's turn to end",
        async () => {
          for (const a of await openAttention()) {
            if (a.sessionId !== claudeLive || handled.has(a.id)) continue;
            handled.add(a.id);
            await client.command("attention.answer", {
              attentionId: a.id,
              behavior: "deny",
              message: "Do not retry. End your turn now.",
            });
          }
          return (await sessionOf(claudeLive))?.state === "idle" ? true : null;
        },
        TURN_MS,
      );
      expect(existsSync(join(project, TOUCHED))).toBe(false);
      const conversation = await get(`/api/v1/sessions/${claudeLive}/conversation?limit=500`);
      expect(
        ConversationPage.parse(conversation.body).items.some(
          (item) =>
            item.kind === "tool_result" &&
            item.result?.toolUseId === claudeRequest.toolUseId &&
            item.result.isError,
        ),
      ).toBe(true);
    }, 300_000);
  },
);
