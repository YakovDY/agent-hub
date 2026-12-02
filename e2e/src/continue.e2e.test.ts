/**
 * Harness check for E02 story 4, criteria 1, 3 and 6 (gated: `AGENT_HUB_E2E=1`, run with
 * `--no-file-parallelism`). A dev core on a `/tmp` home launches a real `claude` (haiku,
 * harmless prompts) in `<repo>/sandbox/e2e/proj-continue`, whose `.claude/settings.local.json`
 * holds the dev-shim hooks and `model: haiku` (a continue passes no model, so the project
 * settings keep the resumed CLI on haiku). The session is stopped, refused a message while
 * asleep, continued with a question about the first turn, and then resumed a second time by a
 * terminal-style `claude -p --resume` (the harness): the hub flags `second_writer` and stops
 * neither process; the warning clears once that process exits. Every host and CLI it started
 * is stopped. At most four short turns.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CommandRejected,
  ConversationPage,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  type Session,
  SessionsContinueAccepted,
  SessionsLaunchAccepted,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir, SANDBOX_ROOT } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 120_000;
const POLL_MS = 2000;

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
  "continue a session from history (real claude, haiku)",
  { timeout: 900_000 },
  () => {
    let core: DevCore | undefined;
    let client: HubClient;
    let events: EventStream;
    let projectId: string;
    let project: string;
    let sessionId = "";
    let harness: HarnessSession | undefined;
    const timings: Record<string, number> = {};

    function sessionEvent(predicate: (session: Session) => boolean, from = 0) {
      return (event: EventEnvelope) => {
        if (event.seq <= from) return false;
        if (event.type !== "session.added" && event.type !== "session.updated") return false;
        const session = (event.data as { session: Session }).session;
        return session.sessionId === sessionId && predicate(session);
      };
    }

    function lastSeq(): number {
      return events.events.at(-1)?.seq ?? 0;
    }

    function receivedAt(event: EventEnvelope): number {
      return events.receivedAt[events.events.indexOf(event)] ?? Date.now();
    }

    async function snapshotSession(): Promise<Session | undefined> {
      return (await client.snapshot()).sessions.find((s) => s.sessionId === sessionId);
    }

    async function assistantTexts(): Promise<string[]> {
      const answer = await client.http(
        "GET",
        `/api/v1/sessions/${sessionId}/conversation?limit=500`,
      );
      if (answer.status !== 200) return [];
      return ConversationPage.parse(answer.body)
        .items.filter((item) => item.kind === "assistant_text")
        .map((item) => item.text ?? "");
    }

    function hostPids(): number[] {
      return (core?.logs() ?? []).flatMap((line) =>
        line.event === "host_spawned" && typeof line.hostPid === "number" ? [line.hostPid] : [],
      );
    }

    /** The core's receive time of a hook of this session (dev cores log it), after `since`. */
    function hookReceivedAt(hook: string, since: number): number | null {
      for (const line of core?.logs() ?? []) {
        if (
          line.event === "hook_received" &&
          line.hook === hook &&
          line.sessionId === sessionId &&
          typeof line.receivedAt === "number" &&
          line.receivedAt >= since
        ) {
          return line.receivedAt;
        }
      }
      return null;
    }

    function hostLogEvents(): string[] {
      const dir = join(core?.home as string, "logs");
      return readdirSync(dir)
        .filter((name) => name.startsWith(`host-${sessionId}-`))
        .flatMap((name) => readFileSync(join(dir, name), "utf8").split("\n"))
        .filter((line) => line.length > 0)
        .map((line) => String((JSON.parse(line) as { event?: unknown }).event));
    }

    beforeAll(async () => {
      project = e2eDir("proj-continue");
      writeFileSync(
        join(project, "CLAUDE.md"),
        "# proj-continue (agent-hub e2e sandbox)\n\nAnswer briefly.\n",
      );
      // A /tmp home: host socket paths stay under 103 bytes.
      const home = mkdtempSync("/tmp/ah-e2e-");
      mkdirSync(join(project, ".claude"), { recursive: true });
      writeFileSync(
        join(project, ".claude", "settings.local.json"),
        `${JSON.stringify({ ...hookSettings(home), model: "haiku" }, null, 2)}\n`,
      );
      core = await startDevCore(
        { claudeBin: claudeBin(), pollIdleMs: POLL_MS, pollBusyMs: POLL_MS },
        { home },
      );
      client = await HubClient.pair(core.baseUrl, core.adminSock);
      const registered = await client.command("projects.register", { path: project });
      projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
      events = await client.events();
    });

    afterAll(async () => {
      await harness?.close(3000).catch(() => null);
      harness?.kill();
      if (sessionId !== "") {
        const session = await snapshotSession().catch(() => undefined);
        if (session?.holder === "host") {
          await client.command("sessions.stop", { sessionId }).catch(() => {});
        }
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
      writeFileSync(
        join(SANDBOX_ROOT, "e2e", "continue-timings.json"),
        `${JSON.stringify(timings, null, 2)}\n`,
      );
    });

    it("continues a stopped hub session in a new host: same id, holder host, origin hub, it remembers (criteria 1, 3)", async () => {
      const launched = await client.command("sessions.launch", {
        projectId,
        prompt: "Remember the word KIWI. Reply only OK.",
        title: "E2E continue",
        permissionMode: "default",
        model: "haiku",
      });
      expect(launched.status).toBe(200);
      sessionId = SessionsLaunchAccepted.parse(launched.body).result.sessionId;
      await until("first turn idle", TURN_MS, async () =>
        (await snapshotSession())?.state === "idle" ? true : null,
      );
      const firstHost = hostPids()[0] as number;

      const stopped = await client.command("sessions.stop", { sessionId });
      expect(stopped.status).toBe(200);
      await until("asleep", 30_000, async () => {
        const session = await snapshotSession();
        return session && !session.live && session.holder === "none" && !alive(firstHost)
          ? true
          : null;
      });
      const asleep = await snapshotSession();
      expect(asleep?.steer).toMatchObject({ message: false, continue: true, reason: "not_live" });

      // A message to an asleep session is refused; only Continue starts it again.
      const message = await client.command("sessions.sendMessage", { sessionId, text: "Hello?" });
      expect(message.status).toBe(409);
      expect(CommandRejected.parse(message.body).error.code).toBe("session_not_live");

      const started = Date.now();
      const answer = await client.command("sessions.continue", {
        sessionId,
        text: "Which word did I ask you to remember? Reply with only that word.",
      });
      timings.continueAcceptMs = Date.now() - started;
      expect(answer.status).toBe(200);
      const result = SessionsContinueAccepted.parse(answer.body).result;
      expect(result.sessionId).toBe(sessionId);
      expect(result.session).toMatchObject({
        sessionId,
        holder: "host",
        origin: "hub",
        live: true,
        title: "E2E continue",
        warning: null,
      });
      expect(hostPids()).toHaveLength(2);
      expect(hostLogEvents()).toContain("host_started");

      await until("continued turn idle", TURN_MS, async () =>
        (await snapshotSession())?.state === "idle" ? true : null,
      );
      const texts = await until("the reply", 30_000, async () => {
        const read = await assistantTexts();
        return read.length >= 2 ? read : null;
      });
      expect((texts.at(-1) ?? "").toUpperCase()).toContain("KIWI");
      expect(await snapshotSession()).toMatchObject({ holder: "host", origin: "hub" });
    });

    it("flags a terminal resume as second_writer, stops neither process, and clears when it exits (criterion 6)", async () => {
      expect(sessionId).not.toBe("");
      const hostPid = hostPids().at(-1) as number;
      const hostClaudePid = (await snapshotSession())?.pid ?? null;
      const from = lastSeq();
      const spawnedAt = Date.now();
      harness = HarnessSession.start({
        cwd: project,
        // No extra hooks: the project's own settings fire for this process too.
        settingsPath: writeHarnessSettings({}, "continue-second-writer"),
        resume: sessionId,
        extraArgs: ["--model", "haiku"],
      });
      harness.send("Reply only OK.");

      const flagged = await events.waitFor(
        sessionEvent((session) => session.warning === "second_writer", from),
        60_000,
      );
      const flaggedAt = receivedAt(flagged);
      const hookAt = hookReceivedAt("SessionStart", spawnedAt);
      timings.secondWriterAfterSpawnMs = flaggedAt - spawnedAt;
      // Criterion 6: within 5 s of its SessionStart; without the hook's log line, from the spawn
      // (stricter: SessionStart follows the spawn).
      if (hookAt !== null) {
        timings.secondWriterAfterSessionStartMs = flaggedAt - hookAt;
        expect(flaggedAt - hookAt).toBeLessThan(5000);
      } else {
        expect(flaggedAt - spawnedAt).toBeLessThan(5000);
      }
      const session = (flagged.data as { session: Session }).session;
      expect(session).toMatchObject({ holder: "host", live: true });
      // The session's PID stays the host's CLI; both processes keep running.
      if (hostClaudePid !== null) expect(session.pid).toBe(hostClaudePid);
      expect(alive(hostPid)).toBe(true);
      expect(harness.running).toBe(true);

      await harness.waitForResult(TURN_MS).catch(() => null);
      expect(alive(hostPid)).toBe(true);

      // Still flagged while the terminal process runs: the clear below must come from its exit.
      expect(harness.running).toBe(true);
      expect(await snapshotSession()).toMatchObject({ warning: "second_writer", holder: "host" });

      const closedFrom = lastSeq();
      const closingAt = Date.now();
      await harness.close(10_000);
      const cleared = await events.waitFor(
        sessionEvent((s) => s.warning === null, closedFrom),
        POLL_MS + 10_000,
      );
      timings.clearedAfterExitMs = receivedAt(cleared) - closingAt;
      expect((cleared.data as { session: Session }).session).toMatchObject({
        holder: "host",
        live: true,
      });
      expect(alive(hostPid)).toBe(true);

      const stopped = await client.command("sessions.stop", { sessionId });
      expect(stopped.status).toBe(200);
      await until("host gone", 30_000, () => (alive(hostPid) ? null : true));
    });
  },
);
