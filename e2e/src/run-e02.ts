/**
 * The E02 part of the pre-ship gate (`npm run e2e`, E02 story 7; arch-epic "Scripted end-to-end
 * additions", steps 1–10, plus a final clean-up step that always runs). It has a dev core of
 * its own on a `/tmp` home (E01's core has no share server and `reuse` ignores config), with
 * the dev share server handed to session hosts through config `devMcpServers`, and a real
 * `claude` (model haiku) launched by the hub in `<repo>/sandbox/e2e/proj-e02`: a git repo of
 * its own whose CLAUDE.md holds a codeword and whose `.claude/settings.local.json` (git
 * ignored) holds the dev-shim hooks and the allow rules. One harness `-p` session in
 * `proj-e02-b` plays the PhpStorm user. The run never touches `~/.claude`, `~/.agent-hub`, a
 * LaunchAgent or any project outside this repo, and counts its model turns (≤ 10).
 *
 * Imported by `run.ts`; it has no entry point of its own.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "node:sqlite";
import {
  ArtifactEventData,
  ArtifactList,
  ConversationFrame,
  type ConversationItem,
  ConversationPage,
  ProjectsRegisterAccepted,
  type Session,
  SessionsContinueAccepted,
  SessionsLaunchAccepted,
  WeeklyMetrics,
} from "@agent-hub/contract";
import { parseRecordLines } from "./fixture-filter.ts";
import { porcelainDiff } from "./gate/checks.ts";
import type { StepDef } from "./gate/report.ts";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { cli, envOffset } from "./support/cli.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, type FrameStream, HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir, FIXTURES_ROOT, REPO_ROOT } from "./support/paths.ts";

/** Steps 1–10 and the clean-up step. */
export const E02_STEP_COUNT = 11;
/** Hub launches, messages, continues and harness sends together. */
export const E02_MAX_TURNS = 10;

const TURN_MS = 180_000;
const WITHIN_MS = 5000;
const CODEWORD = "OSPREY-31";
const FRUIT = "KIWI";
const SHARE_TOOL = "mcp__agent-hub__share_artifact";
const SHARE_SERVER = join(REPO_ROOT, "packages", "mcp-share", "src", "main.ts");
/** A bare `sleep` is blocked by the CLI; an exact allow rule runs these. */
const WAIT_COMMAND = `python3 -c 'import time; time.sleep(30)'`;
const SHORT_COMMAND = `python3 -c 'import time; time.sleep(8)'`;
const MARKER = `E02-GATE-${randomBytes(4).toString("hex")}`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function until<T>(what: string, ms: number, probe: () => Promise<T | null> | T | null) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(200);
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function sessionEvent(sessionId: string, predicate: (session: Session) => boolean, from = 0) {
  return (event: { seq: number; type: string; data: unknown }) => {
    if (event.seq <= from) return false;
    if (event.type !== "session.added" && event.type !== "session.updated") return false;
    const session = (event.data as { session: Session }).session;
    return session.sessionId === sessionId && predicate(session);
  };
}

const isConversation = (sessionId: string) => (frame: Record<string, unknown>) =>
  frame.op === "conversation" && frame.sessionId === sessionId;
const isSubscription = (sessionId: string) => (frame: Record<string, unknown>) =>
  frame.op === "subscription" && frame.sessionId === sessionId;

/** What the E02 steps hold between steps (memory only). */
export class E02Run {
  core: DevCore | null = null;
  home = "";
  recordDir = "";
  client: HubClient | null = null;
  events: EventStream | null = null;
  readonly closers: Array<() => void | Promise<void>> = [];
  projectDir = "";
  harnessDir = "";
  projectId = "";
  harnessProjectId = "";
  sessionId = "";
  harness: HarnessSession | null = null;
  porcelainBefore: string | null = null;
  /** Every hub input and harness input of this run (to prove none reached the store). */
  readonly sentTexts: string[] = [];
  turns = 0;
  readonly timings: Record<string, number> = {};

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

  /** A hub input: counted as a model turn, remembered for the store audit. */
  async command(name: string, body: Record<string, unknown>, text: string) {
    this.sentTexts.push(text);
    this.turns += 1;
    return this.hub.command(name, body);
  }

