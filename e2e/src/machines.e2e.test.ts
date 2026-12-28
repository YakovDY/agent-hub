/**
 * FB-83 R3: the projects and sessions of another hub. Two real cores from source on loopback,
 * each with its own home; B has the reference plugin and its fake agent. NO real `claude` runs,
 * no tunnel, never the user's hub. Both cores are on this Mac, so "the same path on both
 * computers" is one real folder registered twice.
 */
import { type ChildProcess, spawn } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Attention,
  AttentionList,
  type AttentionSummary,
  ConversationPage,
  MachineList,
  MachinesPairAccepted,
  PairRequestList,
  type Project,
  ProjectHistory,
  type Session,
  type Snapshot,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { HubClient } from "./support/hub-client.ts";
import { e2eDir, REPO_ROOT } from "./support/paths.ts";

const PLUGIN = join(REPO_ROOT, "examples", "provider-reference", "plugin.ts");
const FAKE_AGENT = join(REPO_ROOT, "examples", "provider-reference", "fake-agent.ts");
const MANY = 500;

async function until<T>(
  what: string,
  probe: () => Promise<T>,
  ms = 30_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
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
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    await new Promise<void>((resolve) => this.child?.stdout?.once("data", () => resolve()));
  }

  async script(cmd: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const socket = createConnection(this.socket);
    await new Promise((resolve) => socket.once("connect", resolve));
    socket.setEncoding("utf8");
    const answer = new Promise<string>((resolve) => {
      let text = "";
      socket.on("data", (chunk: string) => {
        text += chunk;
        if (text.includes("\n")) resolve(text.slice(0, text.indexOf("\n")));
      });
    });
    socket.write(`${JSON.stringify({ rid: 1, cmd, ...body })}\n`);
    const reply = JSON.parse(await answer) as Record<string, unknown>;
    socket.destroy();
    return reply;
  }

  emit(event: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.script("script.emit", { event });
  }

  async session(id: string, body: Record<string, unknown> = {}): Promise<void> {
    await this.emit({ ev: "session", id, ...body });
  }

  /** What the plugin sent the agent for one of its commands. */
  async sent(cmd: string, key?: string): Promise<Array<Record<string, unknown>>> {
    const inbox = (await this.script("script.inbox")).inbox as Array<Record<string, unknown>>;
    return inbox.filter((one) => one.cmd === cmd && (key === undefined || one.key === key));
  }

  stop(): void {
    this.child?.kill();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** Every file under `dir` that holds `marker`, byte for byte; sockets are not files. */
function filesWith(dir: string, marker: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => {
    const path = join(dir, name);
    return statSync(path).isFile() && readFileSync(path).includes(marker);
  });
}

/** Content that may pass through this hub and must never be kept by it. */
const MARK = {
  prompt: "MARK-PROMPT-5b21",
  reply: "MARK-REPLY-8c04",
  toolInput: "MARK-TOOL-2e9a",
  request: "MARK-REQUEST-71fd",
  lazy: "MARK-ONDEMAND-44c8",
  question: "MARK-QUESTION-0a6e",
  answer: "MARK-ANSWER-d35b",
  denial: "MARK-DENIAL-9f12",
};

interface Hub {
  core: DevCore;
  client: HubClient;
}

