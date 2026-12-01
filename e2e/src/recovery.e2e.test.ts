/**
 * Harness check for story 7, criteria 2, 5, 7 and 8 (gated: `AGENT_HUB_E2E=1`). It runs the
 * real `claude` (a 45 s Bash wait and one short turn) as stream-json sessions under
 * `<repo>/sandbox/e2e/recovery-a`, hooks only through the harness `--settings` file pointing
 * at the repo's dev shim, and a dev core on a temp home and offset ports.
 *
 * W works (a 45 s Bash wait), I stays idle, P has one short turn and is parked by closing its
 * stdin. The core is
 * killed with `kill -9` and restarted on the same home and ports; then a dev clock jump drives a
 * wake reconcile; then P is resumed with `--resume` under a new PID. The harness streams must
 * hold only the user messages the harness sent.
 */
import { ProjectsRegisterAccepted, type Session } from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, type StreamMessage, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { adminRequest, type EventStream, HubClient } from "./support/hub-client.ts";
import { e2eDir } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
/** R4: statuses right within 5 s of `/api/meta` answering, and of the wake. */
const RECOVER_MS = 5000;
/** Criterion 5: `reconcile(wake)` starts within 1 s of the jump (the wake tick is 1 s). */
const WAKE_START_MS = 1000;
const TURN_MS = 180_000;
/**
 * W's 45 s foreground Bash wait. Claude Code 2.1.333 blocks a standalone `sleep 45` ("use
 * run_in_background"), and a backgrounded wait ends the turn at once, so the wait is not a bare
 * `sleep`; it is allowed by this exact rule only.
 */
const WAIT_COMMAND = `python3 -c 'import time; time.sleep(45)'`;

type Expected = Record<string, (s: Session | undefined) => boolean>;

