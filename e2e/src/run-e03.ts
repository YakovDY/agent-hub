/**
 * The E03 part of the pre-ship gate (`npm run e2e`, E03 story 6; arch-epic "Verification gates
 * and end-to-end check" steps 1–10, plus a final clean-up step that always runs). It has a dev
 * core of its own on a `/tmp` home and a real `claude` (model haiku, tiny prompts, at most 10
 * turns) under `<repo>/sandbox/e2e/`: harness `-p` sessions in `proj-e03-h` play the PhpStorm
 * user (their prompts stay pending, so the hub's held hook answers them), hub-launched sessions
 * in `proj-e03-c` use the session host. The run never touches `~/.claude`, `~/.agent-hub`, a
 * LaunchAgent, port 47800 or any project outside this repo.
 *
 * Nothing here depends on what the model chooses to do (commit fd85d95): the request under test
 * is the first one of a session, every later prompt is denied at once (the harness denies its
 * own, a sweep denies the hub sessions'), no step awaits a turn result after a deny, and an
 * answer is checked in the `tool_result`, not in the model's reply.
 *
 * `AGENT_HUB_RECORD=1` also writes `packages/core/fixtures/claude-<installed>/can-use-tool.json`
 * (key names of the CLI's `can_use_tool` request, values redacted) after the porcelain check.
 *
 * Imported by `run.ts`; it has no entry point of its own.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Database } from "node:sqlite";
import {
  Attention,
  type AttentionEventData,
  type AttentionSummary,
  ConversationPage,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  SessionsLaunchAccepted,
  WeeklyMetrics,
} from "@agent-hub/contract";
import { porcelainDiff } from "./gate/checks.ts";
import type { StepDef } from "./gate/report.ts";
import { HarnessSession, type PermissionPrompt, writeHarnessSettings } from "./harness.ts";
import { cli, envOffset } from "./support/cli.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { claudeBin, E2E_ROOT, e2eDir, FIXTURES_ROOT, REPO_ROOT } from "./support/paths.ts";
import { anyShims, heldShims, killAll } from "./support/processes.ts";

/** Steps 1–11: hold, elsewhere allow and deny, two clients, question, hub launch, restart, expiry, metrics, doctor, clean. */
export const E03_STEP_COUNT = 11;
/** Harness sends and hub launches together (steps 1–5 one each, 6 and 7 two each, 8 one). */
export const E03_MAX_TURNS = 10;

const TURN_MS = 180_000;
/** Step 1: the request opens this soon after the CLI's prompt. */
const OPEN_MS = 2000;
/** Steps 2, 3 and 7: an answer elsewhere reaches the hub this soon. */
const ELSEWHERE_MS = 5000;
/** Step 7: the request is re-classified this soon after `/api/meta` answers. */
const RECOVER_MS = 5000;
/** Cleanup waits are asserted to happen, not timed, so generous under load. */
const CLEANUP_MS = 30_000;
/** Step 8: the hold that expires after this many seconds. */
const HOLD_SEC = 20;
const DENY_MESSAGE = "e03 deny marker 7741: use the tmp folder";
const STRAY_DENY = "Do not retry. End your turn now.";
const QUESTION = "Which colour should the spike use?";
const QUESTION_PROMPT = `Call the AskUserQuestion tool exactly once with one question: "${QUESTION}", header "Colour", multiSelect false, and exactly two options: label "Red" with description "A warm colour", and label "Blue" with description "A cool colour". Then reply with one sentence naming the colour that was chosen.`;
const FILES = [
  "e03-allow.txt",
  "e03-elsewhere.txt",
  "e03-deny.txt",
  "e03-two.txt",
  "e03-ask.txt",
  "e03-host-deny.txt",
  "e03-restart-h.txt",
  "e03-restart-l.txt",
  "e03-hold.txt",
];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function until<T>(what: string, ms: number, probe: () => Promise<T | null> | T | null) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(100);
  }
}

const bashPrompt = (file: string) =>
  `Use the Bash tool to run exactly: touch ${file} . Then reply with the single word: done.`;

const summaryOf = (event: EventEnvelope) => (event.data as AttentionEventData).attention;

/** `sorted[ceil(p · n) − 1]` as the core's weekly read takes it; null for no values. */
function nearestRank(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] ?? null;
}

