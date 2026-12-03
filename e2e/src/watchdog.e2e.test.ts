/**
 * Harness check for E04 story 2 (gated: `AGENT_HUB_E2E=1`): silence is flagged and long CPU work
 * is left alone. The real `claude` (haiku, one short turn each) runs as a stream-json session under
 * `<repo>/sandbox/e2e/watchdog-a|b`, hooks only through the harness `--settings` file pointing at
 * the repo's dev shim and a dev core on a temp home and offset ports, with thresholds lowered by
 * config only (`watchdogSilentMs 15000`, `watchdogAskMs 20000`, `watchdogFlagMs 30000`,
 * `watchdogLongRunningMs 40000`).
 *
 * A: a foreground subagent runs a 60 s `python3 time.sleep` (no CPU; a bare `sleep` is auto-backgrounded by Claude Code): `silent` at about 15 s, `flagged_stuck`
 * (`tool_no_cpu`, Bash) at most 40 s after its last sign of life, then it finishes.
 * B: a foreground subagent runs a 60 s CPU-busy command: never `silent`, `inTool.cpuActive` true,
 * `longRunning` from 40 s, and no flag.
 *
 * C (story 4.3): a hub-launched agent (E02 `sessions.launch` on `<repo>/sandbox/e2e/watchdog-c`)
 * starts a background subagent that waits 45 s, echoes (three separate Bash calls), and waits 60 s
 * more, with
 * `watchdogAutoAsk true`, `watchdogAskDailyCap 1`: one automatic ask (origin auto, channel host)
 * and `status_asked` in episode 1, `cleared` after the echo, `ask_skipped daily_cap` then
 * `flagged_stuck` in episode 2, then a manual `subagents.askStatus` is accepted.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Database } from "node:sqlite";
import {
  ProjectsRegisterAccepted,
  type Session,
  SessionsLaunchAccepted,
  type SubagentSummary,
  SubagentsAskStatusAccepted,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 240_000;
/** The flag comes at most this long after the subagent's last sign of life (flag 30 s + a tick). */
const FLAG_BAND_MS = 40_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const subagentsOf = (snapshot: { subagents: SubagentSummary[] }, sessionId: string) =>
  snapshot.subagents.filter((s) => s.sessionId === sessionId);

describe.skipIf(!ENABLED)("subagent watchdog (harness, real claude)", { timeout: 480_000 }, () => {
  let core: DevCore;
  let client: HubClient;
  let session: HarnessSession | undefined;

  beforeAll(async () => {
    core = await startDevCore({
      watchdogSilentMs: 15_000,
      watchdogAskMs: 20_000,
      watchdogFlagMs: 30_000,
      watchdogLongRunningMs: 40_000,
    });
    client = await HubClient.pair(core.baseUrl, core.adminSock);
  });
  afterAll(async () => {
    await session?.close();
    await core?.dispose();
  });

  async function run(dir: string, name: string, prompt: string): Promise<HarnessSession> {
    const registered = await client.command("projects.register", { path: dir });
    expect(registered.status, JSON.stringify(registered.body)).toBe(200);
    ProjectsRegisterAccepted.parse(registered.body);
    const settingsPath = writeHarnessSettings(hookSettings(core.home), name);
    const started = HarnessSession.start({
      cwd: dir,
      settingsPath,
      extraArgs: ["--model", "haiku", "--allowedTools", "Bash", "Agent"],
      onPermission: () => ({ behavior: "allow" }),
    });
    session = started;
    started.send(prompt);
    return started;
  }

  type Observation = {
    sub: SubagentSummary;
    counts: Session["subagentCounts"] | null;
    at: number;
  };

  /**
   * Polls the snapshot every 500 ms until the subagent finishes; returns each observation with the
   * session's `subagentCounts` and its time.
   */
  async function watch(sessionId: string): Promise<Observation[]> {
    const seen: Observation[] = [];
    const deadline = Date.now() + TURN_MS;
    while (Date.now() < deadline) {
      const snapshot = await client.snapshot();
      const sub = subagentsOf(snapshot, sessionId)[0];
      if (sub) {
        const counts = snapshot.sessions.find((s) => s.sessionId === sessionId)?.subagentCounts;
        seen.push({ sub: structuredClone(sub), counts: counts ?? null, at: Date.now() });
        if (sub.state === "finished") return seen;
      }
      await sleep(500);
    }
    throw new Error("timed out: the subagent did not finish");
  }

  it("A: a silent tool wait is silent at 15 s and flagged_stuck within 40 s of its last sign, then finishes", async () => {
    const dir = e2eDir("watchdog-a");
    const started = await run(
      dir,
      "watchdog-a",
      "Use the Agent tool exactly once, with subagent_type general-purpose, in the foreground, " +
        "to run this Bash command and nothing else (it waits without CPU; Claude Code turns a bare " +
        "`sleep` into a background task, so the wait is a python call): " +
        '`python3 -c "import time; time.sleep(60)"`. Then reply with the word: done.',
    );
    const observed = await watch(started.sessionId);
    const seen = observed.map((o) => o.sub);
    const silent = seen.find((s) => s.state === "silent");
    const flaggedObs = observed.find((o) => o.sub.state === "flagged_stuck");
    const flagged = flaggedObs?.sub;
    expect(silent, "was silent").toBeDefined();
    expect(flagged, "was flagged").toBeDefined();
    expect(flagged?.episode?.flagReason).toBe("tool_no_cpu");
    expect(flagged?.inTool?.name).toBe("Bash");
    const lastSign = Date.parse(flagged?.lastSignAt ?? "");
    const flaggedAt = Date.parse(flagged?.episode?.flaggedAt ?? "");
    expect(flaggedAt - lastSign).toBeGreaterThanOrEqual(30_000);
    expect(flaggedAt - lastSign).toBeLessThanOrEqual(FLAG_BAND_MS);
    expect(Date.parse(silent?.silentSince ?? "")).toBe(lastSign);
    // The session row shows the flag at the moment the subagent is first seen flagged.
    expect(flaggedObs?.counts?.flagged ?? 0).toBeGreaterThanOrEqual(1);
    expect(seen.at(-1)?.state).toBe("finished");
    await started.waitForResult(TURN_MS);
  });

  it("B: a CPU-busy tool is never silent, cpuActive is true, longRunning from 40 s, no flag", async () => {
    const dir = e2eDir("watchdog-b");
    const started = await run(
      dir,
      "watchdog-b",
      "Use the Agent tool exactly once, with subagent_type general-purpose, in the foreground, " +
        "to run this Bash command and nothing else: " +
        "`python3 -c \"import time; e=time.time()+60; exec('while time.time()<e: pass')\"`. " +
        "Then reply with the word: done.",
    );
    const observed = await watch(started.sessionId);
    const seen = observed.map((o) => o.sub);
    expect(seen.some((s) => s.state === "silent" || s.state === "flagged_stuck")).toBe(false);
    expect(seen.some((s) => s.inTool?.cpuActive === true)).toBe(true);
    const first = observed.find((o) => o.sub.longRunning);
    expect(first, "longRunning turned true").toBeDefined();
    const opened = Date.parse(first?.sub.inTool?.since ?? "");
    // Not before 40 s of the tool (1 s of tolerance), and false on every observation before it.
    expect((first?.at ?? 0) - opened).toBeGreaterThanOrEqual(39_000);
    for (const o of observed) if (o.at < (first?.at ?? 0)) expect(o.sub.longRunning).toBe(false);
    await started.waitForResult(TURN_MS);
  });
});

