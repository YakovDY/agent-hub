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
 */
import { ProjectsRegisterAccepted, type Session, type SubagentSummary } from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { HubClient } from "./support/hub-client.ts";
import { e2eDir } from "./support/paths.ts";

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