async function porcelain(): Promise<string> {
  return execFileSync("git", ["-C", REPO_ROOT, "status", "--porcelain"], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}

interface AttentionRowDb {
  kind: string;
  state: string;
  desk: number;
  opened_at: number;
  resolved_at: number;
}

/** What the E03 steps hold between steps (memory only). */
export class E03Run {
  core: DevCore | null = null;
  home = "";
  client: HubClient | null = null;
  second: HubClient | null = null;
  events: EventStream | null = null;
  harnessDir = "";
  hubDir = "";
  porcelainBefore: string | null = null;
  readonly sessions: HarnessSession[] = [];
  /** Hub-launched sessions and the id of the request under test of each (the sweep leaves it alone). */
  readonly hubSessions = new Map<string, string | null>();
  readonly hostPids = new Set<number>();
  /** Step 1's request, opened while an event stream was connected (`desk` 1). */
  step1RequestId = "";
  /** Raw `can_use_tool` key sets the CLI sent (names only), for `AGENT_HUB_RECORD=1`. */
  readonly promptKeys: string[][] = [];
  /** Model turns: harness sends and hub launches. */
  turns = 0;
  readonly denied = new Set<string>();
  private sweeper: NodeJS.Timeout | null = null;
  private sweeping = false;

  get liveCore(): DevCore {
    check(this.core, "no dev core");
    return this.core;
  }

  get hub(): HubClient {
    check(this.client, "no client");
    return this.client;
  }

  get stream(): EventStream {
    check(this.events, "no event stream");
    return this.events;
  }

  lastSeq(): number {
    return this.stream.events.at(-1)?.seq ?? 0;
  }

  receivedAt(event: EventEnvelope): number {
    return this.stream.receivedAt[this.stream.events.indexOf(event)] ?? 0;
  }

  /**
   * A harness session in `proj-e03-h` playing the PhpStorm user: its first permission prompt
   * stays pending (the hub answers it, or the test answers at the harness), every later one is
   * denied at once so no retry loop waits on anyone.
   */
  startHarness(name: string, hold?: { holdSec: number }): HarnessSession {
    const settingsPath = writeHarnessSettings(hookSettings(this.home, hold), `e03-${name}`);
    const session: HarnessSession = HarnessSession.start({
      cwd: this.harnessDir,
      settingsPath,
      extraArgs: ["--model", "haiku", "--include-hook-events"],
      onPermission: () =>
        session.prompts.length <= 1 ? null : { behavior: "deny", message: STRAY_DENY },
    });
    this.sessions.push(session);
    return session;
  }

  sendTurn(session: HarnessSession, text: string): void {
    session.send(text);
    this.turns += 1;
  }

  async firstPrompt(session: HarnessSession): Promise<PermissionPrompt> {
    const prompt = await until("the CLI's first prompt", TURN_MS, () => session.prompts[0] ?? null);
    this.promptKeys.push(prompt.requestKeys);
    return prompt;
  }

  /** The `attention.opened` of the first request of `sessionId` after event `from`. */
  async opened(sessionId: string, from: number, ms = 15_000): Promise<EventEnvelope> {
    return this.stream.waitFor(
      (e) => e.seq > from && e.type === "attention.opened" && summaryOf(e).sessionId === sessionId,
      ms,
    );
  }

  async answer(body: Record<string, unknown>, who: HubClient = this.hub) {
    return who.command("attention.answer", body);
  }

  async launchHub(prompt: string, title: string): Promise<string> {
    const launched = await this.hub.command("sessions.launch", {
      projectId: this.hubProject,
      prompt,
      title,
      permissionMode: "default",
      model: "haiku",
    });
    check(
      launched.status === 200,
      `launch answered ${launched.status}: ${JSON.stringify(launched.body)}`,
    );
    this.turns += 1;
    const sessionId = SessionsLaunchAccepted.parse(launched.body).result.sessionId;
    this.hubSessions.set(sessionId, null);
    return sessionId;
  }

  private hubProject = "";
  private harnessProject = "";

  setProjects(harness: string, hub: string): void {
    this.harnessProject = harness;
    this.hubProject = hub;
  }

  get harnessProjectId(): string {
    return this.harnessProject;
  }

  /** The request a hub-launched session raised first: it is the one under test, not a stray. */
  underTest(sessionId: string, attentionId: string): void {
    this.hubSessions.set(sessionId, attentionId);
  }

  /** Denies every request after the first of a hub-launched session (no retry loops). */
  startSweep(): void {
    this.sweeper = setInterval(() => {
      void this.sweep();
    }, 700);
  }

  private async sweep(): Promise<void> {
    if (this.sweeping || !this.client) return;
    this.sweeping = true;
    try {
      const snapshot = await this.client.snapshot();
      for (const request of snapshot.attention) {
        const keep = this.hubSessions.get(request.sessionId);
        if (keep === undefined || keep === null || keep === request.id) continue;
        if (this.denied.has(request.id) || !request.answerable) continue;
        this.denied.add(request.id);
        await this.client.command("attention.answer", {
          attentionId: request.id,
          behavior: "deny",
          message: STRAY_DENY,
        });
      }
    } catch {
      // the core is restarting or the request resolved meanwhile
    } finally {
      this.sweeping = false;
    }
  }

  /** Conversation items of a session as the core reads them (null when it answers no). */
  async conversation(sessionId: string): Promise<ConversationPage["items"] | null> {
    const answer = await this.hub.http(
      "GET",
      `/api/v1/sessions/${sessionId}/conversation?limit=500`,
    );
    if (answer.status !== 200) return null;
    return ConversationPage.parse(answer.body).items;
  }

  async summary(id: string): Promise<AttentionSummary> {
    const read = await this.hub.http("GET", `/api/v1/attention/${id}`);
    check(read.status === 200, `GET attention answered ${read.status}`);
    return Attention.parse(read.body).summary;
  }

  /** The tool_result text the harness session got for one call, or null while there is none. */
  toolResultOf(session: HarnessSession, toolUseId: string | null): string | null {
    for (const { message } of session.messages) {
      if (message.type !== "user") continue;
      const content = (message.message as { content?: unknown } | undefined)?.content;
      if (!Array.isArray(content)) continue;
      for (const block of content as Array<{ type?: string; tool_use_id?: string }>) {
        if (block.type === "tool_result" && block.tool_use_id === toolUseId) {
          return JSON.stringify(block);
        }
      }
    }
    return null;
  }

  withDb<T>(fn: (db: Database) => T): T {
    const db = new Database(join(this.home, "hub.db"), { readOnly: true });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  }

  deskOf(id: string): number | null {
    const row = this.withDb(
      (db) =>
        db.prepare("SELECT desk FROM attention_requests WHERE id = ?").get(id) as
          | { desk: number }
          | undefined,
    );
    return row?.desk ?? null;
  }

  /** Waits until no held shim of this home is left. */
  async noHeldShims(): Promise<void> {
    await until("the held shim gone", CLEANUP_MS, () =>
      heldShims(this.home).length === 0 ? true : null,
    );
  }

  /** Kills and restarts the core on the same home and ports. */
  async restartCore(): Promise<void> {
    this.collectHostPids();
    const { home, offset } = this.liveCore;
    await this.liveCore.kill();
    this.core = await startDevCore({}, { reuse: { home, offset } });
    await this.hub.signIn();
    await this.second?.signIn();
  }

  collectHostPids(): void {
    for (const line of this.core?.logs() ?? []) {
      if (line.event === "host_spawned" && typeof line.hostPid === "number") {
        this.hostPids.add(line.hostPid);
      }
    }
  }

  clearFiles(): void {
    for (const dir of [this.harnessDir, this.hubDir]) {
      if (dir === "") continue;
      for (const name of FILES) rmSync(join(dir, name), { force: true });
    }
  }

  async cleanup(): Promise<void> {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
    this.events?.close();
    for (const session of this.sessions) await session.close(3000).catch(() => null);
    if (this.core) {
      for (const sessionId of this.hubSessions.keys()) {
        await this.client?.command("sessions.stop", { sessionId }).catch(() => undefined);
      }
      await sleep(1000);
      this.collectHostPids();
      for (const pid of this.hostPids) {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          // gone
        }
      }
      killAll(anyShims(this.home));
      await this.core.dispose().catch(() => undefined);
    }
    this.clearFiles();
    const harnessDir = join(E2E_ROOT, ".harness");
    if (existsSync(harnessDir)) {
      for (const name of readdirSync(harnessDir)) {
        if (name.startsWith("e03-")) rmSync(join(harnessDir, name), { force: true });
      }
    }
  }
}

