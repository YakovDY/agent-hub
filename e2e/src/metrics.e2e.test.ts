/**
 * Harness check for story 10, criterion 8 (gated: `AGENT_HUB_E2E=1`). One real `claude` turn
 * (a Bash call that asks permission, allowed after 2 s) in `sandbox/e2e/metrics-a`, a dev core on
 * a temp home and offset ports, a paired client with an open event stream. After the first load
 * sample, the weekly read shows `hook:*` and `poll` freshness rows, the wait episode, load
 * samples and the start reconcile; no metric row or log line holds the prompt text.
 */
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { Database } from "node:sqlite";
import { WeeklyMetrics } from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { e2eDir } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 180_000;
/** The sampler writes its first row 60 s after the core is up. */
const FIRST_SAMPLE_MS = 65_000;

async function until(what: string, ms: number, check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

describe.skipIf(!ENABLED)("metrics (harness, real claude)", { timeout: 420_000 }, () => {
  let core: DevCore;
  let client: HubClient;
  let stream: EventStream | undefined;
  const sessions: HarnessSession[] = [];
  const dir = ENABLED ? e2eDir("metrics-a") : "";
  const made = join(dir, "metrics-made.txt");

  beforeAll(async () => {
    core = await startDevCore();
    client = await HubClient.pair(core.baseUrl, core.adminSock);
  });
  afterAll(async () => {
    stream?.close();
    await Promise.all(sessions.map((s) => s.close()));
    await core?.dispose();
    if (ENABLED) rmSync(made, { force: true });
  });

  it("criterion 8: freshness for hook:* and poll, one wait, load samples, the start reconcile", async () => {
    const marker = `AHMARK${randomUUID().replaceAll("-", "")}`;
    rmSync(made, { force: true });
    const registered = await client.command("projects.register", { path: dir });
    expect(registered.status, JSON.stringify(registered.body)).toBe(200);
    const start = await client.snapshot();
    stream = await client.events({ epoch: start.epoch, seq: start.seq });

    const settingsPath = writeHarnessSettings(hookSettings(core.home), "metrics");
    const session = HarnessSession.start({
      cwd: dir,
      settingsPath,
      onPermission: () => ({ behavior: "allow", delayMs: 2000 }),
    });
    sessions.push(session);
    session.send(
      [
        `Note ${marker} (ignore this note).`,
        "Use the Bash tool to run exactly: touch metrics-made.txt",
        "Then reply with the single word: done.",
      ].join("\n"),
    );
    await session.waitForResult(TURN_MS);
    expect(session.prompts.map((p) => p.toolName)).toContain("Bash");

    // Wait for the first load sample (and at least one poll after the turn).
    const wait = Math.max(0, core.upAt + FIRST_SAMPLE_MS - Date.now());
    await new Promise((resolve) => setTimeout(resolve, wait));
    let weekly: WeeklyMetrics | null = null;
    await until("weekly read with every part", 60_000, async () => {
      const answer = await client.http("GET", "/api/v1/metrics/weekly");
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      weekly = WeeklyMetrics.parse(answer.body);
      return (
        weekly.freshness.some((row) => row.source.startsWith("hook:")) &&
        weekly.freshness.some((row) => row.source === "poll") &&
        weekly.waits.count >= 1 &&
        weekly.load.hourly.length >= 1
      );
    });
    const read = weekly as unknown as WeeklyMetrics;
    expect(read.freshness.some((row) => row.source.startsWith("hook:"))).toBe(true);
    expect(read.freshness.some((row) => row.source === "poll")).toBe(true);
    expect(read.waits.count).toBeGreaterThanOrEqual(1);
    expect(read.waits.byWaitingFor.map((row) => row.waitingFor)).toContain("permission_prompt");
    expect(read.load.hourly.length).toBeGreaterThanOrEqual(1);
    expect(read.reconciles.some((row) => row.trigger === "start")).toBe(true);
    // The permission prompt was answered after 2 s: the episode lasted about that long.
    const median = read.waits.byWaitingFor.find((r) => r.waitingFor === "permission_prompt");
    expect(median?.medianMs ?? 0).toBeGreaterThanOrEqual(1500);

    // No content in the metric tables or the log.
    await session.close();
    expect(await core.stop()).toBe(0);
    const db = new Database(join(core.home, "hub.db"), { readOnly: true });
    try {
      const dump = JSON.stringify([
        db.prepare("SELECT * FROM metric_events").all(),
        db.prepare("SELECT * FROM freshness_hourly").all(),
        db.prepare("SELECT * FROM load_samples").all(),
      ]);
      expect(dump).not.toContain(marker);
      expect(dump).not.toContain("metrics-made");
    } finally {
      db.close();
    }
    expect(core.stderr()).not.toContain(marker);
    expect(core.stderr()).not.toContain("metrics-made");
  });
});
