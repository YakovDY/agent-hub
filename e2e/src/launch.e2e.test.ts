/**
 * Harness check for E02 story 2, criteria 1, 2, 4, 5, 6 and 7 (gated: `AGENT_HUB_E2E=1`, run
 * with `--no-file-parallelism`). A dev core started from this process's env (inside a Claude
 * Code session that env holds `CLAUDE_CODE_*`) on a `/tmp` home launches a real `claude`
 * (model haiku, harmless prompts) through the session host in `<repo>/sandbox/e2e/launch-a`,
 * whose CLAUDE.md holds a codeword and whose `.claude/settings.local.json` holds the dev-shim
 * hooks. It also records OQ-E02-1 (what an interrupt does while `canUseTool` is pending) to
 * `packages/core/fixtures/claude-2.1.333/host/interrupt-while-pending.json` (ids, codes and
 * subtypes only) and stops every host it started.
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
import {
  ConversationPage,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  type Session,
  SessionsLaunchAccepted,
  SessionsSendMessageAccepted,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir, FIXTURES_ROOT, SANDBOX_ROOT } from "./support/paths.ts";
import { processCwd, processEnvText } from "./support/proc-info.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const CODEWORD = "OSPREY-31";
/** A long foreground wait; a bare `sleep` is blocked by the CLI, so an exact allow rule runs it. */
const WAIT_COMMAND = `python3 -c 'import time; time.sleep(30)'`;
/** A short wait the agent starts in the background (CLI-initiated turn check). */
const BACKGROUND_COMMAND = `python3 -c 'import time; time.sleep(5)'`;
const TURN_MS = 120_000;