describe.skipIf(!ENABLED)(
  "status ask of a silent background subagent (hub-launched agent, real claude)",
  { timeout: 600_000 },
  () => {
    let core: DevCore | undefined;
    let client: HubClient;
    let sessionId = "";
    let projectId = "";
    /** Three separate Bash calls, so the echo is a sign of life that ends episode 1. */
    const STEPS = [
      '`python3 -c "import time; time.sleep(45)"`',
      "`echo x`",
      '`python3 -c "import time; time.sleep(60)"`',
    ];

    const rows = (db: Database, kind?: string) =>
      db
        .prepare(
          `SELECT kind, episode_id, reason, from_state, to_state, detail_json, at FROM watchdog_events
           WHERE session_id = ? ${kind ? "AND kind = ?" : ""} ORDER BY at, rowid`,
        )
        .all(...(kind ? [sessionId, kind] : [sessionId])) as Array<{
        kind: string;
        episode_id: string | null;
        reason: string | null;
        from_state: string | null;
        to_state: string | null;
        detail_json: string | null;
        at: number;
      }>;
    const logRows = (kind?: string) => {
      const db = new Database(join(core?.home as string, "hub.db"), { readOnly: true });
      try {
        return rows(db, kind);
      } finally {
        db.close();
      }
    };

    /** The parent's state changes, polled once a second (time since the test started). */
    const timeline: string[] = [];
    let timelineTimer: NodeJS.Timeout | undefined;
    const startedAt = Date.now();
    function trackTimeline() {
      timelineTimer = setInterval(() => {
        void client
          .snapshot()
          .then((snapshot) => {
            const session = snapshot.sessions.find((s) => s.sessionId === sessionId);
            if (!session) return;
            const text = `${session.state}${session.waitingFor ? `/${session.waitingFor}` : ""}`;
            if (timeline.at(-1)?.split(" ")[1] !== text) {
              timeline.push(`${Math.round((Date.now() - startedAt) / 1000)}s ${text}`);
            }
          })
          .catch(() => {});
      }, 1000);
    }

    /** What the watchdog and the session looked like when a wait ran out (codes only). */
    async function diagnose(): Promise<string> {
      const snapshot = await client.snapshot().catch(() => null);
      const session = snapshot?.sessions.find((s) => s.sessionId === sessionId);
      return JSON.stringify({
        timeline,
        session: session && { state: session.state, steer: session.steer },
        subagents: snapshot?.subagents.map((s) => ({
          state: s.state,
          shape: s.shape,
          ask: s.ask,
          episode: s.episode,
          lastSignAt: s.lastSignAt,
        })),
        log: logRows().map(
          (r) => `${r.kind}:${r.reason ?? ""}:${r.from_state ?? ""}>${r.to_state ?? ""}`,
        ),
      });
    }

    async function until<T>(what: string, ms: number, check: () => Promise<T | null> | T | null) {
      const deadline = Date.now() + ms;
      for (;;) {
        const value = await check();
        if (value !== null) return value;
        if (Date.now() > deadline) throw new Error(`timed out: ${what} ${await diagnose()}`);
        await sleep(500);
      }
    }

    beforeAll(async () => {
      const project = e2eDir("watchdog-c");
      // A /tmp home: host socket paths stay under 103 bytes.
      const home = mkdtempSync("/tmp/ah-e2e-");
      mkdirSync(join(project, ".claude"), { recursive: true });
      writeFileSync(
        join(project, ".claude", "settings.local.json"),
        `${JSON.stringify(hookSettings(home, { allow: ["Bash", "Agent"] }), null, 2)}\n`,
      );
      core = await startDevCore(
        {
          claudeBin: claudeBin(),
          watchdogSilentMs: 15_000,
          watchdogAskMs: 20_000,
          watchdogFlagMs: 30_000,
          watchdogLongRunningMs: 40_000,
          watchdogAutoAsk: true,
          watchdogAskDailyCap: 1,
        },
        { home },
      );
      client = await HubClient.pair(core.baseUrl, core.adminSock);
      const registered = await client.command("projects.register", { path: project });
      projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
    });
    afterAll(async () => {
      clearInterval(timelineTimer);
      if (sessionId) await client?.command("sessions.stop", { sessionId }).catch(() => {});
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
      await core?.dispose();
    });

    it("C: one automatic ask in episode 1, daily_cap in episode 2, then a manual ask is accepted", async () => {
      const launched = await client.command("sessions.launch", {
        projectId,
        title: "E2E ask",
        model: "haiku",
        prompt:
          "Use the Agent tool exactly once, with subagent_type general-purpose and " +
          "run_in_background true. The subagent must make exactly three separate Bash tool calls, " +
          `one after the other, and nothing else: ${STEPS.join(", then ")}. ` +
          "Then end your own turn with the single word: started.",
      });
      expect(launched.status, JSON.stringify(launched.body)).toBe(200);
      sessionId = SessionsLaunchAccepted.parse(launched.body).result.sessionId;
      trackTimeline();

      // Episode 1: the ask goes at about 20 s of silence, the echo ends the episode.
      const asked = await until("an ask_sent row", 180_000, () => {
        const [row] = logRows("ask_sent");
        return row ?? null;
      });
      expect(JSON.parse(asked.detail_json ?? "{}")).toEqual({ origin: "auto", channel: "host" });
      expect(asked.from_state).toBe("silent");
      expect(asked.to_state).toBe("status_asked");
      const episode1 = asked.episode_id;
      // The 45 s wait outlasts the flag (30 s): episode 1 ends flagged, after the ask.
      await until("the flag of episode 1", 120_000, () =>
        logRows("flagged").some((r) => r.episode_id === episode1) ? true : null,
      );
      await until("cleared after the echo", 120_000, () =>
        logRows("cleared").some((r) => r.episode_id === episode1) ? true : null,
      );
      // Episode 2: the cap is used up, so the ask is skipped and the flag comes.
      const skipped = await until("ask_skipped daily_cap", 120_000, () => {
        const [row] = logRows("ask_skipped");
        return row ?? null;
      });
      expect(skipped.reason).toBe("daily_cap");
      expect(skipped.episode_id).not.toBe(episode1);
      const flagged = await until("a flag in episode 2", 120_000, async () => {
        const sub = (await client.snapshot()).subagents.find((s) => s.sessionId === sessionId);
        return sub?.state === "flagged_stuck" ? sub : null;
      });
      expect(flagged.episode?.askSkipped).toBe("daily_cap");
      expect(logRows("ask_sent")).toHaveLength(1);
      // A manual ask is not capped and is accepted.
      const manual = await client.command("subagents.askStatus", {
        sessionId,
        agentId: flagged.agentId,
      });
      expect(manual.status, JSON.stringify(manual.body)).toBe(200);
      expect(SubagentsAskStatusAccepted.parse(manual.body).result).toMatchObject({
        delivery: "host",
      });
      const sent = logRows("ask_sent");
      expect(sent).toHaveLength(2);
      expect(JSON.parse(sent[1]?.detail_json ?? "{}")).toEqual({
        origin: "manual",
        channel: "host",
      });
      // The ask text is in no store row.
      const db = new Database(join(core?.home as string, "hub.db"), { readOnly: true });
      try {
        const dump = JSON.stringify([
          db.prepare("SELECT * FROM watchdog_events").all(),
          db.prepare("SELECT * FROM metric_events").all(),
        ]);
        expect(dump).not.toContain("status check");
      } finally {
        db.close();
      }
    });
  },
);