/** The text of a stream `user` message, or null when it holds only tool results. */
function userText(message: Record<string, unknown>): string | null {
  const content = (message.message as { content?: unknown } | undefined)?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const blocks = content as Array<{ type?: string; text?: string }>;
  if (blocks.length > 0 && blocks.every((block) => block.type === "tool_result")) return null;
  return blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

describe.skipIf(!ENABLED)(
  "recovery after restart and wake (harness, real claude)",
  {
    timeout: 420_000,
  },
  () => {
    let core: DevCore;
    let client: HubClient;
    const streams: EventStream[] = [];
    const sessions: HarnessSession[] = [];
    const dir = ENABLED ? e2eDir("recovery-a") : "";
    let home = "";

    beforeAll(async () => {
      core = await startDevCore();
      home = core.home;
      client = await HubClient.pair(core.baseUrl, core.adminSock);
    });
    afterAll(async () => {
      for (const stream of streams) stream.close();
      await Promise.all(sessions.map((s) => s.close()));
      await core?.dispose();
    });

    it("criteria 2, 5, 7, 8: statuses come back after kill -9 and a wake; a parked session resumes on one row", async () => {
      const registered = await client.command("projects.register", { path: dir });
      expect(registered.status, JSON.stringify(registered.body)).toBe(200);
      const project = ProjectsRegisterAccepted.parse(registered.body).result.project;
      let maxRows = 0;

      /** Polls the snapshot until every expectation holds or `deadline` passes. */
      const settle = async (what: string, deadline: number, expected: Expected) => {
        let last: Session[] = [];
        for (;;) {
          const snap = await client.snapshot();
          last = snap.sessions.filter((s) => s.projectId === project.projectId);
          maxRows = Math.max(maxRows, last.length);
          const byId = new Map(last.map((s) => [s.sessionId, s]));
          if (Object.entries(expected).every(([id, check]) => check(byId.get(id)))) return snap;
          if (Date.now() > deadline) {
            const seen = last.map((s) => `${s.sessionId.slice(0, 8)}:${s.state}/${s.live}`);
            throw new Error(`timed out: ${what} (${seen.join(", ")})`);
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      };

      const settingsPath = writeHarnessSettings(
        hookSettings(home, { allow: [`Bash(${WAIT_COMMAND})`] }),
        "recovery",
      );
      const start = (resume?: string) => {
        const session = HarnessSession.start({
          cwd: dir,
          settingsPath,
          replayUserMessages: true,
          ...(resume === undefined ? {} : { resume }),
        });
        sessions.push(session);
        return session;
      };
      const w = start();
      const i = start();
      const p = start();
      await settle("three live idle sessions", Date.now() + 20_000, {
        [w.sessionId]: (s) => s?.live === true,
        [i.sessionId]: (s) => s?.live === true && s.state === "idle",
        [p.sessionId]: (s) => s?.live === true && s.state === "idle",
      });

      // P gets one short turn first: `--resume` needs a transcript (a session that never had a
      // turn exits with `error_during_execution` on resume, Claude Code 2.1.333).
      p.send("Reply with the single word: ok.");
      await p.waitForResult(TURN_MS);
      await settle("P idle after its turn", Date.now() + 10_000, {
        [p.sessionId]: (s) => s?.live === true && s.state === "idle",
      });

      // Criterion 7, first half: closing stdin parks P: asleep with endReason other (OQ-E01-2).
      await p.close();
      await settle("P parked", Date.now() + 10_000, {
        [p.sessionId]: (s) => s?.live === false && s.state === "asleep" && s.endReason === "other",
      });

      // W works: a 45 s Bash wait keeps it working through the restart and the wake. Its tool
      // must still be running (no tool result yet) when the core is killed.
      w.send(
        `Use the Bash tool to run exactly this command in the foreground: ${WAIT_COMMAND}\n` +
          "Then reply with the single word: done.",
      );
      const toolResults = () =>
        w.messages.filter((m) => m.message.type === "user" && userText(m.message) === null).length;
      await settle("W running its Bash wait", Date.now() + 120_000, {
        [w.sessionId]: (s) =>
          s?.state === "working" && s.activity.tool === "Bash" && toolResults() === 0,
      });
      const before = await client.snapshot();

      // Criterion 2: kill -9 and restart on the same home and ports.
      await core.kill();
      core = await startDevCore({}, { reuse: { home, offset: core.offset } });
      await client.signIn();
      const restored = await settle("statuses after restart", core.upAt + RECOVER_MS, {
        [w.sessionId]: (s) => s?.live === true && s.state === "working",
        [i.sessionId]: (s) => s?.live === true && s.state === "idle",
        [p.sessionId]: (s) => s?.live === false && s.state === "asleep",
      });
      expect(restored.epoch).not.toBe(before.epoch);
      const old = await client.events({ epoch: before.epoch, seq: before.seq });
      streams.push(old);
      expect(await old.waitForControl((f) => f.op === "resync", 2000)).toMatchObject({
        reason: "epoch_changed",
        epoch: restored.epoch,
      });
      old.close();
      const restartLogs = core.logs();
      const finished = restartLogs.findIndex(
        (l) => l.event === "reconcile_finished" && l.trigger === "start",
      );
      expect(finished).toBeGreaterThanOrEqual(0);
      expect(restartLogs.findIndex((l) => l.event === "core_ready")).toBeGreaterThan(finished);

      // Criterion 5: a dev clock jump → reconcile(wake) within 1 s, resync, statuses right.
      const position = await client.snapshot();
      const stream = await client.events({ epoch: position.epoch, seq: position.seq });
      streams.push(stream);
      const jumpAt = Date.now();
      const jump = await adminRequest(core.adminSock, "POST", "/admin/v1/debug/clock-jump", {
        ms: 60_000,
      });
      expect(jump).toEqual({ status: 202, body: {} });
      const resync = await stream.waitForControl(
        (f) => f.op === "resync" && f.reason === "reconcile",
        RECOVER_MS,
      );
      expect(resync.epoch).toBe(position.epoch);
      const logs = core.logs();
      const jumpLogged = logs.find((l) => l.event === "clock_jump_requested");
      const wakeStarted = logs.find((l) => l.event === "reconcile_started" && l.trigger === "wake");
      expect(jumpLogged).toBeDefined();
      expect(wakeStarted).toBeDefined();
      // The jump is seen on the detector's next tick (up to one wake tick), plus timer slack.
      expect(
        Date.parse(String(wakeStarted?.at)) - Date.parse(String(jumpLogged?.at)),
      ).toBeLessThanOrEqual(WAKE_START_MS + 100);
      await settle("statuses after the wake", jumpAt + RECOVER_MS, {
        [w.sessionId]: (s) => s?.live === true && s.state === "working",
        [i.sessionId]: (s) => s?.live === true && s.state === "idle",
        [p.sessionId]: (s) => s?.live === false && s.state === "asleep",
      });

      // Criterion 7, second half: resume P under a new PID: the same row comes back live.
      const resumed = start(p.sessionId);
      expect(resumed.pid).toBeDefined();
      expect(resumed.pid).not.toBe(p.pid);
      await settle("P resumed on its row", Date.now() + 30_000, {
        [p.sessionId]: (s) =>
          s?.live === true &&
          s.pid === resumed.pid &&
          (s.state === "idle" || s.state === "working"),
      });
      expect(maxRows).toBeLessThanOrEqual(3);
      const rows = (await client.snapshot()).sessions.filter(
        (s) => s.projectId === project.projectId,
      );
      expect(rows.map((s) => s.sessionId).sort()).toEqual(
        [w.sessionId, i.sessionId, p.sessionId].sort(),
      );
      // On this CLI, `--resume` in `-p` stream-json mode keeps the session id.
      const init = resumed.messages
        .map((m: StreamMessage) => m.message)
        .find((m) => m.type === "system" && m.subtype === "init");
      if (init) expect(init.session_id).toBe(p.sessionId);

      // W's wait was still running through both checks.
      expect(toolResults()).toBe(0);

      // Criterion 8: every user message in the streams was sent by the harness.
      await w.waitFor((m) => m.type === "result", 120_000);
      for (const session of [w, i, p, resumed]) {
        const messages = session.messages.map((m) => m.message);
        for (const message of messages.filter((m) => m.type === "user")) {
          const text = userText(message);
          if (text === null) continue;
          expect(session.sent, `unexpected user message in ${session.sessionId}`).toContain(text);
        }
        const results = messages.filter((m) => m.type === "result").length;
        expect(results).toBeLessThanOrEqual(session.sent.length);
      }
      expect(w.sent).toHaveLength(1);
      expect(i.sent).toEqual([]);
      expect(p.sent).toHaveLength(1);
      expect(resumed.sent).toEqual([]);
    });
  },
);