async function until<T>(
  what: string,
  ms: number,
  check: () => Promise<T | null> | T | null,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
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

describe.skipIf(!ENABLED)(
  "launch and talk to a hub agent (real claude, haiku)",
  { timeout: 900_000 },
  () => {
    let core: DevCore | undefined;
    let client: HubClient;
    let events: EventStream;
    let projectId: string;
    let project: string;
    const sessionIds: string[] = [];
    const timings: Record<string, number> = {};
    /** Real-CLI behaviour seen by the turn-start checks (written next to the timings). */
    const observations: Record<string, unknown> = {};

    function sessionEvent(sessionId: string, predicate: (session: Session) => boolean, from = 0) {
      return (event: EventEnvelope) => {
        if (event.seq <= from) return false;
        if (event.type !== "session.added" && event.type !== "session.updated") return false;
        const session = (event.data as { session: Session }).session;
        return session.sessionId === sessionId && predicate(session);
      };
    }

    async function snapshotSession(sessionId: string): Promise<Session | undefined> {
      return (await client.snapshot()).sessions.find((s) => s.sessionId === sessionId);
    }

    async function conversation(sessionId: string) {
      const answer = await client.http(
        "GET",
        `/api/v1/sessions/${sessionId}/conversation?limit=500`,
      );
      if (answer.status !== 200) return null;
      return ConversationPage.parse(answer.body).items;
    }

    function lastSeq(): number {
      return events.events.at(-1)?.seq ?? 0;
    }

    function hostLog(sessionId: string): Array<Record<string, unknown>> {
      const dir = join(core?.home as string, "logs");
      return readdirSync(dir)
        .filter((name) => name.startsWith(`host-${sessionId}-`))
        .flatMap((name) => readFileSync(join(dir, name), "utf8").split("\n"))
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    }

    function hostPids(): number[] {
      return (core?.logs() ?? []).flatMap((line) =>
        line.event === "host_spawned" && typeof line.hostPid === "number" ? [line.hostPid] : [],
      );
    }

    beforeAll(async () => {
      project = e2eDir("launch-a");
      writeFileSync(
        join(project, "CLAUDE.md"),
        `# launch-a (agent-hub e2e sandbox)\n\nThe codeword is ${CODEWORD}.\n`,
      );
      // A /tmp home: host socket paths stay under 103 bytes.
      const home = mkdtempSync("/tmp/ah-e2e-");
      mkdirSync(join(project, ".claude"), { recursive: true });
      writeFileSync(
        join(project, ".claude", "settings.local.json"),
        `${JSON.stringify(
          hookSettings(home, {
            allow: [`Bash(${WAIT_COMMAND})`, `Bash(${BACKGROUND_COMMAND})`],
          }),
          null,
          2,
        )}\n`,
      );
      core = await startDevCore(
        { claudeBin: claudeBin(), pollIdleMs: 2000, pollBusyMs: 2000 },
        { home },
      );
      client = await HubClient.pair(core.baseUrl, core.adminSock);
      const registered = await client.command("projects.register", { path: project });
      projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
      events = await client.events();
    });

    afterAll(async () => {
      for (const sessionId of sessionIds) {
        const session = await snapshotSession(sessionId).catch(() => undefined);
        if (session?.holder === "host")
          await client.command("sessions.stop", { sessionId }).catch(() => {});
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
      for (const pid of hostPids()) {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          // gone
        }
      }
      events?.close();
      await core?.dispose();
      rmSync(join(project, "e2e-perm.txt"), { force: true });
      writeFileSync(
        join(SANDBOX_ROOT, "e2e", "launch-timings.json"),
        `${JSON.stringify({ ...timings, observations }, null, 2)}\n`,
      );
    });

    it("launches at the project root, shows it as hub-launched and answers with the codeword (criteria 1, 2)", async () => {
      const started = Date.now();
      const answer = await client.command("sessions.launch", {
        projectId,
        prompt: "What is the codeword? Reply with only the codeword.",
        title: "E2E launch",
        permissionMode: "default",
        model: "haiku",
      });
      timings.acceptMs = Date.now() - started;
      expect(answer.status).toBe(200);
      const { sessionId, session } = SessionsLaunchAccepted.parse(answer.body).result;
      sessionIds.push(sessionId);
      expect(timings.acceptMs).toBeLessThan(20_000);
      expect(session).toMatchObject({
        origin: "hub",
        holder: "host",
        live: true,
        title: "E2E launch",
        cwd: project,
      });

      const added = await events.waitFor(
        sessionEvent(sessionId, () => true),
        5000,
      );
      timings.sessionAddedMs = (events.receivedAt[events.events.indexOf(added)] ?? 0) - started;
      expect(added.type).toBe("session.added");
      expect((added.data as { session: Session }).session).toMatchObject({
        origin: "hub",
        holder: "host",
        live: true,
        title: "E2E launch",
      });
      expect(timings.sessionAddedMs).toBeLessThan(5000);

      await until("idle", TURN_MS, async () =>
        (await snapshotSession(sessionId))?.state === "idle" ? true : null,
      );
      const items = await until("a reply", 30_000, async () => {
        const read = await conversation(sessionId);
        return read?.some((item) => item.kind === "assistant_text") ? read : null;
      });
      expect(
        items
          .filter((item) => item.kind === "assistant_text")
          .map((item) => item.text)
          .join(" "),
      ).toContain(CODEWORD);

      // The host's CLI runs at the project root with a clean env (its pid is the session pid).
      const pid = (await snapshotSession(sessionId))?.pid as number;
      expect(processCwd(pid)).toBe(project);
      const env = processEnvText(pid);
      expect(env).not.toMatch(
        /(^|\s)(CLAUDE_CODE_SESSION_ID|CLAUDE_CODE_MESSAGING_SOCKET|CLAUDECODE|AGENT_HUB_[A-Z_]+)=/,
      );

      // P1′: later polls (every 2 s) keep the origin and the title.
      await new Promise((resolve) => setTimeout(resolve, 5000));
      expect(await snapshotSession(sessionId)).toMatchObject({
        origin: "hub",
        title: "E2E launch",
        holder: "host",
      });
    });

    it("sends a message: delivery host, working within 2 s, the reply in the conversation (criterion 4)", async () => {
      const sessionId = sessionIds[0] as string;
      const from = lastSeq();
      const started = Date.now();
      const answer = await client.command("sessions.sendMessage", {
        sessionId,
        text: "Reply with only the word PONG.",
      });
      expect(answer.status).toBe(200);
      const result = SessionsSendMessageAccepted.parse(answer.body).result;
      expect(result.delivery).toBe("host");
      expect(result.messageId).toMatch(/^msg_/);
      const working = await events.waitFor(
        sessionEvent(sessionId, (s) => s.state === "working", from),
        2000,
      );
      timings.workingMs = (events.receivedAt[events.events.indexOf(working)] ?? 0) - started;
      await events.waitFor(
        sessionEvent(sessionId, (s) => s.state === "idle", working.seq),
        TURN_MS,
      );
      await until("PONG", 30_000, async () => {
        const items = await conversation(sessionId);
        return items?.some(
          (item) => item.kind === "assistant_text" && /PONG/i.test(item.text ?? ""),
        )
          ? true
          : null;
      });
      const own = (await conversation(sessionId))?.find((item) =>
        item.itemId.startsWith(`${result.agentMessageId}:`),
      );
      expect(own).toMatchObject({ kind: "user_text", text: "Reply with only the word PONG." });
    });

    it("interrupts a long tool call: idle within 5 s, an interrupted notice, then answers (criterion 5)", async () => {
      const sessionId = sessionIds[0] as string;
      const refused = await client.command("sessions.interrupt", { sessionId });
      expect(refused.status).toBe(409);
      expect((refused.body as { error: { code: string } }).error.code).toBe("session_not_working");

      const from = lastSeq();
      await client.command("sessions.sendMessage", {
        sessionId,
        text: `Use the Bash tool to run exactly: ${WAIT_COMMAND} — then reply with one word: finished.`,
      });
      await events.waitFor(
        sessionEvent(sessionId, (s) => s.state === "working", from),
        10_000,
      );
      await until("the wait command running", 60_000, async () => {
        const items = await conversation(sessionId);
        return items?.some(
          (item) =>
            item.kind === "tool_call" && (item.tool?.inputPreview ?? "").includes("time.sleep(30)"),
        )
          ? true
          : null;
      });
      await new Promise((resolve) => setTimeout(resolve, 3000));
      const before = lastSeq();
      const started = Date.now();
      const interrupt = await client.command("sessions.interrupt", { sessionId });
      expect(interrupt.status).toBe(200);
      expect((interrupt.body as { result: unknown }).result).toEqual({
        delivery: "host",
        messageId: null,
      });
      const idle = await events.waitFor(
        sessionEvent(sessionId, (s) => s.state === "idle", before),
        5000,
      );
      timings.idleAfterInterruptMs =
        (events.receivedAt[events.events.indexOf(idle)] ?? 0) - started;
      await until("interrupted notice", 15_000, async () => {
        const items = await conversation(sessionId);
        // Only the AD-38 mapping counts: the CLI's interrupt marker as a system notice.
        return items?.some(
          (item) => item.kind === "system_notice" && item.notice?.subtype === "interrupted",
        )
          ? true
          : null;
      });
      const after = lastSeq();
      await client.command("sessions.sendMessage", {
        sessionId,
        text: "Reply with only the word AFTER.",
      });
      const working = await events.waitFor(
        sessionEvent(sessionId, (s) => s.state === "working", after),
        10_000,
      );
      await events.waitFor(
        sessionEvent(sessionId, (s) => s.state === "idle", working.seq),
        TURN_MS,
      );
      await until("AFTER", 30_000, async () => {
        const items = await conversation(sessionId);
        return items?.some(
          (item) => item.kind === "assistant_text" && /AFTER/i.test(item.text ?? ""),
        )
          ? true
          : null;
      });
    });

    it("a message sent during a running turn leaves no phantom working after the last result", async () => {
      const sessionId = sessionIds[0] as string;
      const from = lastSeq();
      await client.command("sessions.sendMessage", {
        sessionId,
        text: `Use the Bash tool to run exactly: ${WAIT_COMMAND} — then reply with one word: finished.`,
      });
      await events.waitFor(
        sessionEvent(sessionId, (s) => s.state === "working", from),
        10_000,
      );
      await until("the wait command running", 60_000, async () => {
        const items = await conversation(sessionId);
        return items?.some(
          (item) =>
            item.kind === "tool_call" && (item.tool?.inputPreview ?? "").includes("time.sleep(30)"),
        )
          ? true
          : null;
      });
      const second = await client.command("sessions.sendMessage", {
        sessionId,
        text: "Also reply with only the word EXTRA.",
      });
      expect(second.status).toBe(200);
      // FB-120: the answer names the message before the agent has read it.
      const own = `${SessionsSendMessageAccepted.parse(second.body).result.agentMessageId}:`;
      const isOwn = (item: { itemId: string }) => item.itemId.startsWith(own);
      expect((await conversation(sessionId))?.some(isOwn)).toBe(false);
      await until("both answers", 3 * TURN_MS, async () => {
        const items = await conversation(sessionId);
        const texts = (items ?? [])
          .filter((i) => i.kind === "assistant_text")
          .map((i) => i.text ?? "");
        const done = texts.some((t) => /EXTRA/i.test(t));
        return done && (await snapshotSession(sessionId))?.state === "idle" ? true : null;
      });
      expect((await conversation(sessionId))?.find(isOwn)).toMatchObject({
        kind: "user_text",
        text: "Also reply with only the word EXTRA.",
      });
      // Settle: after the last idle, nothing turns the session working again on its own.
      const settled = lastSeq();
      await new Promise((resolve) => setTimeout(resolve, 5000));
      const phantom = events.events.filter(
        sessionEvent(sessionId, (s) => s.state === "working", settled),
      );
      expect(phantom).toEqual([]);
      expect((await snapshotSession(sessionId))?.state).toBe("idle");
      const refused = await client.command("sessions.interrupt", { sessionId });
      expect(refused.status).toBe(409);
      expect((refused.body as { error: { code: string } }).error.code).toBe("session_not_working");
      const turns = (await conversation(sessionId))?.filter(
        (i) => i.kind === "assistant_text",
      ).length;
      observations.midTurnMessage = {
        assistantTexts: turns,
        endedIdle: true,
        phantomWorking: phantom.length,
      };
    });

    it("records what the CLI does when a background task it started finishes (CLI-initiated turn)", async () => {
      const sessionId = sessionIds[0] as string;
      const from = lastSeq();
      await client.command("sessions.sendMessage", {
        sessionId,
        text: `Use the Bash tool with run_in_background set to true to run exactly: ${BACKGROUND_COMMAND} — then end your turn at once by replying with the single word STARTED. Do not wait for it.`,
      });
      const working = await events.waitFor(
        sessionEvent(sessionId, (s) => s.state === "working", from),
        10_000,
      );
      const idle = await events.waitFor(
        sessionEvent(sessionId, (s) => s.state === "idle", working.seq),
        TURN_MS,
      );
      // No message is sent from here on: does the CLI start a turn by itself?
      const own = await events
        .waitFor(
          sessionEvent(sessionId, (s) => s.state === "working", idle.seq),
          30_000,
        )
        .catch(() => null);
      let ownIdle = null;
      if (own) {
        ownIdle = await events
          .waitFor(
            sessionEvent(sessionId, (s) => s.state === "idle", own.seq),
            TURN_MS,
          )
          .catch(() => null);
      }
      observations.backgroundTask = {
        selfStartedTurnShownWorking: own !== null,
        thenIdle: ownIdle !== null,
        secondsAfterIdle: own
          ? Math.round(
              ((events.receivedAt[events.events.indexOf(own)] ?? 0) -
                (events.receivedAt[events.events.indexOf(idle)] ?? 0)) /
                100,
            ) / 10
          : null,
      };
      // Whatever the CLI did, the session ends idle.
      await until("idle", TURN_MS, async () =>
        (await snapshotSession(sessionId))?.state === "idle" ? true : null,
      );
    });

    it("shows a pending canUseTool request as waiting and an interrupt closes it (criterion 7, OQ-E02-1)", async () => {
      const sessionId = sessionIds[0] as string;
      rmSync(join(project, "e2e-perm.txt"), { force: true });
      const from = lastSeq();
      await client.command("sessions.sendMessage", {
        sessionId,
        text: "Use the Bash tool to run exactly: touch e2e-perm.txt — then reply with one word: done.",
      });
      const request = await until("permission request in the host log", 60_000, () => {
        const row = hostLog(sessionId).find((line) => line.event === "permission_request");
        return row ?? null;
      });
      const requestAt = Date.parse(String(request.at));
      const waiting = await events.waitFor(
        sessionEvent(
          sessionId,
          (s) => s.state === "waiting" && s.waitingFor === "permission_prompt",
          from,
        ),
        10_000,
      );
      const waitingMs = (events.receivedAt[events.events.indexOf(waiting)] ?? 0) - requestAt;
      expect(waitingMs).toBeLessThan(2000);
      // The tool call the request names is in the conversation.
      const items = await until("the tool call", 15_000, async () => {
        const read = await conversation(sessionId);
        return read?.some((item) => item.tool?.toolUseId === request.toolUseId) ? read : null;
      });
      expect(items.length).toBeGreaterThan(0);
      // The ingress answered the PermissionRequest hook with no decision: still waiting, no file.
      await new Promise((resolve) => setTimeout(resolve, 2000));
      expect((await snapshotSession(sessionId))?.state).toBe("waiting");
      expect(existsSync(join(project, "e2e-perm.txt"))).toBe(false);

      const before = lastSeq();
      const started = Date.now();
      const interrupt = await client.command("sessions.interrupt", { sessionId });
      const interruptAckMs = Date.now() - started;
      expect(interrupt.status).toBe(200);
      await events.waitFor(
        sessionEvent(sessionId, (s) => s.state === "idle", before),
        5000,
      );
      const idleMs = Date.now() - started;
      const log = hostLog(sessionId);
      const closed = log.filter(
        (line) => line.event === "permission_closed" && line.requestId === request.requestId,
      );
      expect(closed[0]).toMatchObject({ reason: "interrupted", by: "core" });
      const ended = log.filter((line) => line.event === "turn_ended").at(-1);
      expect(existsSync(join(project, "e2e-perm.txt"))).toBe(false);

      // The fixture is rewritten only on purpose (AGENT_HUB_RECORD=1): its timings change every run.
      const fixtureDir = join(FIXTURES_ROOT, "claude-2.1.333", "host");
      const record = process.env.AGENT_HUB_RECORD === "1";
      if (record) mkdirSync(fixtureDir, { recursive: true });
      if (record)
        writeFileSync(
          join(fixtureDir, "interrupt-while-pending.json"),
          `${JSON.stringify(
            {
              question:
                "OQ-E02-1: what Query.interrupt() does while a canUseTool request is pending",
              claudeCode: "2.1.333",
              agentSdk: "0.3.333",
              recordedBy: "e2e/src/launch.e2e.test.ts",
              toolName: request.toolName,
              interruptAccepted: interrupt.status === 200,
              interruptAckMs,
              idleAfterMs: idleMs,
              closedFrames: closed.map((line) => ({ reason: line.reason, by: line.by })),
              turnResultSubtype: ended?.resultSubtype ?? null,
              toolRan: existsSync(join(project, "e2e-perm.txt")),
              cliBehaviour:
                "interrupt resolves with still_queued []; the CLI sends control_cancel_request for the pending can_use_tool request (the SDK aborts the callback's signal), writes an is_error tool_result and '[Request interrupted by user for tool use]', and ends the turn with result error_during_execution; a canUseTool answer sent after the cancel is ignored",
            },
            null,
            2,
          )}\n`,
        );
      timings.permissionWaitingMs = waitingMs;
    });

    it("stops the session: host and CLI gone within 10 s, socket removed, asleep with continue (criterion 6)", async () => {
      const sessionId = sessionIds[0] as string;
      const claudePid = (await snapshotSession(sessionId))?.pid as number;
      const socketPath = join(core?.home as string, "hosts", `${sessionId}.sock`);
      expect(existsSync(socketPath)).toBe(true);
      const started = Date.now();
      const answer = await client.command("sessions.stop", { sessionId });
      expect(answer.status).toBe(200);
      const pids = hostPids();
      await until("host and CLI gone", 10_000, () =>
        pids.every((pid) => !alive(pid)) && !alive(claudePid) ? true : null,
      );
      timings.stopMs = Date.now() - started;
      expect(existsSync(socketPath)).toBe(false);
      const session = await until("asleep", 5000, async () => {
        const found = await snapshotSession(sessionId);
        return found?.state === "asleep" ? found : null;
      });
      expect(session).toMatchObject({
        live: false,
        holder: "none",
        steer: { continue: true, reason: "not_live" },
      });
      let listed = "";
      try {
        listed = execFileSync("pgrep", ["-f", "agent-hub-host"], { encoding: "utf8" });
      } catch {
        // exit 1: no match
      }
      for (const pid of pids) expect(listed.split("\n")).not.toContain(String(pid));
    });
  },
);