/** The installed `claude --version` as `2.1.336`, or null. */
function installedClaude(): string | null {
  try {
    const out = execFileSync(claudeBin(), ["--version"], { encoding: "utf8", timeout: 10_000 });
    return /^\s*v?(\d+\.\d+\.\d+)/.exec(out)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Steps 1–11 (step 11 always runs). */
export function e03Steps(g: E03Run): StepDef[] {
  return [
    {
      n: 1,
      name: "E03 held hook: Allow in the hub runs the touch; attention.opened ≤ 2 s with the toolUseId, the CLI's prompt is cancelled, desk 1",
      async run(step) {
        g.porcelainBefore = await porcelain();
        g.harnessDir = e2eDir("proj-e03-h");
        g.hubDir = e2eDir("proj-e03-c");
        g.clearFiles();
        // A /tmp home: host socket paths stay under 103 bytes.
        g.home = mkdtempSync("/tmp/ah-e2e-");
        const offset = envOffset();
        g.core = await startDevCore(
          { claudeBin: claudeBin() },
          { home: g.home, ...(offset === undefined ? {} : { offset }) },
        );
        g.client = await HubClient.pair(g.core.baseUrl, g.core.adminSock, "e2e gate E03");
        g.second = await HubClient.pair(g.core.baseUrl, g.core.adminSock, "e2e gate E03 b");
        const register = async (path: string) => {
          const answer = await g.hub.command("projects.register", { path });
          check(answer.status === 200, `register answered ${answer.status}`);
          return ProjectsRegisterAccepted.parse(answer.body).result.project.projectId;
        };
        g.setProjects(await register(g.harnessDir), await register(g.hubDir));
        const before = await g.hub.snapshot();
        g.events = await g.hub.events({ epoch: before.epoch, seq: before.seq });
        g.startSweep();

        const session = g.startHarness("1");
        const from = g.lastSeq();
        g.sendTurn(session, bashPrompt("e03-allow.txt"));
        const prompt = await g.firstPrompt(session);
        const event = await g.opened(session.sessionId, from);
        const summary = summaryOf(event);
        check(
          summary.kind === "permission" &&
            summary.toolName === "Bash" &&
            summary.channel === "hook" &&
            summary.state === "open" &&
            summary.answerable,
          `opened as ${JSON.stringify(summary)}`,
        );
        check(
          summary.projectId === g.harnessProjectId,
          "the request names another project than the harness one",
        );
        check(
          summary.toolUseId === prompt.toolUseId,
          `toolUseId ${summary.toolUseId} differs from the CLI's ${prompt.toolUseId}`,
        );
        const openMs = g.receivedAt(event) - prompt.at;
        check(openMs <= OPEN_MS, `opened ${openMs} ms after the CLI's prompt (≤ ${OPEN_MS})`);
        check(heldShims(g.home).length === 1, `held shims: ${heldShims(g.home).length}`);

        const answered = await g.answer({ attentionId: summary.id, behavior: "allow" });
        check(answered.status === 200, `allow answered ${answered.status}`);
        await until(
          "control_cancel_request for the pending can_use_tool",
          CLEANUP_MS,
          () => session.cancels.find((c) => c.requestId === prompt.requestId) ?? null,
        );
        await until("the touched file", TURN_MS, () =>
          existsSync(join(g.harnessDir, "e03-allow.txt")) ? true : null,
        );
        await g.noHeldShims();
        g.step1RequestId = summary.id;
        await session.close(3000);
        step.note(`opened ${openMs} ms after the prompt; cancel seen; file exists`);
      },
    },
    {
      n: 2,
      name: "E03 allowed at the harness: answered_elsewhere ≤ 5 s, the shim released, a later hub answer is already_resolved",
      async run(step) {
        const session = g.startHarness("2");
        const from = g.lastSeq();
        g.sendTurn(session, bashPrompt("e03-elsewhere.txt"));
        const prompt = await g.firstPrompt(session);
        const summary = summaryOf(await g.opened(session.sessionId, from));
        const answeredAt = Date.now();
        session.answer(prompt, { behavior: "allow" });
        const event = await g.stream.waitFor(
          (e) => e.seq > from && e.type === "attention.resolved" && summaryOf(e).id === summary.id,
          ELSEWHERE_MS + 1000,
        );
        const elsewhereMs = g.receivedAt(event) - answeredAt;
        check(elsewhereMs <= ELSEWHERE_MS, `resolved ${elsewhereMs} ms after the harness answer`);
        check(
          summaryOf(event).state === "answered_elsewhere" &&
            summaryOf(event).resolvedBy === "elsewhere",
          `resolved as ${JSON.stringify(summaryOf(event))}`,
        );
        await g.noHeldShims();
        const late = await g.answer({ attentionId: summary.id, behavior: "allow" });
        check(
          late.status === 409 &&
            (late.body as { error?: { code?: string } }).error?.code === "already_resolved",
          `a later hub answer got ${late.status}`,
        );
        await session.close(3000);
        step.note(`answered_elsewhere ${elsewhereMs} ms after the harness answer; shim released`);
      },
    },
    {
      n: 3,
      name: "E03 denied at the harness: answered_elsewhere ≤ 5 s",
      async run(step) {
        const session = g.startHarness("3");
        const from = g.lastSeq();
        g.sendTurn(session, bashPrompt("e03-deny.txt"));
        const prompt = await g.firstPrompt(session);
        const summary = summaryOf(await g.opened(session.sessionId, from));
        const answeredAt = Date.now();
        session.answer(prompt, { behavior: "deny", message: "denied elsewhere" });
        const event = await g.stream.waitFor(
          (e) => e.seq > from && e.type === "attention.resolved" && summaryOf(e).id === summary.id,
          ELSEWHERE_MS + 1000,
        );
        const elsewhereMs = g.receivedAt(event) - answeredAt;
        check(elsewhereMs <= ELSEWHERE_MS, `resolved ${elsewhereMs} ms after the harness deny`);
        check(summaryOf(event).state === "answered_elsewhere", "not answered_elsewhere");
        await g.noHeldShims();
        check(!existsSync(join(g.harnessDir, "e03-deny.txt")), "a denied touch ran");
        await session.close(3000);
        step.note(`answered_elsewhere ${elsewhereMs} ms after the harness deny`);
      },
    },
    {
      n: 4,
      name: "E03 two paired clients answer at once: exactly one 200, the other already_resolved",
      async run(step) {
        const second = g.second;
        check(second, "no second client");
        const session = g.startHarness("4");
        const from = g.lastSeq();
        g.sendTurn(session, bashPrompt("e03-two.txt"));
        await g.firstPrompt(session);
        const summary = summaryOf(await g.opened(session.sessionId, from));
        const body = { attentionId: summary.id, behavior: "allow" };
        const [a, b] = await Promise.all([g.answer(body), g.answer(body, second)]);
        const statuses = [a.status, b.status].sort();
        check(
          statuses[0] === 200 && statuses[1] === 409,
          `statuses ${a.status} and ${b.status}, wanted one 200 and one 409`,
        );
        const loser = a.status === 409 ? a : b;
        check(
          (loser.body as { error?: { code?: string } }).error?.code === "already_resolved",
          `the second answer was ${JSON.stringify(loser.body)}`,
        );
        check((await g.summary(summary.id)).state === "answered_in_hub", "not answered_in_hub");
        await g.noHeldShims();
        await session.close(3000);
        step.note("one 200, one already_resolved");
      },
    },
    {
      n: 5,
      name: "E03 AskUserQuestion answered Blue through the hook: the tool_result holds Blue",
      async run(step) {
        const session = g.startHarness("5");
        const from = g.lastSeq();
        g.sendTurn(session, QUESTION_PROMPT);
        const prompt = await until(
          "the AskUserQuestion prompt",
          TURN_MS,
          () => session.prompts.find((p) => p.toolName === "AskUserQuestion") ?? null,
        );
        g.promptKeys.push(prompt.requestKeys);
        const summary = summaryOf(await g.opened(session.sessionId, from));
        check(
          summary.kind === "question" &&
            summary.toolName === "AskUserQuestion" &&
            summary.channel === "hook",
          `opened as ${JSON.stringify(summary)}`,
        );
        const answered = await g.answer({
          attentionId: summary.id,
          behavior: "allow",
          answers: { [QUESTION]: "Blue" },
        });
        check(answered.status === 200, `answer answered ${answered.status}`);
        const text = await until("the AskUserQuestion tool_result", TURN_MS, () =>
          g.toolResultOf(session, prompt.toolUseId),
        );
        check(text.includes("Blue"), `the tool_result does not hold Blue: ${text.slice(0, 200)}`);
        check(!text.includes('"is_error":true'), "the tool_result is an error");
        await g.noHeldShims();
        await session.close(3000);
        step.note("the tool_result holds Blue");
      },
    },
    {
      n: 6,
      name: "E03 hub launch: a denied touch comes back as the tool error with the message; its AskUserQuestion answered Blue through the host",
      async run(step) {
        // (a) The deny message reaches the agent as the tool error.
        const from = g.lastSeq();
        const first = await g.launchHub(bashPrompt("e03-host-deny.txt"), "E2E E03 deny");
        const askedEvent = await g.opened(first, from, TURN_MS);
        const asked = summaryOf(askedEvent);
        g.underTest(first, asked.id);
        check(
          asked.kind === "permission" && asked.channel === "host" && asked.answerable,
          `opened as ${JSON.stringify(asked)}`,
        );
        const denied = await g.answer({
          attentionId: asked.id,
          behavior: "deny",
          message: DENY_MESSAGE,
        });
        check(denied.status === 200, `deny answered ${denied.status}`);
        const items = await until("the denied tool result", TURN_MS, async () => {
          const read = await g.conversation(first);
          return read?.some(
            (item) =>
              item.kind === "tool_result" &&
              item.result?.toolUseId === asked.toolUseId &&
              item.result.isError,
          )
            ? read
            : null;
        });
        const errorItem = items.find((item) => item.result?.toolUseId === asked.toolUseId);
        check(
          errorItem?.result?.summary.includes(DENY_MESSAGE) === true,
          "the tool error does not carry the deny message",
        );
        check(!existsSync(join(g.hubDir, "e03-host-deny.txt")), "a denied touch ran");

        // (b) A question answered through the host.
        const fromQuestion = g.lastSeq();
        const second = await g.launchHub(QUESTION_PROMPT, "E2E E03 question");
        const questionEvent = await g.opened(second, fromQuestion, TURN_MS);
        const question = summaryOf(questionEvent);
        g.underTest(second, question.id);
        check(
          question.kind === "question" && question.channel === "host",
          `opened as ${JSON.stringify(question)}`,
        );
        const blue = await g.answer({
          attentionId: question.id,
          behavior: "allow",
          answers: { [QUESTION]: "Blue" },
        });
        check(blue.status === 200, `answer answered ${blue.status}`);
        await until("the Blue tool_result", TURN_MS, async () => {
          const read = await g.conversation(second);
          return read?.some(
            (item) =>
              item.kind === "tool_result" &&
              item.result?.toolUseId === question.toolUseId &&
              !item.result.isError &&
              item.result.summary.includes("Blue"),
          )
            ? true
            : null;
        });
        step.note("deny message returned as the tool error; the host question got Blue");
      },
    },
    {
      n: 7,
      name: "E03 kill -9 with a hook and a host prompt open: no notice, channel none and terminal after the restart, the harness answer resolves it, the host prompt is allowed",
      async run(step) {
        const harness = g.startHarness("7");
        const fromHarness = g.lastSeq();
        g.sendTurn(harness, bashPrompt("e03-restart-h.txt"));
        const prompt = await g.firstPrompt(harness);
        const hookRequest = summaryOf(await g.opened(harness.sessionId, fromHarness));
        check(hookRequest.channel === "hook", `harness request channel ${hookRequest.channel}`);

        const fromHost = g.lastSeq();
        const hostSession = await g.launchHub(bashPrompt("e03-restart-l.txt"), "E2E E03 restart");
        const hostRequest = summaryOf(await g.opened(hostSession, fromHost, TURN_MS));
        g.underTest(hostSession, hostRequest.id);
        check(hostRequest.channel === "host", `host request channel ${hostRequest.channel}`);

        // The hook ends without a notice, and the prompt stays pending at the harness.
        g.events?.close();
        g.collectHostPids();
        await g.liveCore.kill();
        const response = await harness.waitFor(
          (m) =>
            m.type === "system" &&
            m.subtype === "hook_response" &&
            m.hook_event === "PermissionRequest",
          10_000,
          0,
        );
        const message = response.message;
        check(
          message.outcome === "success" && message.exit_code === 0 && message.stdout === "",
          `hook_response ${JSON.stringify({ outcome: message.outcome, exit_code: message.exit_code })}`,
        );
        check(
          !harness.messages.some(
            (m) => m.message.type === "system" && m.message.subtype === "notification",
          ),
          "the CLI showed a hook notification",
        );
        check(harness.running, "the harness session ended with the core");

        const { home, offset } = g.liveCore;
        g.core = await startDevCore({}, { reuse: { home, offset } });
        await g.hub.signIn();
        await g.second?.signIn();
        g.events = await g.hub.events();

        const reclassified = await until("the hook request re-classified", RECOVER_MS, async () => {
          const found = (await g.hub.snapshot()).attention.find((a) => a.id === hookRequest.id);
          return found?.state === "open" && found.channel === "none" ? found : null;
        });
        const reclassifyMs = Date.now() - g.liveCore.upAt;
        check(reclassified.answerAt === "terminal", `answerAt ${reclassified.answerAt}`);

        const answeredAt = Date.now();
        harness.answer(prompt, { behavior: "allow" });
        await until("the harness answer resolves it elsewhere", ELSEWHERE_MS + 1000, async () =>
          (await g.summary(hookRequest.id)).state === "answered_elsewhere" ? true : null,
        );
        const elsewhereMs = Date.now() - answeredAt;

        // The host prompt survived the restart and is answerable again.
        await until("the host request open again", CLEANUP_MS, async () => {
          const found = (await g.hub.snapshot()).attention.find((a) => a.id === hostRequest.id);
          return found?.state === "open" && found.channel === "host" && found.answerable
            ? found
            : null;
        });
        const allowed = await g.answer({ attentionId: hostRequest.id, behavior: "allow" });
        check(allowed.status === 200, `host allow answered ${allowed.status}`);
        await until("the host session's file", TURN_MS, () =>
          existsSync(join(g.hubDir, "e03-restart-l.txt")) ? true : null,
        );
        await g.noHeldShims();
        await harness.close(3000);
        step.note(
          `re-classified ${reclassifyMs} ms after /api/meta (channel none, terminal); harness answer resolved it in ${elsewhereMs} ms; host prompt allowed after the restart`,
        );
      },
    },
    {
      n: 8,
      name: `E03 ${HOLD_SEC} s hold with no event stream: channel none, stays open, the harness answer resolves it; desk 0 here, desk 1 in step 1`,
      async run(step) {
        // No paired socket may be connected when the request opens (`desk` 0).
        g.events?.close();
        g.events = null;
        await sleep(1500);
        const session = g.startHarness("8", { holdSec: HOLD_SEC });
        g.sendTurn(session, bashPrompt("e03-hold.txt"));
        const prompt = await g.firstPrompt(session);
        const openedAt = Date.now();
        const request = await until(
          "the request opened",
          15_000,
          async () =>
            (await g.hub.snapshot()).attention.find(
              (a) => a.sessionId === session.sessionId && a.state === "open",
            ) ?? null,
        );
        check(request.channel === "hook", `opened on channel ${request.channel}`);
        await until("channel none after the hold", (HOLD_SEC + 20) * 1000, async () =>
          (await g.summary(request.id)).channel === "none" ? true : null,
        );
        const expiredMs = Date.now() - openedAt;
        await sleep(2000);
        const still = await g.summary(request.id);
        check(still.state === "open", `the request is ${still.state} after the hold expired`);
        await g.noHeldShims();
        session.answer(prompt, { behavior: "allow" });
        await until("the harness answer resolves it", ELSEWHERE_MS + 1000, async () =>
          (await g.summary(request.id)).state === "answered_elsewhere" ? true : null,
        );
        const here = g.deskOf(request.id);
        const there = g.deskOf(g.step1RequestId);
        check(here === 0, `desk of the request opened with no stream is ${here}`);
        check(there === 1, `desk of step 1's request is ${there}`);
        await session.close(3000);
        step.note(`hold ended after ${expiredMs} ms; desk 0 with no stream, desk 1 in step 1`);
      },
    },
    {
      n: 9,
      name: "E03 weekly read: attention and answers.byKind equal what the attention_requests rows give; approval hub and elsewhere ≥ 1, question hub ≥ 2",
      async run(step) {
        // Strays of the hub sessions may still be resolving (gone); read until the two agree.
        let last = "";
        const weekly = await until("the weekly read matches the rows", 60_000, async () => {
          const answer = await g.hub.http("GET", "/api/v1/metrics/weekly");
          if (answer.status !== 200) return null;
          const read = WeeklyMetrics.parse(answer.body);
          const from = Date.parse(read.from);
          const to = Date.parse(read.to);
          const rows = g.withDb(
            (db) =>
              db
                .prepare(
                  `SELECT kind, state, desk, opened_at, resolved_at FROM attention_requests
                   WHERE opened_at >= ? AND opened_at < ? AND state != 'open' AND resolved_at IS NOT NULL`,
                )
                .all(from, to) as unknown as AttentionRowDb[],
          );
          const waits = (list: AttentionRowDb[]) =>
            list.map((r) => Math.max(0, r.resolved_at - r.opened_at)).sort((x, y) => x - y);
          const answered = rows.filter(
            (r) => r.state === "answered_in_hub" || r.state === "answered_elsewhere",
          );
          const all = waits(answered);
          const desk = waits(answered.filter((r) => r.desk === 1));
          const byKind = (kind: string) => waits(answered.filter((r) => r.kind === kind));
          const count = (state: string) => rows.filter((r) => r.state === state).length;
          const expected = {
            count: all.length,
            medianMs: nearestRank(all, 0.5),
            p90Ms: nearestRank(all, 0.9),
            deskCount: desk.length,
            deskMedianMs: nearestRank(desk, 0.5),
            byKind: ["permission", "question"].map((kind) => ({
              kind,
              count: byKind(kind).length,
              medianMs: nearestRank(byKind(kind), 0.5),
            })),
            byResolution: {
              answered_in_hub: count("answered_in_hub"),
              answered_elsewhere: count("answered_elsewhere"),
              gone: count("gone"),
            },
          };
          const side = (kind: string, origin: "answered_in_hub" | "answered_elsewhere") =>
            answered.filter((r) => r.kind === kind && r.state === origin).length;
          const expectedKinds = [
            {
              kind: "approval",
              hub: side("permission", "answered_in_hub"),
              elsewhere: side("permission", "answered_elsewhere"),
            },
            {
              kind: "question",
              hub: side("question", "answered_in_hub"),
              elsewhere: side("question", "answered_elsewhere"),
            },
          ];
          const gotKinds = ["approval", "question"].map(
            (kind) => read.answers.byKind.find((k) => k.kind === kind) ?? null,
          );
          const same =
            JSON.stringify(read.attention) === JSON.stringify(expected) &&
            JSON.stringify(gotKinds) === JSON.stringify(expectedKinds);
          last = `weekly attention ${JSON.stringify(read.attention)} vs rows ${JSON.stringify(expected)}; answers ${JSON.stringify(gotKinds)} vs ${JSON.stringify(expectedKinds)}`;
          return same ? read : null;
        }).catch((error: unknown) => {
          throw new Error(`${error instanceof Error ? error.message : String(error)}: ${last}`);
        });
        const approval = weekly.answers.byKind.find((k) => k.kind === "approval");
        const question = weekly.answers.byKind.find((k) => k.kind === "question");
        check(approval !== undefined && approval.hub >= 1, `approval hub ${approval?.hub}`);
        check(approval.elsewhere >= 1, `approval elsewhere ${approval.elsewhere}`);
        check(question !== undefined && question.hub >= 2, `question hub ${question?.hub}`);
        check(
          weekly.attention.deskCount >= 1,
          "no answered request opened with the desk connected",
        );
        check(weekly.attention.medianMs !== null, "no median wait");
        // A hub answer names the channel it travelled; the metric rows hold nothing else.
        const hub = g.withDb(
          (db) =>
            db
              .prepare(
                "SELECT DISTINCT detail FROM metric_events WHERE name IN ('answer.approval', 'answer.question') AND origin = 'hub'",
              )
              .all() as unknown as Array<{ detail: string }>,
        );
        for (const row of hub) {
          check(["host", "hook", "route"].includes(row.detail), `hub answer detail ${row.detail}`);
        }
        step.note(
          `answered ${weekly.attention.count} (median ${weekly.attention.medianMs} ms, desk ${weekly.attention.deskCount}); approval ${approval.hub}/${approval.elsewhere}, question ${question.hub}/${question.elsewhere}; gone ${weekly.attention.byResolution.gone}`,
        );
      },
    },
    {
      n: 10,
      name: "E03 doctor: live doctor has no fail; a renamed tool_input fails hooks.fields and a can_use_tool request without tool_use_id fails permission.prompt, both naming E03",
      async run(step) {
        const live = await cli(["doctor", "--json"], {
          ...process.env,
          AGENT_HUB_HOME: g.home,
          AGENT_HUB_PORT_OFFSET: String(g.liveCore.offset),
        });
        check(live.code === 0, `live doctor exited ${live.code}: ${live.stdout}${live.stderr}`);
        const report = JSON.parse(live.stdout) as {
          checks: Array<{ id: string; status: string; details: string[] }>;
        };
        const failed = report.checks.filter((c) => c.status === "fail");
        check(failed.length === 0, `live doctor failed: ${failed.map((c) => c.id).join(", ")}`);
        const prompt = report.checks.find((c) => c.id === "permission.prompt");
        check(prompt !== undefined, "live doctor has no permission.prompt check");

        const fixtures = mkdtempSync("/tmp/ah-e03-fx-");
        try {
          const hooks = JSON.parse(
            readFileSync(join(FIXTURES_ROOT, "claude-2.1.333", "hooks.json"), "utf8"),
          ) as { sequences: Array<{ hooks: Array<{ payload: Record<string, unknown> }> }> };
          let renamed = 0;
          for (const sequence of hooks.sequences) {
            for (const hook of sequence.hooks) {
              if (hook.payload.hook_event_name !== "PermissionRequest") continue;
              hook.payload.toolInput = hook.payload.tool_input;
              delete hook.payload.tool_input;
              renamed += 1;
            }
          }
          check(renamed > 0, "the recorded fixture holds no PermissionRequest");
          writeFileSync(join(fixtures, "hooks.json"), JSON.stringify(hooks));
          const hookDrift = await cli(["doctor", "--fixture", fixtures]);
          check(hookDrift.code === 1, `hook drift: doctor exited ${hookDrift.code}`);
          check(
            /^FAIL\s+hooks\.fields\b/m.test(hookDrift.stdout) &&
              hookDrift.stdout.includes("PermissionRequest: missing tool_input (E03)"),
            "doctor --fixture did not fail hooks.fields with PermissionRequest: missing tool_input (E03)",
          );

          // A recorded request without tool_use_id fails; the same one with it passes.
          rmSync(join(fixtures, "hooks.json"));
          const keys = Object.fromEntries(
            ["input", "tool_name", "tool_use_id"].map((key) => [key, "<redacted>"]),
          );
          const { tool_use_id: _dropped, ...withoutId } = keys;
          writeFileSync(
            join(fixtures, "can-use-tool.json"),
            JSON.stringify({ claudeVersion: "2.1.333", recordedBy: "e03 gate", requests: [keys] }),
          );
          const good = await cli(["doctor", "--fixture", fixtures]);
          check(good.code === 0, `doctor on a complete can_use_tool fixture exited ${good.code}`);
          writeFileSync(
            join(fixtures, "can-use-tool.json"),
            JSON.stringify({
              claudeVersion: "2.1.333",
              recordedBy: "e03 gate",
              requests: [withoutId],
            }),
          );
          const promptDrift = await cli(["doctor", "--fixture", fixtures]);
          check(promptDrift.code === 1, `prompt drift: doctor exited ${promptDrift.code}`);
          check(
            /^FAIL\s+permission\.prompt\b/m.test(promptDrift.stdout) &&
              promptDrift.stdout.includes("can_use_tool: missing tool_use_id (E03)"),
            "doctor --fixture did not fail permission.prompt with can_use_tool: missing tool_use_id (E03)",
          );
        } finally {
          rmSync(fixtures, { recursive: true, force: true });
        }
        step.note(
          `live doctor has no fail (permission.prompt ${prompt.status}); both fixture drifts fail naming E03`,
        );
      },
    },
    {
      n: 11,
      name: "E03 clean: agent-hub's git status unchanged, no held shim left, the deny message stored nowhere, turns within budget",
      always: true,
      async run(step) {
        const problems: string[] = [];
        if (g.core) {
          const code = await g.core.stop();
          if (code !== 0) problems.push(`final core stop exited ${code}`);
          // The deny message is in no store row (AD-18): the WAL is read too.
          for (const name of ["hub.db", "hub.db-wal"]) {
            const path = join(g.home, name);
            if (existsSync(path) && readFileSync(path).includes(Buffer.from(DENY_MESSAGE))) {
              problems.push(`the deny message is in ${name}`);
            }
          }
        }
        await sleep(1000);
        const shims = g.home === "" ? [] : anyShims(g.home);
        if (shims.length > 0) problems.push(`${shims.length} hook shim(s) still running`);
        if (g.porcelainBefore === null) problems.push("no porcelain baseline (step 1 failed)");
        else {
          const diff = porcelainDiff(g.porcelainBefore, await porcelain());
          for (const line of diff.added) problems.push(`git status gained: ${line}`);
          for (const line of diff.removed) problems.push(`git status lost: ${line}`);
        }
        step.note(`model turns: ${g.turns} (budget ${E03_MAX_TURNS})`);
        if (g.turns > E03_MAX_TURNS) problems.push(`${g.turns} turns, above ${E03_MAX_TURNS}`);
        // Only on purpose, and after the porcelain check (the recorded file is a new tracked one).
        if (process.env.AGENT_HUB_RECORD === "1" && g.promptKeys.length > 0) {
          const version = installedClaude();
          if (version === null) problems.push("AGENT_HUB_RECORD=1: claude --version unreadable");
          else {
            const dir = join(FIXTURES_ROOT, `claude-${version}`);
            mkdirSync(dir, { recursive: true });
            const unique = [...new Set(g.promptKeys.map((keys) => keys.join(",")))].map((joined) =>
              Object.fromEntries(joined.split(",").map((key) => [key, "<redacted>"])),
            );
            writeFileSync(
              join(dir, "can-use-tool.json"),
              `${JSON.stringify(
                {
                  claudeVersion: version,
                  recordedBy: "e2e/src/run-e03.ts (AGENT_HUB_RECORD=1)",
                  requests: unique,
                },
                null,
                2,
              )}\n`,
            );
            step.note(`recorded ${unique.length} can_use_tool key set(s) for ${version}`);
          }
        }
        check(problems.length === 0, problems.join("; "));
      },
    },
  ];
}
