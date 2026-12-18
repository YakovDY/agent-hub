/**
 * Harness check for story 8, criterion 4 (gated: `AGENT_HUB_E2E=1`): discovery and states never
 * depend on the Swttch plugin. Three dev cores run in turn, each with its own temp registry:
 *
 * - `absent`: an empty registry dir;
 * - `failing`: a synthetic 0.39.1 entry for the harness CLI's PID (owner = this test process)
 *   whose control port is closed;
 * - `disabled`: `swttch.enabled: false` with that same kind of entry.
 *
 * In each, the harness session (real `claude`, `sandbox/e2e/swttch-a`) appears within 5 s and
 * one short turn (a Bash `touch`, allowed after 1 s) walks `waiting` → `working` → `idle`. The
 * plugin writes entries only for CLIs it spawns, so a harness session never has a real one.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EventEnvelope, ProjectsRegisterAccepted, type Session } from "@agent-hub/contract";
import { afterAll, describe, expect, it } from "vitest";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { e2eDir } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 180_000;
const APPEAR_MS = 5000;
/**
 * Holder follows the registry scan (file event, else the 3 s rescan); the hook header PID is
 * the CLI's PID. Story criterion 2: within 5 s.
 */
const HOLDER_MS = 5000;

type Mode = "absent" | "failing" | "disabled";

function sessionOf(event: EventEnvelope): Session | null {
  return (event.data as { session?: Session }).session ?? null;
}

async function until<T>(what: string, ms: number, probe: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** A port nothing listens on: bound once, then closed. */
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

describe.skipIf(!ENABLED)("Swttch degrade (harness, real claude)", { timeout: 720_000 }, () => {
  const sessions: HarnessSession[] = [];
  const cores: DevCore[] = [];
  const streams: EventStream[] = [];
  const temp = ENABLED ? mkdtempSync(join(tmpdir(), "ah-swttch-")) : "";
  const dir = ENABLED ? e2eDir("swttch-a") : "";

  afterAll(async () => {
    for (const stream of streams) stream.close();
    await Promise.all(sessions.map((s) => s.close()));
    for (const core of cores) await core.dispose();
    if (ENABLED) {
      rmSync(temp, { recursive: true, force: true });
      for (const mode of ["absent", "failing", "disabled"]) {
        rmSync(join(dir, `swttch-made-${mode}.txt`), { force: true });
      }
    }
  });

  async function runMode(mode: Mode): Promise<void> {
    const registryDir = join(temp, mode);
    mkdirSync(registryDir);
    const core = await startDevCore({
      swttch: { enabled: mode !== "disabled", registryDir },
    });
    cores.push(core);
    const client = await HubClient.pair(core.baseUrl, core.adminSock);
    const registered = await client.command("projects.register", { path: dir });
    expect(registered.status, JSON.stringify(registered.body)).toBe(200);
    const project = ProjectsRegisterAccepted.parse(registered.body).result.project;
    const start = await client.snapshot();
    const events = await client.events({ epoch: start.epoch, seq: start.seq });
    streams.push(events);

    const settingsPath = writeHarnessSettings(hookSettings(core.home), `swttch-${mode}`);
    const startedAt = Date.now();
    const session = HarnessSession.start({
      cwd: dir,
      settingsPath,
      onPermission: () => ({ behavior: "allow", delayMs: 1000 }),
    });
    sessions.push(session);
    const sid = session.sessionId;
    const ofSession = (e: EventEnvelope) => sessionOf(e)?.sessionId === sid;
    if (mode !== "absent") {
      const pid = session.pid;
      if (pid === undefined) throw new Error("harness did not start");
      writeFileSync(
        join(registryDir, `${pid}.json`),
        JSON.stringify({
          pid,
          sessionId: sid,
          workingDir: dir,
          startedAt: Date.now(),
          owner: { pid: process.pid, argv1: "<argv1>" },
          control: { port: await closedPort(), token: `AHTOKEN${randomUUID()}` },
        }),
      );
    }

    const added = await events.waitFor(
      (e) => e.type === "session.added" && ofSession(e),
      APPEAR_MS,
    );
    expect(Date.now() - startedAt, `${mode}: appeared`).toBeLessThanOrEqual(APPEAR_MS);
    expect(sessionOf(added)).toMatchObject({ projectId: project.projectId, live: true });

    const expectedHolder = mode === "failing" ? "plugin" : "none";
    await until(`${mode}: health and holder`, HOLDER_MS, async () => {
      const snap = await client.snapshot();
      const s = snap.sessions.find((x) => x.sessionId === sid);
      return snap.health.swttch === mode && s?.holder === expectedHolder ? true : null;
    });
    if (mode !== "absent") {
      expect(
        events.events.some(
          (e) =>
            e.type === "health.updated" &&
            (e.data as { health?: { swttch?: string } }).health?.swttch === mode,
        ),
        `${mode}: health.updated`,
      ).toBe(true);
    }

    // One short turn: a Bash call that asks (allowed after 1 s), then idle.
    const from = events.events.length;
    session.send(
      [
        `Use the Bash tool to run exactly: touch swttch-made-${mode}.txt`,
        "Then reply with the single word: done.",
      ].join("\n"),
    );
    await session.waitForResult(TURN_MS);
    const states = () =>
      events.events
        .slice(from)
        .filter((e) => e.type === "session.updated" && ofSession(e))
        .map((e) => sessionOf(e) as Session);
    // An idle update may still arrive before the turn starts: wait for the one after the work.
    await until(`${mode}: idle after the turn`, 20_000, async () => {
      const last = states().at(-1);
      return last?.state === "idle" && states().some((s) => s.state === "working") ? true : null;
    });
    const walk = states();
    const waitingAt = walk.findIndex(
      (s) => s.state === "waiting" && s.waitingFor === "permission_prompt",
    );
    const seen = JSON.stringify(walk.map((s) => `${s.state}/${s.waitingFor ?? ""}`));
    expect(waitingAt, `${mode}: waiting in ${seen}`).toBeGreaterThanOrEqual(0);
    const workingAt = walk.findIndex((s, i) => i > waitingAt && s.state === "working");
    expect(workingAt, `${mode}: working after waiting in ${seen}`).toBeGreaterThan(waitingAt);
    const idleAt = walk.findIndex((s, i) => i > workingAt && s.state === "idle");
    expect(idleAt, `${mode}: idle after working in ${seen}`).toBeGreaterThan(workingAt);
    expect((await client.snapshot()).health.swttch).toBe(mode);

    await session.close();
    events.close();
    expect(await core.stop()).toBe(0);
  }

  it("absent: an empty registry dir", async () => {
    await runMode("absent");
  });

  it("failing: an entry whose control port is closed", async () => {
    await runMode("failing");
  });

  it("disabled: swttch.enabled false", async () => {
    await runMode("disabled");
  });
});
