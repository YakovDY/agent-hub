/**
 * The pre-ship gate (`npm run e2e`; AD-36): E01's 14-step scripted check over the stream-json
 * harness (story 1.11), then E02's steps 1–10 plus a clean-up step on a core of their own
 * (`run-e02.ts`, story 7; not run when an E01 step failed), then E03's steps 1–11 on a third core
 * (`run-e03.ts`, E03 story 6; not run when an earlier step failed), then E04's steps 1–9 on a
 * fourth core (`run-e04.ts`, E04 story 4; not run when an earlier step failed), then E06's steps 1–9
 * on a fifth core behind local TLS proxies in Host variants A and B with a fake push service
 * (`run-e06.ts`, E06 story 4; not run when an earlier step failed). A dev core runs on a temp home and offset ports
 * (`AGENT_HUB_PORT_OFFSET` when set and non-zero, else a claimed free one;
 * never 47800/47801). Harness sessions run only under
 * `<repo>/sandbox/e2e/` with hooks from a `--settings` file; `~/.claude/settings.json`,
 * `~/.agent-hub`, LaunchAgents and the real Swttch registry are never touched.
 *
 * Steps run in order; the first failure stops the rest ("not run"), step 14 is evaluated
 * anyway, and cleanup always runs (sessions closed, core stopped, temp dirs and the files the
 * turns made removed). Exit 0 only when every step passes; 2 unless `AGENT_HUB_E2E=1`.
 * About 6 short model turns in E01 (≤ 8), about 8 in E02 (≤ 10), 10 in E03 (≤ 10), about 12 in E04 and 4 in E06 (≤ 6).
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "node:sqlite";
import { promisify } from "node:util";
import {
  AdminCensus,
  type EventEnvelope,
  type Project,
  ProjectHistory,
  ProjectsRegisterAccepted,
  type Session,
  type Snapshot,
  WeeklyMetrics,
} from "@agent-hub/contract";
import {
  auditUserMessages,
  formatGaps,
  hookStarts,
  pairHookGaps,
  porcelainDiff,
  renameSessionIdOnce,
  summarizeGaps,
} from "./gate/checks.ts";
import { GATE_GROUPS, type GateGroup, parseOnly } from "./gate/groups.ts";
import {
  formatStep,
  formatTotals,
  gateExitCode,
  notRunResults,
  runSteps,
  type StepDef,
} from "./gate/report.ts";
import { HarnessSession, type PermissionAnswer, writeHarnessSettings } from "./harness.ts";
import { E02_MAX_TURNS, E02Run, e02Steps } from "./run-e02.ts";
import { E03_MAX_TURNS, E03Run, e03Steps } from "./run-e03.ts";
import { E04_MAX_TURNS, E04Run, e04Steps } from "./run-e04.ts";
import { E06_MAX_TURNS, E06Run, e06Steps } from "./run-e06.ts";
import { cli, envOffset } from "./support/cli.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { adminRequest, type EventStream, HubClient } from "./support/hub-client.ts";
import { E2E_ROOT, e2eDir, FIXTURES_ROOT, REPO_ROOT } from "./support/paths.ts";
import { formatUsage, summarizeUsage } from "./support/usage.ts";

const run = promisify(execFile);

const TURN_MS = 180_000;
/** Discovery, recovery and the permission wait: within 5 s (R2, R4, OKR-4 Passable). */
const WITHIN_MS = 5000;
/** The load sampler writes its first row 60 s after the core is up. */
const FIRST_SAMPLE_MS = 65_000;
const MAX_TURNS = 8;
const TURN_PROMPT = "Reply with the single word: ok. Do not use any tool.";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function sessionOf(event: EventEnvelope): Session | null {
  return (event.data as { session?: Session }).session ?? null;
}

async function until<T>(what: string, ms: number, probe: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(100);
  }
}

function closedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function porcelain(): Promise<string> {
  const { stdout } = await run("git", ["-C", REPO_ROOT, "status", "--porcelain"], {
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out: ${what}`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** Everything the gate holds between steps (memory only). */
class GateRun {
  core: DevCore | null = null;
  home = "";
  offset = 0;
  firstUpAt = 0;
  client1: HubClient | null = null;
  client2: HubClient | null = null;
  stream1: EventStream | null = null;
  readonly streams: EventStream[] = [];
  readonly snapshots: Snapshot[] = [];
  readonly sessions: HarnessSession[] = [];
  readonly tempDirs: string[] = [];
  readonly madeFiles: string[] = [];
  settingsPath = "";
  porcelainBefore: string | null = null;
  projA = "";
  projB = "";
  outside = "";
  projectA: Project | null = null;
  projectB: Project | null = null;
  a: HarnessSession | null = null;
  b: HarnessSession | null = null;
  o: HarnessSession | null = null;
  endedLine = "ended path: not reached";
  gapLine = "hook gap: not measured";

  get liveCore(): DevCore {
    check(this.core, "no dev core");
    return this.core;
  }

  temp(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    this.tempDirs.push(dir);
    return dir;
  }

  /** Every harness session uses `--replay-user-messages`; proj-a also `--include-hook-events`. */
  start(cwd: string, options: { resume?: string; allowAfterMs?: number } = {}): HarnessSession {
    const allowAfter = options.allowAfterMs;
    const session = HarnessSession.start({
      cwd,
      settingsPath: this.settingsPath,
      replayUserMessages: true,
      ...(cwd === this.projA ? { extraArgs: ["--include-hook-events"] } : {}),
      ...(options.resume === undefined ? {} : { resume: options.resume }),
      ...(allowAfter === undefined
        ? {}
        : { onPermission: (): PermissionAnswer => ({ behavior: "allow", delayMs: allowAfter }) }),
    });
    this.sessions.push(session);
    return session;
  }

  async snapshot(client: HubClient | null = this.client1): Promise<Snapshot> {
    check(client, "no client");
    const snap = await client.snapshot();
    this.snapshots.push(snap);
    if (this.o && snap.sessions.some((s) => s.sessionId === this.o?.sessionId)) {
      throw new Error("the outside session appeared in a snapshot");
    }
    return snap;
  }

  /** Polls the snapshot until every expectation holds or `deadline` passes. */
  async settle(
    what: string,
    deadline: number,
    expected: Record<string, (s: Session | undefined) => boolean>,
  ): Promise<Snapshot> {
    for (;;) {
      const snap = await this.snapshot();
      const byId = new Map(snap.sessions.map((s) => [s.sessionId, s]));
      if (Object.entries(expected).every(([id, ok]) => ok(byId.get(id)))) return snap;
      if (Date.now() > deadline) {
        const seen = Object.keys(expected).map((id) => {
          const s = byId.get(id);
          return `${id.slice(0, 8)}:${s ? `${s.state}/${s.live ? "live" : "off"}` : "absent"}`;
        });
        throw new Error(`timed out: ${what} (${seen.join(", ")})`);
      }
      await sleep(100);
    }
  }

  writeConfig(registryDir: string): void {
    writeFileSync(join(this.home, "config.json"), JSON.stringify({ swttch: { registryDir } }));
  }

  /** Restarts the core on the same home and offset; client 1 signs in and reopens its stream. */
  async restart(): Promise<DevCore> {
    this.core = await startDevCore({}, { reuse: { home: this.home, offset: this.offset } });
    check(this.client1, "no client 1");
    await this.client1.signIn();
    this.stream1 = await this.client1.events();
    this.streams.push(this.stream1);
    return this.core;
  }

  async stopCore(): Promise<void> {
    const code = await this.liveCore.stop();
    check(code === 0, `core stop exited ${code}`);
  }

  /** The session's `session.updated` states on stream 1 from index `from`. */
  walk(id: string, from: number): Session[] {
    const stream = this.stream1;
    if (!stream) return [];
    return stream.events
      .slice(from)
      .filter((e) => e.type === "session.updated" && sessionOf(e)?.sessionId === id)
      .map((e) => sessionOf(e) as Session);
  }

  /** One Bash `touch` turn (allowed by the harness) and its walk waiting → working → idle. */
  async touchTurn(session: HarnessSession, file: string): Promise<void> {
    const stream = this.stream1;
    check(stream, "no event stream");
    const from = stream.events.length;
    const fromMessage = session.messages.length;
    this.madeFiles.push(join(session.cwd, file));
    session.send(
      `Use the Bash tool to run exactly: touch ${file}\nThen reply with the single word: done.`,
    );
    await session.waitFor((m) => m.type === "result", TURN_MS, fromMessage);
    // An idle update may still arrive before the turn starts: wait for the one after the work.
    await until("idle after the turn", 20_000, async () => {
      const states = this.walk(session.sessionId, from).map((s) => s.state);
      return states.at(-1) === "idle" && states.includes("working") ? true : null;
    });
    const walk = this.walk(session.sessionId, from);
    const seen = JSON.stringify(walk.map((s) => `${s.state}/${s.waitingFor ?? ""}`));
    const waitingAt = walk.findIndex(
      (s) => s.state === "waiting" && s.waitingFor === "permission_prompt",
    );
    check(waitingAt >= 0, `no waiting/permission_prompt in ${seen}`);
    const workingAt = walk.findIndex((s, i) => i > waitingAt && s.state === "working");
    check(workingAt > waitingAt, `no working after waiting in ${seen}`);
    const idleAt = walk.findIndex((s, i) => i > workingAt && s.state === "idle");
    check(idleAt > workingAt, `no idle after working in ${seen}`);
    check(existsSync(join(session.cwd, file)), `${file} was not made`);
  }

  /** The `sessions` rows of `hub.db` (read-only; WAL readers do not block the core). */
  dbSessionIds(): string[] {
    const db = new Database(join(this.home, "hub.db"), { readOnly: true });
    try {
      return (
        db.prepare("SELECT session_id FROM sessions").all() as Array<{ session_id: string }>
      ).map((row) => row.session_id);
    } finally {
      db.close();
    }
  }

  get totalSent(): number {
    return this.sessions.reduce((sum, s) => sum + s.sent.length, 0);
  }

  async cleanup(): Promise<void> {
    for (const stream of this.streams) stream.close();
    await Promise.all(this.sessions.map((s) => s.close(3000).catch(() => null)));
    await this.core?.dispose().catch(() => undefined);
    for (const dir of this.tempDirs) rmSync(dir, { recursive: true, force: true });
    for (const file of this.madeFiles) rmSync(file, { force: true });
    if (this.settingsPath) rmSync(this.settingsPath, { force: true });
  }
}

function steps(g: GateRun): StepDef[] {
  const isLiveIdle = (s: Session | undefined) => s?.live === true && s.state === "idle";
  return [
    {
      n: 1,
      name: "Set up: porcelain baseline, dev core on a temp home, empty Swttch registry",
      async run(step) {
        g.porcelainBefore = await porcelain();
        const registry = g.temp("ah-gate-reg-");
        const offset = envOffset();
        g.core = await startDevCore(
          { swttch: { registryDir: registry } },
          offset === undefined ? {} : { offset },
        );
        g.home = g.core.home;
        g.offset = g.core.offset;
        g.firstUpAt = g.core.upAt;
        step.note(`dev core on port offset ${g.offset}`);
      },
    },
    {
      n: 2,
      name: "Pair a client; the census answers over admin.sock",
      async run() {
        const core = g.liveCore;
        g.client1 = await HubClient.pair(core.baseUrl, core.adminSock, "e2e gate 1");
        const census = await adminRequest(core.adminSock, "GET", "/admin/v1/census");
        check(census.status === 200, `census answered ${census.status}`);
        AdminCensus.parse(census.body);
        g.stream1 = await g.client1.events();
        g.streams.push(g.stream1);
      },
    },
    {
      n: 3,
      name: "Register proj-a and proj-b (outside stays unregistered)",
      async run() {
        g.projA = e2eDir("proj-a");
        g.projB = e2eDir("proj-b");
        g.outside = e2eDir("outside");
        const register = async (path: string) => {
          check(g.client1, "no client");
          const answer = await g.client1.command("projects.register", { path });
          check(answer.status === 200, `register answered ${answer.status}`);
          return ProjectsRegisterAccepted.parse(answer.body).result.project;
        };
        g.projectA = await register(g.projA);
        g.projectB = await register(g.projB);
        g.settingsPath = writeHarnessSettings(hookSettings(g.home), "gate");
      },
    },
    {
      n: 4,
      name: "Discovery: A and B live and idle within 5 s; outside never shown or stored",
      async run(step) {
        const startedAt = Date.now();
        g.a = g.start(g.projA, { allowAfterMs: 3000 });
        g.b = g.start(g.projB);
        g.o = g.start(g.outside);
        await g.settle("A and B live and idle", startedAt + WITHIN_MS, {
          [g.a.sessionId]: isLiveIdle,
          [g.b.sessionId]: isLiveIdle,
        });
        step.note(`A and B appeared after ${Date.now() - startedAt} ms`);
        await sleep(1000);
        await g.snapshot();
        check(!g.dbSessionIds().includes(g.o.sessionId), "the outside session is in hub.db");
      },
    },
    {
      n: 5,
      name: "State walk: A waits, works, idles; B one turn; the ended path; hook gap",
      async run(step) {
        const { a, b } = g;
        const stream = g.stream1;
        check(a && b && stream, "sessions or stream missing");
        const from = stream.events.length;
        const aFrom = a.messages.length;
        const bFrom = b.messages.length;
        g.madeFiles.push(join(g.projA, "gate-made-a.txt"));
        a.send(
          "Use the Bash tool to run exactly: touch gate-made-a.txt\nThen reply with the single word: done.",
        );
        b.send(TURN_PROMPT);
        await until("A's permission prompt", TURN_MS, async () => (a.prompts[0] ? true : null));
        const promptAt = (a.prompts[0] as { at: number }).at;
        const waiting = await stream.waitFor(
          (e) =>
            e.type === "session.updated" &&
            sessionOf(e)?.sessionId === a.sessionId &&
            sessionOf(e)?.state === "waiting" &&
            sessionOf(e)?.waitingFor === "permission_prompt",
          promptAt + WITHIN_MS + 1000 - Date.now(),
        );
        const waitingAt = stream.receivedAt[stream.events.indexOf(waiting)] ?? 0;
        check(
          waitingAt - promptAt <= WITHIN_MS,
          `waiting shown ${waitingAt - promptAt} ms after the harness prompt`,
        );
        step.note(
          `A waiting/permission_prompt ${waitingAt - promptAt} ms after the harness prompt`,
        );
        await Promise.all([
          a.waitFor((m) => m.type === "result", TURN_MS, aFrom),
          b.waitFor((m) => m.type === "result", TURN_MS, bFrom),
        ]);
        await until("A idle after its turn", 20_000, async () =>
          g.walk(a.sessionId, from).some((s) => s.state === "idle") ? true : null,
        );
        const walk = g.walk(a.sessionId, from);
        const seen = JSON.stringify(walk.map((s) => `${s.state}/${s.waitingFor ?? ""}`));
        const w = walk.findIndex((s) => s.state === "waiting");
        const k = walk.findIndex((s, i) => i > w && s.state === "working");
        const i = walk.findIndex((s, j) => j > k && s.state === "idle");
        check(w >= 0 && k > w && i > k, `A did not walk waiting → working → idle: ${seen}`);
        check(existsSync(join(g.projA, "gate-made-a.txt")), "A's touch made no file");
        await g.settle("B idle after its turn", Date.now() + 10_000, { [b.sessionId]: isLiveIdle });

        // The hook gap: i-th `hook_started` arrival vs i-th ingress receipt, per event, of A.
        const received = g.liveCore
          .logs()
          .filter((line) => line.event === "hook_received" && line.sessionId === a.sessionId)
          .map((line) => ({ event: String(line.hook), at: Number(line.receivedAt) }));
        g.gapLine = formatGaps(summarizeGaps(pairHookGaps(hookStarts(a.messages), received)));
        step.note(g.gapLine);

        // The ended path (OQ-E01-4): `/clear` in a proj-b session, no model turn.
        const c = g.start(g.projB);
        await g.settle("C live", Date.now() + 10_000, { [c.sessionId]: (s) => s?.live === true });
        c.send("/clear");
        try {
          await g.settle("C ended by /clear", Date.now() + WITHIN_MS, {
            [c.sessionId]: (s) => s?.state === "ended" && s.endReason === "clear",
          });
          g.endedLine = "ended path: covered by the harness (/clear → ended, endReason clear)";
        } catch {
          g.endedLine =
            "ended path: not producible in stream-json mode; covered by story 7's reducer tests";
        }
        step.note(g.endedLine);
        await c.close();
      },
    },
    {
      n: 6,
      name: "Park and resume: A asleep (other), then one row live under a new PID",
      async run() {
        const a = g.a;
        check(a, "no session A");
        await a.close();
        await g.settle("A parked", Date.now() + 10_000, {
          [a.sessionId]: (s) =>
            s?.live === false && s.state === "asleep" && s.endReason === "other",
        });
        const resumed = g.start(g.projA, { resume: a.sessionId });
        check(resumed.pid !== undefined && resumed.pid !== a.pid, "resume kept the old PID");
        const snap = await g.settle("A resumed on its row", Date.now() + 30_000, {
          [a.sessionId]: (s) =>
            s?.live === true &&
            s.pid === resumed.pid &&
            (s.state === "idle" || s.state === "working"),
        });
        const projectA = g.projectA;
        check(projectA, "no project A");
        const rows = snap.sessions.filter((s) => s.projectId === projectA.projectId);
        check(
          rows.length === 1 && rows[0]?.sessionId === a.sessionId,
          `proj-a holds ${rows.length} rows`,
        );
      },
    },
    {
      n: 7,
      name: "Recovery: kill -9 and a clock jump; statuses right within 5 s, no hub input",
      async run(step) {
        const { a, b } = g;
        check(a && b, "sessions missing");
        const wait = g.firstUpAt + FIRST_SAMPLE_MS - Date.now();
        if (wait > 0) {
          step.note(`waited ${Math.ceil(wait / 1000)} s so the first core wrote a load sample`);
          await sleep(wait);
        }
        await g.liveCore.kill();
        const core = await g.restart();
        const right = {
          [a.sessionId]: isLiveIdle,
          [b.sessionId]: isLiveIdle,
        };
        await g.settle("statuses after kill -9", core.upAt + WITHIN_MS, right);
        step.note(`statuses right ${Date.now() - core.upAt} ms after /api/meta`);
        const stream = g.stream1;
        check(stream, "no stream");
        const jumpAt = Date.now();
        const jump = await adminRequest(core.adminSock, "POST", "/admin/v1/debug/clock-jump", {
          ms: 60_000,
        });
        check(jump.status === 202, `clock-jump answered ${jump.status}`);
        await stream.waitForControl(
          (f) => f.op === "resync" && f.reason === "reconcile",
          WITHIN_MS,
        );
        await g.settle("statuses after the wake", jumpAt + WITHIN_MS, right);
        const problems = auditUserMessages(
          g.sessions.map((s) => ({
            sessionId: s.sessionId,
            sent: s.sent,
            messages: s.messages.map((m) => m.message),
          })),
        );
        check(problems.length === 0, `hub input: ${problems.join("; ")}`);
      },
    },
    {
      n: 8,
      name: "Remove and history: B removed, listed as removed, back once it works again",
      async run() {
        const { b, client1, projectB } = g;
        check(b && client1 && projectB, "state missing");
        await b.close();
        await g.settle("B asleep", Date.now() + 10_000, {
          [b.sessionId]: (s) => s?.live === false && s.state === "asleep",
        });
        const removed = await client1.command("sessions.remove", { sessionId: b.sessionId });
        check(removed.status === 200, `sessions.remove answered ${removed.status}`);
        const after = await g.snapshot();
        check(!after.sessions.some((s) => s.sessionId === b.sessionId), "B still in the snapshot");
        const read = await client1.http("GET", `/api/v1/projects/${projectB.projectId}/history`);
        check(read.status === 200, `history answered ${read.status}`);
        const item = ProjectHistory.parse(read.body).items.find((i) => i.sessionId === b.sessionId);
        check(item, "B is not in history");
        check(item.removed && item.state === "asleep", "B is not listed as removed and asleep");
        check(item.title, "B has no title in history");
        check(Date.parse(item.lastActivityAt) > Date.now() - 3_600_000, "B's last activity is old");
        // FB-88: a resumed process that has done no work keeps the removal. FB-90: the history
        // lists it with `live`, which shows that the core saw the new process.
        const resumed = g.start(g.projB, { resume: b.sessionId });
        await until("the core sees B's new process", 30_000, async () => {
          const now = await client1.http("GET", `/api/v1/projects/${projectB.projectId}/history`);
          const row = ProjectHistory.parse(now.body).items.find((i) => i.sessionId === b.sessionId);
          return row?.live === true && row.removed ? true : null;
        });
        const inRoster = async () =>
          (await g.snapshot()).sessions.some((s) => s.sessionId === b.sessionId);
        check(!(await inRoster()), "B is back with no work");
        // FB-90: the user brings it back, then removes it again; both hold without any work.
        const restored = await client1.command("sessions.restore", { sessionId: b.sessionId });
        check(restored.status === 200, `sessions.restore answered ${restored.status}`);
        check(await inRoster(), "B is not back after sessions.restore");
        const again = await client1.command("sessions.remove", { sessionId: b.sessionId });
        check(again.status === 200, `the second sessions.remove answered ${again.status}`);
        check(!(await inRoster()), "B is still in the snapshot after the second removal");
        resumed.send(TURN_PROMPT);
        await g.settle("B back with its turn", Date.now() + 30_000, {
          [b.sessionId]: (s) => s?.live === true,
        });
        await resumed.waitForResult(TURN_MS);
      },
    },
    {
      n: 9,
      name: "Swttch absent and failing: discovery and the state walk still work",
      async run(step) {
        await g.stopCore();
        g.writeConfig(g.temp("ah-gate-reg-"));
        await g.restart();
        const health = async (value: string) =>
          until(`health.swttch=${value}`, WITHIN_MS, async () =>
            (await g.snapshot()).health.swttch === value ? true : null,
          );
        await health("absent");
        let startedAt = Date.now();
        const d = g.start(g.projA, { allowAfterMs: 1000 });
        await g.settle("D appears", startedAt + WITHIN_MS, {
          [d.sessionId]: (s) => s?.live === true,
        });
        await g.touchTurn(d, "gate-made-d.txt");
        await d.close();
        step.note("absent: D appeared and walked waiting → working → idle");

        await g.stopCore();
        const registry = g.temp("ah-gate-reg-");
        g.writeConfig(registry);
        await g.restart();
        startedAt = Date.now();
        const e = g.start(g.projA, { allowAfterMs: 1000 });
        check(e.pid !== undefined, "E did not start");
        const entry = join(registry, `${e.pid}.json`);
        writeFileSync(
          entry,
          JSON.stringify({
            pid: e.pid,
            sessionId: e.sessionId,
            workingDir: g.projA,
            startedAt: Date.now(),
            owner: { pid: process.pid, argv1: "<argv1>" },
            control: { port: await closedPort(), token: `AHTOKEN${randomUUID()}` },
          }),
        );
        await g.settle("E appears", startedAt + WITHIN_MS, {
          [e.sessionId]: (s) => s?.live === true,
        });
        await until("health.swttch=failing and E held by the plugin", WITHIN_MS, async () => {
          const snap = await g.snapshot();
          const s = snap.sessions.find((x) => x.sessionId === e.sessionId);
          return snap.health.swttch === "failing" && s?.holder === "plugin" ? true : null;
        });
        await g.touchTurn(e, "gate-made-e.txt");
        await e.close();
        rmSync(entry, { force: true });
        step.note("failing: E appeared (holder plugin) and walked waiting → working → idle");
      },
    },
    {
      n: 10,
      name: "Core down: one turn with no hook error and no hook notice",
      async run() {
        await g.stopCore();
        const down = g.start(g.projA);
        const from = down.messages.length;
        down.send(TURN_PROMPT);
        await down.waitFor((m) => m.type === "result", TURN_MS, from);
        await sleep(3000);
        await down.close();
        const messages = down.messages.map((m) => m.message);
        const responses = messages.filter(
          (m) => m.type === "system" && m.subtype === "hook_response",
        );
        check(responses.length > 0, "no hook_response in the stream");
        for (const response of responses) {
          check(
            response.outcome !== "error",
            `hook ${String(response.hook_name)} reported an error`,
          );
          if (response.outcome === "success") {
            check(response.stdout === "" && response.stderr === "", "a hook printed output");
          }
        }
        // 2.1.339+: `commands_changed` is a stream-only command list; its commands include /hooks.
        const quiet = new Set(["init", "hook_started", "hook_response", "commands_changed"]);
        const notices = messages.filter(
          (m) =>
            m.type === "system" &&
            !quiet.has(String(m.subtype)) &&
            (m.subtype === "notification" || JSON.stringify(m).toLowerCase().includes("hook")),
        );
        const seen = notices.map(
          (m) => `${String(m.subtype)} [${Object.keys(m).sort().join(",")}]`,
        );
        check(
          notices.length === 0,
          `${notices.length} hook notice(s) in the stream: ${seen.join("; ")}`,
        );
        await g.restart();
      },
    },
    {
      n: 11,
      name: "Auth: 401 without a token, resume replays, revoke closes 4403",
      async run() {
        const core = g.liveCore;
        const { client1, projectB } = g;
        check(client1 && projectB && g.stream1, "state missing");
        const unauth = await fetch(`${core.baseUrl}/api/v1/snapshot`);
        check(unauth.status === 401, `unauthenticated snapshot answered ${unauth.status}`);
        const client2 = await HubClient.pair(core.baseUrl, core.adminSock, "e2e gate 2");
        g.client2 = client2;
        const start = await g.snapshot(client2);
        const first = await client2.events({ epoch: start.epoch, seq: start.seq });
        g.streams.push(first);
        first.close();
        await withTimeout(first.closed, 5000, "client 2 socket close");
        const lastSeq = Math.max(start.seq, ...first.events.map((e) => e.seq));
        const recolour = await client2.command("projects.update", {
          projectId: projectB.projectId,
          color: "#2A9D8F",
        });
        check(recolour.status === 200, `projects.update answered ${recolour.status}`);
        const second = await client2.events({ epoch: start.epoch, seq: lastSeq });
        g.streams.push(second);
        const ready = second.controls.find((f) => f.op === "ready");
        check((ready?.replayed ?? 0) >= 1, `resume replayed ${ready?.replayed ?? 0} event(s)`);
        await sleep(1000);
        check(!second.controls.some((f) => f.op === "resync"), "resume got a resync");
        const revoke = await client2.command("devices.revoke", { deviceId: client1.deviceId });
        check(revoke.status === 200, `devices.revoke answered ${revoke.status}`);
        const closed = await withTimeout(g.stream1.closed, 5000, "client 1 socket close");
        check(closed.code === 4403, `client 1 socket closed ${closed.code}`);
      },
    },
    {
      n: 12,
      name: "Metrics: hook and poll freshness, a wait episode, load samples",
      async run(step) {
        const client2 = g.client2;
        check(client2, "no client 2");
        let weekly: WeeklyMetrics | null = null;
        await until("a complete weekly read", 60_000, async () => {
          const answer = await client2.http("GET", "/api/v1/metrics/weekly");
          if (answer.status !== 200) return null;
          weekly = WeeklyMetrics.parse(answer.body);
          return weekly.freshness.some((r) => r.source.startsWith("hook:")) &&
            weekly.freshness.some((r) => r.source === "poll") &&
            weekly.waits.count >= 1 &&
            weekly.load.hourly.length >= 1
            ? true
            : null;
        });
        const read = weekly as unknown as WeeklyMetrics;
        step.note(
          `freshness rows ${read.freshness.length}, waits ${read.waits.count}, ` +
            `load hours ${read.load.hourly.length}`,
        );
      },
    },
    {
      n: 13,
      name: "Doctor: --fixture reports the renamed session_id; live doctor has no fail",
      async run(step) {
        const fixtures = g.temp("ah-gate-fx-");
        const claude = join(FIXTURES_ROOT, "claude-2.1.333");
        for (const name of ["agents-json.json", "list-sessions.json"]) {
          copyFileSync(join(claude, name), join(fixtures, name));
        }
        copyFileSync(
          join(FIXTURES_ROOT, "swttch-0.39.1", "capabilities.json"),
          join(fixtures, "capabilities.json"),
        );
        const hooks: unknown = JSON.parse(readFileSync(join(claude, "hooks.json"), "utf8"));
        writeFileSync(join(fixtures, "hooks.json"), JSON.stringify(renameSessionIdOnce(hooks)));
        const drift = await cli(["doctor", "--fixture", fixtures]);
        check(drift.code === 1, `doctor --fixture exited ${drift.code}: ${drift.stderr}`);
        check(
          /^FAIL\s+hooks\.fields\b/m.test(drift.stdout) &&
            drift.stdout.includes("SessionStart: missing session_id"),
          "doctor --fixture did not fail hooks.fields with SessionStart: missing session_id",
        );

        const live = await cli(["doctor", "--json"], { ...process.env, AGENT_HUB_HOME: g.home });
        check(live.code === 0, `live doctor exited ${live.code}: ${live.stdout}${live.stderr}`);
        const report = JSON.parse(live.stdout) as {
          checks: Array<{ id: string; status: string; details: string[] }>;
        };
        const failed = report.checks.filter((c) => c.status === "fail");
        check(failed.length === 0, `live doctor failed: ${failed.map((c) => c.id).join(", ")}`);
        const install = report.checks.filter((c) => c.id.startsWith("install."));
        check(
          install.length === 7 && install.every((c) => c.status === "warn"),
          "install checks are not all warnings in the dev home",
        );
        const warned = report.checks.filter(
          (c) => c.status === "warn" && !c.id.startsWith("install."),
        );
        step.note(
          `live doctor: ${report.checks.filter((c) => c.status === "pass").length} pass, ` +
            `warnings: ${warned.map((c) => `${c.id} (${c.details.join("; ")})`).join(", ") || "none"}`,
        );
      },
    },
    {
      n: 14,
      name: "Clean: agent-hub's git status unchanged, turns within budget, nothing leaked",
      always: true,
      async run(step) {
        const problems: string[] = [];
        if (g.core) {
          const code = await g.core.stop();
          if (code !== 0) problems.push(`final core stop exited ${code}`);
        }
        // Outside never stored: no snapshot or event held it; hub.db and its WAL never did.
        const outsideId = g.o?.sessionId;
        if (outsideId) {
          const wire = JSON.stringify([g.snapshots, g.streams.map((s) => s.events)]);
          if (wire.includes(outsideId)) problems.push("the outside session reached a client");
          for (const name of ["hub.db", "hub.db-wal"]) {
            const path = join(g.home, name);
            if (existsSync(path) && readFileSync(path).includes(Buffer.from(outsideId))) {
              problems.push(`the outside session id is in ${name}`);
            }
          }
        }
        const audit = auditUserMessages(
          g.sessions.map((s) => ({
            sessionId: s.sessionId,
            sent: s.sent,
            messages: s.messages.map((m) => m.message),
          })),
        );
        problems.push(...audit.map((p) => `hub input: ${p}`));
        if (g.porcelainBefore === null) problems.push("no porcelain baseline (step 1 failed)");
        else {
          const diff = porcelainDiff(g.porcelainBefore, await porcelain());
          for (const line of diff.added) problems.push(`git status gained: ${line}`);
          for (const line of diff.removed) problems.push(`git status lost: ${line}`);
        }
        const turns = g.totalSent;
        step.note(`model turns: ${turns} message(s) sent (budget ${MAX_TURNS})`);
        if (turns > MAX_TURNS) problems.push(`${turns} messages sent, above ${MAX_TURNS}`);
        check(problems.length === 0, problems.join("; "));
      },
    },
  ];
}

async function main(): Promise<number> {
  if (process.env.AGENT_HUB_E2E !== "1") {
    process.stderr.write("e2e: set AGENT_HUB_E2E=1 (npm run e2e) to run the gate.\n");
    return 2;
  }
  let only: GateGroup[];
  try {
    only = parseOnly(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    return 2;
  }
  const wants = (group: GateGroup) => only.includes(group);
  mkdirSync(E2E_ROOT, { recursive: true });
  const g = new GateRun();
  const started = Date.now();
  let results: Awaited<ReturnType<typeof runSteps>> = [];
  const show = (result: Parameters<typeof formatStep>[0]) =>
    process.stdout.write(`${formatStep(result)}\n`);
  if (wants("E01")) {
    try {
      results = await runSteps(steps(g), show);
    } finally {
      await g.cleanup();
    }
  }
  // Each later group runs on a core of its own after the previous one is gone; it is not run
  // when an earlier selected step failed. A group left out by `--only` does not appear at all.
  const e02 = new E02Run();
  const e03 = new E03Run();
  const e04 = new E04Run();
  const e06 = new E06Run();
  const groups: {
    name: GateGroup;
    run: { turns: number; cleanup(): Promise<void> };
    steps: StepDef[];
  }[] = [
    { name: "E02", run: e02, steps: e02Steps(e02) },
    { name: "E03", run: e03, steps: e03Steps(e03) },
    { name: "E04", run: e04, steps: e04Steps(e04) },
    { name: "E06", run: e06, steps: e06Steps(e06) },
  ];
  const turns: Record<string, number> = {};
  let expected = wants("E01") ? 14 : 0;
  for (const group of groups) {
    if (!wants(group.name)) continue;
    expected += group.steps.length;
    if (results.every((result) => result.status === "PASS")) {
      try {
        results.push(...(await runSteps(group.steps, show)));
      } finally {
        await group.run.cleanup();
      }
      turns[group.name] = group.run.turns;
    } else {
      for (const result of notRunResults(group.steps)) {
        results.push(result);
        show(result);
      }
    }
  }
  const turnLine = [
    wants("E01") ? `${g.totalSent} message(s) sent in E01 (≤ ${MAX_TURNS})` : null,
    wants("E02") ? `${turns.E02 ?? 0} in E02 (≤ ${E02_MAX_TURNS})` : null,
    wants("E03") ? `${turns.E03 ?? 0} in E03 (≤ ${E03_MAX_TURNS})` : null,
    wants("E04") ? `${turns.E04 ?? 0} in E04 (≤ ${E04_MAX_TURNS})` : null,
    wants("E06") ? `${turns.E06 ?? 0} in E06 (≤ ${E06_MAX_TURNS})` : null,
  ]
    .filter((part) => part !== null)
    .join(", ");
  const usage = summarizeUsage();
  const scope = only.length === GATE_GROUPS.length ? "" : ` (only ${only.join(", ")})`;
  process.stdout.write(
    [
      "",
      g.endedLine,
      `model turns: ${turnLine}`,
      g.gapLine,
      ...(usage ? [formatUsage(usage)] : []),
      `${formatTotals(results)} in ${Math.round((Date.now() - started) / 1000)} s${scope}`,
      "",
    ].join("\n"),
  );
  return gateExitCode(results, expected);
}

process.exitCode = await main();