  async snapshotSession(sessionId = this.sessionId): Promise<Session | undefined> {
    return (await this.hub.snapshot()).sessions.find((s) => s.sessionId === sessionId);
  }

  async conversation(sessionId = this.sessionId): Promise<ConversationItem[] | null> {
    const answer = await this.hub.http(
      "GET",
      `/api/v1/sessions/${sessionId}/conversation?limit=500`,
    );
    if (answer.status !== 200) return null;
    return ConversationPage.parse(answer.body).items;
  }

  lastSeq(): number {
    return this.stream.events.at(-1)?.seq ?? 0;
  }

  /** The session host's own log lines (`<home>/logs/host-<session>-*`). */
  hostLog(): Array<Record<string, unknown>> {
    const dir = join(this.home, "logs");
    return readdirSync(dir)
      .filter((name) => name.startsWith(`host-${this.sessionId}-`))
      .flatMap((name) => readFileSync(join(dir, name), "utf8").split("\n"))
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  hostPids(): number[] {
    return (this.core?.logs() ?? []).flatMap((line) =>
      line.event === "host_spawned" && typeof line.hostPid === "number" ? [line.hostPid] : [],
    );
  }

  /** Waits for the session to be idle again after `from` (a send's working → idle). */
  async idleAfter(from: number, sessionId = this.sessionId): Promise<void> {
    const working = await this.stream.waitFor(
      sessionEvent(sessionId, (s) => s.state === "working", from),
      15_000,
    );
    await this.stream.waitFor(
      sessionEvent(sessionId, (s) => s.state === "idle", working.seq),
      TURN_MS,
    );
  }

  async cleanup(): Promise<void> {
    for (const close of this.closers) await Promise.resolve(close()).catch(() => undefined);
    this.events?.close();
    await this.harness?.close(3000).catch(() => null);
    if (this.core) {
      const session = this.sessionId ? await this.snapshotSession().catch(() => undefined) : null;
      if (session?.holder === "host") {
        await this.hub.command("sessions.stop", { sessionId: this.sessionId }).catch(() => {});
        await sleep(1000);
      }
      for (const pid of this.hostPids()) {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          // gone
        }
      }
      await this.core.dispose().catch(() => undefined);
    }
    for (const dir of [this.projectDir, this.harnessDir]) {
      if (dir === "") continue;
      rmSync(join(dir, "out.md"), { force: true });
      rmSync(join(dir, ".claude", "settings.local.json"), { force: true });
    }
    if (this.harnessDir !== "")
      rmSync(join(this.harnessDir, "..", ".harness", "e02.json"), { force: true });
  }
}