describe.skipIf(process.platform === "win32")(
  "projects and sessions of another hub",
  { timeout: 150_000 },
  () => {
    const agent = new FakeAgent();
    let bin: string;
    let shared: string;
    let only: string;
    let a: Hub;
    let b: Hub;
    let pc: string;

    async function hub(config: Record<string, unknown>): Promise<Hub> {
      const core = await startDevCore(config);
      return { core, client: await HubClient.pair(core.baseUrl, core.adminSock) };
    }
    const register = async (at: Hub, path: string) => {
      const answer = await at.client.command("projects.register", { path });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    };
    const snap = (at: Hub): Promise<Snapshot> => at.client.snapshot();
    const machines = async () =>
      MachineList.parse((await a.client.http("GET", "/api/v1/machines")).body);
    const theirs = async (): Promise<Project[]> =>
      (await snap(a)).projects.filter((project) => project.provider === pc);
    const session = async (at: Hub, id: string): Promise<Session | undefined> =>
      (await snap(at)).sessions.find((one) => one.sessionId === id);
    const remote = () => `${pc}:p.reference.s1`;

    const openOn = async (at: Hub): Promise<AttentionSummary[]> =>
      AttentionList.parse((await at.client.http("GET", "/api/v1/attention?state=open")).body).items;
    const byId = async (at: Hub, id: string): Promise<Attention> => {
      const answer = await at.client.http("GET", `/api/v1/attention/${id}`);
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return Attention.parse(answer.body);
    };
    const answerOn = (
      at: Hub,
      id: string,
      body: Record<string, unknown> = {},
      client = at.client,
    ) => client.command("attention.answer", { attentionId: id, behavior: "allow", ...body });
    /** The agent on B asks; resolves with the card of it on A and on B. */
    async function ask(key: string, extra: Record<string, unknown> = {}) {
      await agent.emit({
        ev: "ask",
        key,
        id: "s1",
        type: "permission",
        tool: `tool-${key}`,
        input: `input of ${key}`,
        ...extra,
      });
      const find = async (at: Hub) =>
        (await openOn(at)).find((one) => one.toolName === `tool-${key}`);
      const onB = await until(`${key} on B`, () => find(b));
      const onA = await until(`${key} on A`, () => find(a));
      return { onA, onB };
    }
    const resolvedOn = (at: Hub, id: string, state: string) =>
      until(`${id} ${state}`, async () => (await byId(at, id)).summary.state === state);

    async function pair(from: Hub, to: Hub, label?: string): Promise<string> {
      const asked = await from.client.command("machines.pair", {
        origin: to.core.baseUrl,
        ...(label === undefined ? {} : { label }),
      });
      expect(asked.status, JSON.stringify(asked.body)).toBe(200);
      const { pairing } = MachinesPairAccepted.parse(asked.body).result;
      const waiting = PairRequestList.parse(
        (await to.client.http("GET", "/api/v1/pair/requests")).body,
      ).items;
      expect(waiting[0]?.code).toBe(pairing?.code);
      const answered = await to.client.command("devices.answerPairRequest", {
        requestId: waiting[0]?.requestId,
        accept: true,
      });
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      return until("online", async () => {
        const list = MachineList.parse((await from.client.http("GET", "/api/v1/machines")).body);
        return list.items[0]?.link === "online" ? list.items[0].id : null;
      });
    }

    beforeAll(async () => {
      shared = e2eDir("machines-shared");
      only = e2eDir("machines-b-only");
      bin = mkdtempSync(join(tmpdir(), "ah-bin-"));
      const claudeBin = join(bin, "claude");
      writeFileSync(claudeBin, "#!/bin/sh\necho '[]'\n");
      chmodSync(claudeBin, 0o755);
      await agent.start();
      [a, b] = await Promise.all([
        hub({ claudeBin }),
        hub({
          configVersion: 2,
          providers: [PLUGIN],
          providerOptions: {
            reference: { agentSocket: agent.socket },
            claude: { claudeBin },
          },
        }),
      ]);
      await register(a, shared);
      await register(b, shared);
      await register(b, only);
      await agent.session("s1", { cwd: shared, status: "busy", title: "over there" });
      await until("s1 on B", () => session(b, "reference:s1"));
    }, 90_000);

    afterAll(async () => {
      await Promise.all([a?.core.dispose(), b?.core.dispose()]);
      agent.stop();
      if (bin) rmSync(bin, { recursive: true, force: true });
    });

    it("shows the projects and sessions of the paired hub, the same path twice", async () => {
      const local = (await snap(a)).projects;
      expect(local).toHaveLength(1);
      pc = await pair(a, b, "PC");
      const foreign = await until("their projects", async () => {
        const list = await theirs();
        return list.length === 2 ? list : null;
      });
      expect(foreign.map((project) => project.rootPath).sort()).toEqual([only, shared].sort());
      const twin = foreign.find((project) => project.rootPath === shared);
      expect(twin?.projectId).not.toBe(local[0]?.projectId);
      const seen = await until("their session", () => session(a, remote()));
      expect(seen).toMatchObject({
        provider: pc,
        projectId: twin?.projectId,
        state: "working",
        title: "over there",
        live: true,
        // FB-83 R5: what that hub offers for it (machines-control.e2e covers the commands).
        steer: { message: true, stop: true, continue: false, reason: null },
      });
      // A's own project of the same folder holds nothing of B's.
      expect((await snap(a)).sessions.filter((s) => s.projectId === local[0]?.projectId)).toEqual(
        [],
      );
    });

    it("follows a change there", async () => {
      await agent.session("s1", { status: "blocked" });
      await until("waiting", async () => (await session(a, remote()))?.state === "waiting");
    });

    it("refuses what would act on the other computer's folder", async () => {
      const foreign = (await theirs()).find((project) => project.rootPath === shared);
      const refused = async (name: string, body: Record<string, unknown>) => {
        const answer = await a.client.command(name, body);
        expect(answer.status, `${name} ${JSON.stringify(answer.body)}`).toBeGreaterThanOrEqual(400);
      };
      await refused("projects.remove", { projectId: foreign?.projectId });
      await refused("projects.update", {
        projectId: foreign?.projectId,
        ignoredFolders: ["node_modules"],
      });
      const history = await a.client.http("GET", `/api/v1/projects/${foreign?.projectId}/history`);
      expect(history.body).toMatchObject({ items: [] });
      // Claude on this computer was never asked to run anything there.
      expect((await snap(a)).sessions.filter((s) => s.provider !== pc)).toEqual([]);
    });

    it("keeps a removed, running session of the other computer in the history (FB-123)", async () => {
      await agent.session("s1", { status: "idle" });
      await until("idle", async () => (await session(a, remote()))?.state === "idle");
      const projectId = (await session(a, remote()))?.projectId;
      const past = async () =>
        ProjectHistory.parse(
          (await a.client.http("GET", `/api/v1/projects/${projectId}/history`)).body,
        ).items;
      const removed = await a.client.command("sessions.remove", { sessionId: remote() });
      expect(removed.status, JSON.stringify(removed.body)).toBe(200);
      expect(await session(a, remote())).toBeUndefined();
      await until("in the history", async () =>
        (await past()).some((item) => item.sessionId === remote()),
      );
      expect(await past()).toMatchObject([
        { sessionId: remote(), removed: true, live: true, title: "over there", provider: pc },
      ]);
      // Its chat opens from there, and it comes back to the list.
      const chat = await a.client.http("GET", `/api/v1/sessions/${remote()}/conversation`);
      expect(chat.status, JSON.stringify(chat.body)).toBe(200);
      const restored = await a.client.command("sessions.restore", { sessionId: remote() });
      expect(restored.status, JSON.stringify(restored.body)).toBe(200);
      await until("back", () => session(a, remote()));
      expect(await past()).toEqual([]);
    });

    it("reads a conversation of the other computer, and follows it live", async () => {
      await agent.session("s1", { status: "idle" });
      const line = (role: string, text: string, extra: Record<string, unknown> = {}) =>
        agent.script("script.line", { session: "s1", role, text, ...extra });
      await line("user", `please ${MARK.prompt}`);
      await line("assistant", `sure ${MARK.reply}`);
      await line("tool", `cat ${MARK.toolInput}`, { tool: { name: "bash", failed: false } });
      const path = `/api/v1/sessions/${encodeURIComponent(remote())}/conversation`;
      const newest = await until("the page", async () => {
        const answer = await a.client.http("GET", path);
        return answer.status === 200 ? ConversationPage.parse(answer.body) : null;
      });
      expect(newest.items.map((item) => item.itemId)).toEqual(["1:0", "2:0", "3:0", "3:1"]);
      expect(newest.live).toBe(true);
      const text = JSON.stringify(newest.items);
      for (const marker of [MARK.prompt, MARK.reply, MARK.toolInput])
        expect(text).toContain(marker);
      const older = ConversationPage.parse((await a.client.http("GET", `${path}?limit=2`)).body);
      const before = ConversationPage.parse(
        (
          await a.client.http(
            "GET",
            `${path}?limit=2&before=${encodeURIComponent(older.olderCursor ?? "")}`,
          )
        ).body,
      );
      expect(before.items.map((item) => item.itemId)).toEqual(["1:0", "2:0"]);
      const outline = await a.client.http("GET", `${path}/outline`);
      expect(JSON.stringify(outline.body)).toContain(MARK.prompt);

      const stream = await a.client.frames();
      stream.send({ op: "subscribe", sessionId: remote(), after: newest.headItemId });
      await line("assistant", "a line that came later");
      await stream.waitFor(
        (frame) => JSON.stringify(frame).includes("a line that came later"),
        15_000,
      );
      await stream.close();
    });

    it("answers a permission and a question of the other computer", async () => {
      const permission = await ask("p1", { input: `rm ${MARK.request}` });
      expect(permission.onA).toMatchObject({
        sessionId: remote(),
        kind: "permission",
        answerable: true,
      });
      expect((await byId(a, permission.onA.id)).detail?.inputText).toContain(MARK.request);
      const denied = await answerOn(a, permission.onA.id, {
        behavior: "deny",
        message: MARK.denial,
      });
      expect(denied.status, JSON.stringify(denied.body)).toBe(200);
      expect(await agent.sent("answer", "p1")).toEqual([
        expect.objectContaining({ behavior: "deny", message: MARK.denial }),
      ]);
      await resolvedOn(b, permission.onB.id, "answered_in_hub");
      expect((await byId(a, permission.onA.id)).summary.state).toBe("answered_in_hub");

      const question = await ask("q1", {
        type: "question",
        onDemand: true,
        rev: "r1",
        questions: [
          { text: `Which? ${MARK.question}`, header: "Pick", options: ["no", MARK.answer] },
        ],
      });
      expect((await byId(a, question.onA.id)).detail?.questions[0]?.question).toContain(
        MARK.question,
      );
      const answers = { [`Which? ${MARK.question}`]: MARK.answer };
      const answered = await answerOn(a, question.onA.id, { answers });
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      expect(await agent.sent("answer", "q1")).toEqual([expect.objectContaining({ answers })]);
      await resolvedOn(b, question.onB.id, "answered_in_hub");

      const lazy = await ask("p2", { input: MARK.lazy, onDemand: true, rev: "r1" });
      expect((await byId(a, lazy.onA.id)).detail?.inputText).toBe(MARK.lazy);
      expect((await answerOn(a, lazy.onA.id)).status).toBe(200);
    });

    it("closes the card here when the request is answered there", async () => {
      const { onA, onB } = await ask("p3");
      await byId(a, onA.id);
      expect((await answerOn(b, onB.id)).status).toBe(200);
      await resolvedOn(a, onA.id, "answered_elsewhere");
      const late = await answerOn(a, onA.id, { behavior: "deny" });
      expect(late.status, JSON.stringify(late.body)).toBe(409);
      expect(await agent.sent("answer", "p3")).toHaveLength(1);
    });

    it("lets one of two devices answer", async () => {
      const second = await HubClient.pair(a.core.baseUrl, a.core.adminSock, "e2e-2");
      const { onA } = await ask("p4");
      const results = await Promise.all([
        answerOn(a, onA.id),
        answerOn(a, onA.id, { behavior: "deny" }, second),
      ]);
      expect(results.map((one) => one.status).sort(), JSON.stringify(results)).toEqual([200, 409]);
      expect(await agent.sent("answer", "p4")).toHaveLength(1);
    });

    it("shows the other computer's subagent verdicts, and asks and marks through it", async () => {
      const episodeId = "epi_01J00000000000000000000001";
      await agent.emit({ ev: "caps", patch: { subagents: { reported: true } } });
      await until("reported", async () =>
        (await snap(b)).providers?.some(
          (one) => one.id === "reference" && one.capabilities.subagents?.reported,
        ),
      );
      await agent.emit({
        ev: "report",
        id: "s1",
        complete: true,
        workers: [{ workerId: "w1", kind: "researcher", phase: "stuck", episodeId }],
      });
      const worker = async (at: Hub, sessionId: string) =>
        (await snap(at)).subagents.find((one) => one.sessionId === sessionId);
      const seen = await until("their subagent", () => worker(a, remote()));
      expect(seen).toMatchObject({
        agentId: "w1",
        state: "flagged_stuck",
        ask: { possible: true },
      });
      const body = { sessionId: remote(), agentId: "w1" };
      const asked = await a.client.command("subagents.askStatus", body);
      expect(asked.status, JSON.stringify(asked.body)).toBe(200);
      expect(await agent.sent("worker_ask")).toHaveLength(1);
      const marked = await a.client.command("subagents.markFalseAlarm", {
        ...body,
        episodeId,
        falseAlarm: true,
      });
      expect(marked.status, JSON.stringify(marked.body)).toBe(200);
      expect(await agent.sent("worker_false_alarm")).toHaveLength(1);
      await until("marked", async () => (await worker(a, remote()))?.episode?.falseAlarm === true);
    });

    it("keeps a request while the other hub is down, and answers it or ends it on return", async () => {
      const kept = await ask("k1", { input: "stays", onDemand: true, rev: "r1" });
      const dropped = await ask("k2", { onDemand: true, rev: "r1" });
      await b.core.kill();
      const card = async (id: string) => (await openOn(a)).find((one) => one.id === id);
      await until(
        "not answerable",
        async () => {
          const one = await card(kept.onA.id);
          return one?.answerable === false && one.answerAtCode === "machine_offline";
        },
        60_000,
      );
      await until("asleep", async () => (await session(a, remote()))?.live === false, 60_000);
      // Still there once its session sleeps.
      expect((await card(kept.onA.id))?.state).toBe("open");
      // The refusal is kept for a repeat of the command: the last test looks for its text.
      const refused = await answerOn(a, kept.onA.id, { behavior: "deny", message: MARK.denial });
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect((await card(kept.onA.id))?.state).toBe("open");

      // Meanwhile the agent ends one without a word to anybody.
      await agent.script("script.drop_ask", { key: "k2" });
      const { home, offset } = b.core;
      b.core = await startDevCore({}, { reuse: { home, offset } });
      await b.client.signIn();
      await until(
        "answerable again",
        async () => (await card(kept.onA.id))?.answerable === true,
        90_000,
      );
      await until("the other ended", async () => (await card(dropped.onA.id)) === undefined);
      expect((await byId(a, dropped.onA.id)).summary.state).toBe("gone");
      const answered = await answerOn(a, kept.onA.id);
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      expect(await agent.sent("answer", "k1")).toEqual([
        expect.objectContaining({ behavior: "allow", rev: "r1" }),
      ]);
    });

    it("keeps none of that content on this computer", async () => {
      // One request stays open: its content is in B's store while it is.
      const open = await ask("c1", { input: `deploy ${MARK.request}` });
      expect((await byId(a, open.onA.id)).detail?.inputText).toContain(MARK.request);
      // The search finds what a hub does keep, database and WAL included.
      expect(filesWith(b.core.home, MARK.request).join()).toMatch(/hub\.db/);
      // Also in A's own: a tool's name is kept there.
      expect(filesWith(a.core.home, "tool-c1").join()).toMatch(/hub\.db/);
      expect(filesWith(a.core.home, "attention_opened").join()).toMatch(/\.jsonl/);
      for (const marker of Object.values(MARK)) {
        expect(filesWith(a.core.home, marker), marker).toEqual([]);
        expect(a.core.stderr().includes(marker), `log ${marker}`).toBe(false);
      }
      expect((await answerOn(a, open.onA.id)).status).toBe(200);
      // As the next test expects the session.
      await agent.session("s1", { status: "blocked" });
    });

    it("takes 500 sessions", async () => {
      for (let i = 0; i < MANY; i += 1) {
        await agent.session(`m${i}`, { cwd: only, status: "idle" });
        // B's own runtime switches a plugin off over 1000 events in 10 s.
        if (i % 50 === 49) await new Promise((resolve) => setTimeout(resolve, 1_500));
      }
      await until("all of them", async () => (await snap(a)).sessions.length === MANY + 1, 90_000);
      expect((await machines()).items[0]?.link).toBe("online");
    });

    it("puts them asleep while the other hub is down and restores them", async () => {
      await b.core.kill();
      await until(
        "asleep",
        async () => {
          const one = await session(a, remote());
          return one?.state === "asleep" && !one.live;
        },
        60_000,
      );
      expect(await theirs()).toHaveLength(2);
      const { home, offset } = b.core;
      b.core = await startDevCore({}, { reuse: { home, offset } });
      await b.client.signIn();
      await until(
        "back",
        async () => {
          const one = await session(a, remote());
          return one?.live === true && one.state === "waiting";
        },
        90_000,
      );
    });

    it("pairs the other way round without an echo", async () => {
      await pair(b, a, "Mac");
      const onB = await until("A's project on B", async () => {
        const list = (await snap(b)).projects;
        return list.some((project) => project.provider !== undefined) ? list : null;
      });
      // A's one own project, and nothing of B's that came back.
      expect(onB.filter((project) => project.provider !== undefined)).toHaveLength(1);
      expect(onB.filter((project) => project.provider === undefined)).toHaveLength(2);
      expect(await theirs()).toHaveLength(2);
      expect((await snap(a)).projects).toHaveLength(3);
    });

    it("adds a project on the other computer, once its user allows it", async () => {
      const added = e2eDir("machines-added");
      const parent = join(added, "..");
      const folders = () =>
        a.client.http("GET", `/api/v1/machines/${pc}/folders?path=${encodeURIComponent(parent)}`);
      const commandId = "cmd_01ARZ3NDEKTSV4RRFFQ69G5FAV";
      const registerThere = () =>
        a.client.command("machines.registerProject", {
          commandId,
          id: pc,
          path: added,
          name: "added from here",
        });
      // Paired before the right existed: nothing opened by itself.
      expect(await folders()).toMatchObject({
        status: 403,
        body: { error: { code: "right_missing" } },
      });

      const asked = await a.client.command("machines.requestRights", {
        id: pc,
        rights: ["projects"],
      });
      expect(asked.status, JSON.stringify(asked.body)).toBe(200);
      const request = PairRequestList.parse(
        (await b.client.http("GET", "/api/v1/pair/requests")).body,
      ).rightsRequests?.[0];
      expect(request?.rights).toEqual(["projects"]);
      expect((await folders()).status).toBe(403);
      const granted = await b.client.command("devices.setRights", {
        deviceId: request?.deviceId,
        rights: ["projects"],
      });
      expect(granted.status, JSON.stringify(granted.body)).toBe(200);

      const listed = await folders();
      expect(listed.status, JSON.stringify(listed.body)).toBe(200);
      expect(JSON.stringify(listed.body)).toContain("machines-added");

      const first = await registerThere();
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      // There before the command answered.
      const here = (await theirs()).find((project) => project.name === "added from here");
      expect(first.body).toMatchObject({ result: { project: { projectId: here?.projectId } } });
      expect((await registerThere()).body).toEqual(first.body);
      const onB = (await snap(b)).projects.filter((project) => project.rootPath === here?.rootPath);
      expect(onB).toHaveLength(1);
      // B's own project, not one that came back from A (depth one).
      expect(onB[0]?.provider).toBeUndefined();
      expect(await theirs()).toHaveLength(3);

      const removed = await b.client.command("projects.remove", { projectId: onB[0]?.projectId });
      expect(removed.status, JSON.stringify(removed.body)).toBe(200);
      await until("gone here too", async () => (await theirs()).length === 2);
    });

    it("goes unpaired on a revocation there, and a removal here takes everything", async () => {
      const devices = (await b.client.http("GET", "/api/v1/devices")).body as {
        items: Array<{ deviceId: string; role?: string }>;
      };
      const core = devices.items.find((device) => device.role === "core");
      await b.client.command("devices.revoke", { deviceId: core?.deviceId });
      await until("unpaired", async () => (await machines()).items[0]?.link === "unpaired");
      await until("asleep", async () => (await session(a, remote()))?.live !== true);
      const theirSessions = (await snap(a)).sessions.map((one) => one.sessionId).sort();
      expect(theirSessions).toHaveLength(MANY + 1);
      const stream = await a.client.events();
      const removed = await a.client.command("machines.remove", { id: pc });
      expect(removed.status, JSON.stringify(removed.body)).toBe(200);
      const gone = (event: { type: string; data: unknown }) =>
        event.type === "machines.changed" && (event.data as MachineList).items.length === 0;
      await stream.waitFor(gone, 15_000);
      // Every session and project leaves before the machine does (the web forgets it then).
      const before = stream.events.slice(0, stream.events.findIndex(gone));
      expect(
        before
          .filter((event) => event.type === "session.removed")
          .map((event) => event.data as { sessionId: string; reason: string })
          .filter((data) => data.reason === "project_removed")
          .map((data) => data.sessionId)
          .sort(),
      ).toEqual(theirSessions);
      expect(before.filter((event) => event.type === "project.removed")).toHaveLength(2);
      stream.close();
      const after = await snap(a);
      expect(after.projects.map((project) => project.rootPath)).toEqual([shared]);
      expect(after.projects[0]?.provider).toBeUndefined();
      expect(after.sessions).toEqual([]);
    });

    it("bears the name its user set there and follows it, until it is renamed here (FB-126)", async () => {
      const label = async () => (await machines()).items[0]?.label;
      const nameB = async (deviceName: string) => {
        const answer = await b.client.command("hub.configure", { deviceName });
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      };
      await nameB("Study");
      const id = await pair(a, b);
      expect(await label()).toBe("Study");
      await nameB("Attic");
      await until("the new name", async () => (await label()) === "Attic");
      const renamed = await a.client.command("machines.rename", { id, label: "Mine" });
      expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
      await nameB("Cellar");
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(await label()).toBe("Mine");
      const meta = await (await fetch(`${b.core.baseUrl}/api/meta`)).text();
      expect(meta).not.toContain("Cellar");
      expect(JSON.stringify(b.core.logs())).not.toContain("Cellar");
    });
  },
);