/** Steps 1–10 and the clean-up step (always). */
export function e02Steps(g: E02Run): StepDef[] {
  return [
    {
      n: 1,
      name: "E02 set-up: own dev core with the dev share server, proj-e02 as a git repo, clients",
      async run(step) {
        g.porcelainBefore = await porcelain();
        g.projectDir = e2eDir("proj-e02");
        g.harnessDir = e2eDir("proj-e02-b");
        rmSync(join(g.projectDir, ".git"), { recursive: true, force: true });
        rmSync(join(g.projectDir, "out.md"), { force: true });
        writeFileSync(
          join(g.projectDir, "CLAUDE.md"),
          `# proj-e02 (agent-hub e2e sandbox)\n\nThe codeword is ${CODEWORD}. Do only what you are asked.\n`,
        );
        writeFileSync(join(g.projectDir, ".gitignore"), ".claude/settings.local.json\n");
        git(g.projectDir, ["init", "-q"]);
        git(g.projectDir, ["add", "CLAUDE.md", ".gitignore"]);
        git(g.projectDir, [
          "-c",
          "user.name=agent-hub e2e",
          "-c",
          "user.email=e2e@agent-hub.invalid",
          "commit",
          "-q",
          "-m",
          "sandbox",
        ]);
        // A /tmp home: host socket paths stay under 103 bytes.
        g.home = mkdtempSync("/tmp/ah-e2e-");
        mkdirSync(join(g.projectDir, ".claude"), { recursive: true });
        writeFileSync(
          join(g.projectDir, ".claude", "settings.local.json"),
          `${JSON.stringify(
            hookSettings(g.home, {
              allow: [
                "Bash(echo:*)",
                `Bash(${WAIT_COMMAND})`,
                `Bash(${SHORT_COMMAND})`,
                SHARE_TOOL,
              ],
            }),
            null,
            2,
          )}\n`,
        );
        g.recordDir = join(g.home, "record");
        const offset = envOffset();
        g.core = await startDevCore(
          {
            claudeBin: claudeBin(),
            pollIdleMs: 2000,
            pollBusyMs: 2000,
            devMcpServers: {
              "agent-hub": {
                type: "stdio",
                command: process.execPath,
                args: ["--conditions=development", SHARE_SERVER],
              },
            },
          },
          {
            home: g.home,
            env: { AGENT_HUB_HOOK_RECORD_DIR: g.recordDir },
            ...(offset === undefined ? {} : { offset }),
          },
        );
        g.client = await HubClient.pair(g.core.baseUrl, g.core.adminSock, "e2e gate E02");
        const register = async (path: string) => {
          const answer = await g.hub.command("projects.register", { path });
          check(answer.status === 200, `register answered ${answer.status}`);
          return ProjectsRegisterAccepted.parse(answer.body).result.project.projectId;
        };
        g.projectId = await register(g.projectDir);
        g.harnessProjectId = await register(g.harnessDir);
        g.events = await g.hub.events();
        step.note(`own dev core on port offset ${g.core.offset}`);
      },
    },
    {
      n: 2,
      name: "E02 launch: accepted ≤ 20 s, session.added hub/host ≤ 5 s, the reply holds the codeword",
      async run(step) {
        const prompt = "What is the codeword? Reply with only the codeword.";
        const started = Date.now();
        const answer = await g.command(
          "sessions.launch",
          {
            projectId: g.projectId,
            prompt,
            title: "E02 gate launch",
            permissionMode: "acceptEdits",
            model: "haiku",
          },
          prompt,
        );
        const acceptMs = Date.now() - started;
        check(
          answer.status === 200,
          `launch answered ${answer.status}: ${JSON.stringify(answer.body)}`,
        );
        check(acceptMs < 20_000, `launch accepted after ${acceptMs} ms`);
        const { sessionId, session } = SessionsLaunchAccepted.parse(answer.body).result;
        g.sessionId = sessionId;
        check(
          session.origin === "hub" && session.holder === "host" && session.live,
          `launched session shows ${session.origin}/${session.holder}`,
        );
        const added = await g.stream.waitFor(
          sessionEvent(sessionId, () => true),
          WITHIN_MS,
        );
        const addedMs = (g.stream.receivedAt[g.stream.events.indexOf(added)] ?? 0) - started;
        const shown = (added.data as { session: Session }).session;
        check(
          added.type === "session.added" && shown.origin === "hub" && shown.holder === "host",
          `first event is ${added.type} ${shown.origin}/${shown.holder}`,
        );
        check(addedMs < WITHIN_MS, `session.added arrived ${addedMs} ms after the launch command`);
        await until("idle after the first turn", TURN_MS, async () =>
          (await g.snapshotSession())?.state === "idle" ? true : null,
        );
        const items = await until("a reply", 30_000, async () => {
          const read = await g.conversation();
          return read?.some((item) => item.kind === "assistant_text") ? read : null;
        });
        const reply = items
          .filter((item) => item.kind === "assistant_text")
          .map((item) => item.text)
          .join(" ");
        check(reply.includes(CODEWORD), "the first reply does not hold the codeword");
        step.note(`launch accepted ${acceptMs} ms, session.added ${addedMs} ms`);
      },
    },
    {
      n: 3,
      name: "E02 follow: every item reaches the socket ≤ 5 s after the transcript; the page equals the stream",
      async run(step) {
        const page = ConversationPage.parse(
          (await g.hub.http("GET", `/api/v1/sessions/${g.sessionId}/conversation?limit=500`)).body,
        );
        const head = page.headItemId;
        const socket: FrameStream = await g.hub.frames();
        g.closers.push(() => socket.close());
        socket.send({ op: "subscribe", sessionId: g.sessionId, after: head });
        const ack = await socket.waitFor(isSubscription(g.sessionId), WITHIN_MS);
        check((ack as { status?: string }).status === "active", "subscription is not active");
        const text = `Use the Bash tool to run exactly: echo ${FRUIT}-${MARKER}\nThen reply with one short sentence that contains the word ${FRUIT}.`;
        const from = g.lastSeq();
        const sent = await g.command(
          "sessions.sendMessage",
          { sessionId: g.sessionId, text },
          text,
        );
        check(sent.status === 200, `sendMessage answered ${sent.status}`);
        await g.idleAfter(from);
        await sleep(WITHIN_MS);
        const streamed: Array<{ item: ConversationItem; at: number }> = [];
        socket.frames.forEach((frame, index) => {
          if (!isConversation(g.sessionId)(frame)) return;
          const parsed = ConversationFrame.parse(frame);
          check(!parsed.reset, "a conversation frame reset");
          for (const item of parsed.items) {
            streamed.push({ item, at: socket.receivedAt[index] ?? 0 });
          }
        });
        const after = ConversationPage.parse(
          (await g.hub.http("GET", `/api/v1/sessions/${g.sessionId}/conversation?limit=500`)).body,
        );
        const at = after.items.findIndex((item) => item.itemId === head);
        check(at >= 0, "the head item vanished");
        const expected = after.items.slice(at + 1).map((item) => item.itemId);
        const got = streamed.map((s) => s.item.itemId);
        check(
          JSON.stringify(got) === JSON.stringify(expected),
          `the stream held ${got.length} items, the page ${expected.length}`,
        );
        const kinds = streamed.map((s) => s.item.kind);
        for (const kind of ["tool_call", "tool_result", "assistant_text"] as const) {
          check(kinds.includes(kind), `no ${kind} item streamed`);
        }
        const lags = streamed.map((s) => s.at - Date.parse(s.item.at ?? ""));
        check(
          lags.every((lag) => lag <= WITHIN_MS),
          `an item arrived ${Math.max(...lags)} ms after its transcript write`,
        );
        step.note(`${streamed.length} live items, max lag ${Math.max(...lags)} ms`);
      },
    },
    {
      n: 4,
      name: "E02 message and interrupt: idle ≤ 5 s after the interrupt; a follow-up answers",
      async run(step) {
        const refused = await g.hub.command("sessions.interrupt", { sessionId: g.sessionId });
        check(refused.status === 409, `interrupt of an idle session answered ${refused.status}`);
        const work = `Use the Bash tool to run exactly: ${WAIT_COMMAND} — then reply with one word: finished.`;
        const from = g.lastSeq();
        const sent = await g.command(
          "sessions.sendMessage",
          { sessionId: g.sessionId, text: work },
          work,
        );
        check(sent.status === 200, `sendMessage answered ${sent.status}`);
        await g.stream.waitFor(
          sessionEvent(g.sessionId, (s) => s.state === "working", from),
          15_000,
        );
        await until("the wait command running", 60_000, async () => {
          const items = await g.conversation();
          return items?.some(
            (item) =>
              item.kind === "tool_call" &&
              (item.tool?.inputPreview ?? "").includes("time.sleep(30)"),
          )
            ? true
            : null;
        });
        await sleep(3000);
        const before = g.lastSeq();
        const started = Date.now();
        const interrupt = await g.hub.command("sessions.interrupt", { sessionId: g.sessionId });
        check(interrupt.status === 200, `interrupt answered ${interrupt.status}`);
        const idle = await g.stream.waitFor(
          sessionEvent(g.sessionId, (s) => s.state === "idle", before),
          WITHIN_MS,
        );
        const idleMs = (g.stream.receivedAt[g.stream.events.indexOf(idle)] ?? 0) - started;
        check(idleMs <= WITHIN_MS, `idle ${idleMs} ms after the interrupt`);
        const followUp = "Reply with only the word AFTER.";
        const next = g.lastSeq();
        const second = await g.command(
          "sessions.sendMessage",
          { sessionId: g.sessionId, text: followUp },
          followUp,
        );
        check(second.status === 200, `follow-up answered ${second.status}`);
        await g.idleAfter(next);
        await until("AFTER in the conversation", 30_000, async () => {
          const items = await g.conversation();
          return items?.some(
            (item) => item.kind === "assistant_text" && /AFTER/i.test(item.text ?? ""),
          )
            ? true
            : null;
        });
        step.note(`idle ${idleMs} ms after the interrupt`);
      },
    },
    {
      n: 5,
      name: "E02 share: artifact.shared ≤ 5 s, content opens, a file outside the project refused, git status unchanged",
      async run(step) {
        const text = [
          `Create a file named out.md in the current directory whose only line is: ${MARKER}`,
          'Then call the share_artifact tool of the agent-hub MCP server with path "out.md" and',
          'title "E02 share". Then call share_artifact once more with path "../e02-outside.md" and',
          'title "Outside". Do nothing else, and reply with the single word DONE.',
        ].join(" ");
        // Not `/etc/hosts`: the model may decline to share a system file (core unit tests cover it).
        writeFileSync(join(g.projectDir, "..", "e02-outside.md"), "outside the project\n");
        const from = g.lastSeq();
        const sent = await g.command(
          "sessions.sendMessage",
          { sessionId: g.sessionId, text },
          text,
        );
        check(sent.status === 200, `sendMessage answered ${sent.status}`);
        const id = g.sessionId;
        const shared = await g.stream.waitFor(
          (event) =>
            event.seq > from &&
            event.type === "artifact.shared" &&
            ArtifactEventData.parse(event.data).artifact.sessionId === id,
          TURN_MS,
        );
        const sharedAt = g.stream.receivedAt[g.stream.events.indexOf(shared)] ?? 0;
        const { artifact } = ArtifactEventData.parse(shared.data);
        check(
          artifact.relativePath === "out.md" && artifact.state === "ok",
          `artifact ${artifact.relativePath} is ${artifact.state}`,
        );
        const bytes = readFileSync(join(g.projectDir, "out.md"));
        check(bytes.toString("utf8").includes(MARKER), "out.md lacks the marker");
        check(
          artifact.sha256 === createHash("sha256").update(bytes).digest("hex"),
          "the artifact hash differs from the file",
        );
        // The outside share is the turn's last tool call: wait for the core's refusal (the
        // condition under test), not a fixed sleep, then for the turn to go idle.
        const refused = () =>
          g.liveCore
            .logs()
            .some(
              (line) => line.event === "artifact_refused" && line.code === "path_outside_project",
            );
        await until("the outside file's refusal in the core log", TURN_MS, () =>
          refused() ? true : null,
        );
        await until("idle after the share turn", TURN_MS, async () =>
          (await g.snapshotSession())?.state === "idle" ? true : null,
        );
        const list = ArtifactList.parse(
          (await g.hub.http("GET", `/api/v1/sessions/${id}/artifacts`)).body,
        );
        check(
          list.items.length === 1 && list.items[0]?.relativePath === "out.md",
          `artifacts: ${list.items.map((i) => i.relativePath).join(", ")}`,
        );
        check(refused(), "no refusal of the outside file in the core log");
        const content = await fetch(
          `${g.liveCore.baseUrl}/api/v1/artifacts/${artifact.artifactId}/content`,
          { headers: { authorization: `Bearer ${g.hub.token}` } },
        );
        check(content.status === 200, `content answered ${content.status}`);
        check(
          Buffer.from(await content.arrayBuffer()).equals(bytes),
          "the served content differs from the file",
        );
        // Within 5 s of the share's own PostToolUse (the dev ingress's record).
        const records = parseRecordLines(readFileSync(join(g.recordDir, "hooks.jsonl"), "utf8"));
        const recorded = records.find(
          (record) =>
            record.payload.session_id === id &&
            record.payload.hook_event_name === "PostToolUse" &&
            record.payload.tool_name === SHARE_TOOL &&
            record.payload.tool_use_id === artifact.toolUseId,
        );
        check(recorded, "the share's PostToolUse is not in the hook record");
        const latencyMs = sharedAt - recorded.at;
        check(
          latencyMs >= 0 && latencyMs < WITHIN_MS,
          `artifact.shared ${latencyMs} ms after its hook`,
        );
        const status = git(g.projectDir, ["status", "--porcelain"]).trim();
        check(status === "?? out.md", `git status of proj-e02: ${status}`);
        step.note(`artifact.shared ${latencyMs} ms after the share's PostToolUse`);
      },
    },
    {
      n: 6,
      name: "E02 core restart: kill -9 mid-turn; the turn completes; relinked ≤ 5 s; no core-sent command",
      async run(step) {
        const text = `Use the Bash tool to run exactly: ${SHORT_COMMAND} — then reply with one word: finished.`;
        const sent = await g.command(
          "sessions.sendMessage",
          { sessionId: g.sessionId, text },
          text,
        );
        check(sent.status === 200, `sendMessage answered ${sent.status}`);
        await until("the short wait running", 60_000, async () => {
          const items = await g.conversation();
          return items?.some(
            (item) =>
              item.kind === "tool_call" &&
              (item.tool?.inputPreview ?? "").includes("time.sleep(8)"),
          )
            ? true
            : null;
        });
        const endedBefore = g.hostLog().filter((line) => line.event === "turn_ended").length;
        g.events?.close();
        await g.liveCore.kill();
        const killedAt = Date.now();
        const hostPid = Number(g.hostLog().find((line) => line.event === "host_started")?.pid);
        const claudePid = Number(
          g.hostLog().find((line) => line.event === "cli_spawned")?.claudePid,
        );
        check(alive(hostPid) && alive(claudePid), "the host or its CLI died with the core");
        await until("the turn ends without the core", TURN_MS, () =>
          g.hostLog().filter((line) => line.event === "turn_ended").length > endedBefore
            ? true
            : null,
        );
        const previous = g.liveCore;
        g.core = await startDevCore({}, { reuse: { home: g.home, offset: previous.offset } });
        await g.hub.signIn();
        g.events = await g.hub.events();
        const relinked = await until("live, holder host, idle", WITHIN_MS, async () => {
          const found = await g.snapshotSession();
          return found?.live && found.holder === "host" && found.state === "idle" ? found : null;
        });
        const relinkMs = Date.now() - g.liveCore.upAt;
        check(relinkMs < WITHIN_MS, `relinked ${relinkMs} ms after /api/meta`);
        check(relinked.origin === "hub", `origin after the restart: ${relinked.origin}`);
        const since = g.hostLog().filter((line) => Date.parse(String(line.at)) >= killedAt);
        check(
          since.every((line) => line.event !== "command"),
          "the core sent a command to the host after the restart",
        );
        check(
          since.some((line) => line.event === "core_connected"),
          "the host saw no core connection",
        );
        step.note(`relinked ${relinkMs} ms after /api/meta`);
      },
    },
    {
      n: 7,
      name: "E02 stop and continue: asleep, then the same session id answers about an earlier turn",
      async run() {
        const stopped = await g.hub.command("sessions.stop", { sessionId: g.sessionId });
        check(stopped.status === 200, `stop answered ${stopped.status}`);
        const hostPid = Number(g.hostLog().find((line) => line.event === "host_started")?.pid);
        await until("asleep", 30_000, async () => {
          const found = await g.snapshotSession();
          return found && !found.live && found.holder === "none" && !alive(hostPid) ? true : null;
        });
        const before = (await g.conversation())?.length ?? 0;
        const text = `Which word did I ask you to echo in my earlier ${FRUIT} request? Reply with only that word.`;
        const answer = await g.command(
          "sessions.continue",
          { sessionId: g.sessionId, text, permissionMode: "default" },
          text,
        );
        check(
          answer.status === 200,
          `continue answered ${answer.status}: ${JSON.stringify(answer.body)}`,
        );
        const continued = SessionsContinueAccepted.parse(answer.body).result;
        check(continued.sessionId === g.sessionId, "continue returned another session id");
        check(
          continued.session.holder === "host" && continued.session.origin === "hub",
          `continued session shows ${continued.session.origin}/${continued.session.holder}`,
        );
        await until("the continued answer", TURN_MS, async () => {
          const items = (await g.conversation()) ?? [];
          return items
            .slice(before)
            .some((item) => item.kind === "assistant_text" && (item.text ?? "").includes(FRUIT))
            ? true
            : null;
        });
        await until("idle after the continue", 60_000, async () =>
          (await g.snapshotSession())?.state === "idle" ? true : null,
        );
      },
    },
    {
      n: 8,
      name: "E02 unsupported: a harness-typed session gets `unsupported` / terminal_session",
      async run(step) {
        const settings = writeHarnessSettings(hookSettings(g.home), "e02");
        const session = HarnessSession.start({
          cwd: g.harnessDir,
          settingsPath: settings,
          extraArgs: ["--model", "haiku"],
        });
        g.harness = session;
        const text = `Reply with the single word: ok. Do not use any tool. (${MARKER}-typed)`;
        g.sentTexts.push(text);
        g.turns += 1;
        session.send(text);
        await session.waitForResult(TURN_MS);
        const found = await until("the harness session in the roster", 30_000, async () => {
          const one = await g.snapshotSession(session.sessionId);
          return one?.live ? one : null;
        });
        check(found.holder === "none", `harness holder ${found.holder}`);
        check(found.steer.reason === "terminal_session", `steer.reason is ${found.steer.reason}`);
        const probe = "this message must never reach the harness session";
        const answer = await g.hub.command("sessions.sendMessage", {
          sessionId: session.sessionId,
          text: probe,
        });
        const error = (answer.body as { error?: { code?: string; details?: { reason?: string } } })
          .error;
        check(
          answer.status === 422 &&
            error?.code === "unsupported" &&
            error.details?.reason === "terminal_session",
          `send to the harness answered ${answer.status} ${JSON.stringify(answer.body)}`,
        );
        step.note("sendMessage refused: unsupported / terminal_session");
      },
    },
    {
      n: 9,
      name: "E02 metrics: weekly answers show hub ≥ 4 and elsewhere ≥ 1; hub_messages holds hashes only",
      async run(step) {
        const read = await until("the harness answer counted elsewhere", 30_000, async () => {
          const answer = await g.hub.http("GET", "/api/v1/metrics/weekly");
          if (answer.status !== 200) return null;
          const weekly = WeeklyMetrics.parse(answer.body);
          return weekly.answers.elsewhere >= 1 ? weekly : null;
        });
        const { answers } = read;
        check(answers.hub >= 4, `answers.hub is ${answers.hub}`);
        const kind = (name: string) => answers.byKind.find((k) => k.kind === name);
        check((kind("launch")?.hub ?? 0) >= 1, "no hub launch counted");
        check((kind("message")?.hub ?? 0) >= 4, `hub messages: ${kind("message")?.hub}`);
        check((kind("interrupt")?.hub ?? 0) >= 1, "no hub interrupt counted");
        check((kind("continue")?.hub ?? 0) >= 1, "no hub continue counted");
        check((kind("message")?.elsewhere ?? 0) >= 1, "no elsewhere message counted");
        const expectedShare =
          Math.round((1000 * answers.hub) / (answers.hub + answers.elsewhere)) / 10;
        check(answers.hubSharePct === expectedShare, `hubSharePct ${answers.hubSharePct}`);
        const db = new Database(join(g.home, "hub.db"), { readOnly: true });
        try {
          const rows = db
            .prepare("SELECT kind, channel, prompt_sha256 FROM hub_messages")
            .all() as Array<{ kind: string; channel: string; prompt_sha256: string }>;
          check(rows.length >= 7, `hub_messages holds ${rows.length} rows`);
          check(
            rows.every((row) => /^[0-9a-f]{64}$/.test(row.prompt_sha256)),
            "a hub_messages row has no 64-hex hash",
          );
        } finally {
          db.close();
        }
        step.note(
          `answers hub ${answers.hub}, elsewhere ${answers.elsewhere}, share ${answers.hubSharePct} %`,
        );
      },
    },
    {
      n: 10,
      name: "E02 doctor: live doctor has no fail; a renamed SDK block field fails conversation.sdk",
      async run(step) {
        const env = {
          ...process.env,
          AGENT_HUB_HOME: g.home,
          AGENT_HUB_PORT_OFFSET: String(g.liveCore.offset),
        };
        const live = await cli(["doctor", "--json"], env);
        check(live.code === 0, `live doctor exited ${live.code}: ${live.stdout}${live.stderr}`);
        const report = JSON.parse(live.stdout) as {
          checks: Array<{ id: string; status: string; details: string[] }>;
        };
        const failed = report.checks.filter((c) => c.status === "fail");
        check(failed.length === 0, `live doctor failed: ${failed.map((c) => c.id).join(", ")}`);
        const status = (id: string) => report.checks.find((c) => c.id === id)?.status;
        for (const id of ["sdk.version", "conversation.census", "host.protocol"]) {
          check(status(id) === "pass", `${id} is ${status(id)}`);
        }
        // conversation.sdk compares against the conversation recorded for the installed Claude
        // version: it must pass when one is recorded and only warns when Claude has updated
        // past the recorded fixtures.
        const claudeVersion = /^(\S+)/.exec(
          execFileSync(claudeBin(), ["--version"], { encoding: "utf8" }),
        )?.[1];
        const recorded = existsSync(
          join(FIXTURES_ROOT, `claude-${claudeVersion}`, "conversation", "session.json"),
        );
        check(
          status("conversation.sdk") === (recorded ? "pass" : "warn"),
          `conversation.sdk is ${status("conversation.sdk")} (recorded for claude ${claudeVersion}: ${recorded})`,
        );

        const fixtures = mkdtempSync(join(tmpdir(), "ah-e02-fx-"));
        try {
          mkdirSync(join(fixtures, "conversation"));
          const session = JSON.parse(
            readFileSync(
              join(FIXTURES_ROOT, "claude-2.1.333", "conversation", "session.json"),
              "utf8",
            ),
          ) as { messages: Array<{ message?: { content?: unknown } }> };
          let renamed = 0;
          for (const message of session.messages) {
            const content = message.message?.content;
            if (!Array.isArray(content)) continue;
            for (const block of content as Array<Record<string, unknown>>) {
              if (block.type !== "tool_use") continue;
              block.inputs = block.input;
              delete block.input;
              renamed += 1;
            }
          }
          check(renamed > 0, "the recorded conversation holds no tool_use block");
          writeFileSync(join(fixtures, "conversation", "session.json"), JSON.stringify(session));
          copyFileSync(
            join(FIXTURES_ROOT, "claude-2.1.333", "list-sessions.json"),
            join(fixtures, "list-sessions.json"),
          );
          const drift = await cli(["doctor", "--fixture", fixtures]);
          check(drift.code === 1, `doctor --fixture exited ${drift.code}: ${drift.stderr}`);
          check(
            /^FAIL\s+conversation\.sdk\b/m.test(drift.stdout) &&
              drift.stdout.includes("tool_use: missing input"),
            "doctor --fixture did not fail conversation.sdk with tool_use: missing input",
          );
        } finally {
          rmSync(fixtures, { recursive: true, force: true });
        }
        step.note(
          `live doctor: ${report.checks.filter((c) => c.status === "pass").length} pass, ` +
            `${report.checks.filter((c) => c.status === "warn").length} warn`,
        );
      },
    },
    {
      n: 11,
      name: "E02 clean: agent-hub's git status unchanged, no sent text in the store, turns within budget",
      always: true,
      async run(step) {
        const problems: string[] = [];
        const stdout = g.core ? g.core.stderr() : "";
        if (g.core) {
          const code = await g.core.stop();
          if (code !== 0) problems.push(`final core stop exited ${code}`);
        }
        // No message text in the store or the core log (AD-18, C9): the WAL is read too.
        const store = ["hub.db", "hub.db-wal"].map((name) => {
          const path = join(g.home, name);
          return existsSync(path) ? readFileSync(path) : Buffer.alloc(0);
        });
        for (const text of g.sentTexts) {
          const needle = Buffer.from(text);
          if (store.some((bytes) => bytes.includes(needle))) {
            problems.push(`a sent text is in hub.db or its WAL (${text.slice(0, 24)}…)`);
          }
          if (stdout.includes(text)) problems.push("a sent text is in the core's log");
        }
        if (g.porcelainBefore === null) problems.push("no porcelain baseline (step 1 failed)");
        else {
          const diff = porcelainDiff(g.porcelainBefore, await porcelain());
          for (const line of diff.added) problems.push(`git status gained: ${line}`);
          for (const line of diff.removed) problems.push(`git status lost: ${line}`);
        }
        step.note(`model turns: ${g.turns} (budget ${E02_MAX_TURNS})`);
        if (g.turns > E02_MAX_TURNS) problems.push(`${g.turns} turns, above ${E02_MAX_TURNS}`);
        check(problems.length === 0, problems.join("; "));
      },
    },
  ];
}

async function porcelain(): Promise<string> {
  return execFileSync("git", ["-C", REPO_ROOT, "status", "--porcelain"], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}
