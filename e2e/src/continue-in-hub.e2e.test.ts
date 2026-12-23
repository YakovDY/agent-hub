/**
 * FB-7 part 2 harness check (gated: `AGENT_HUB_E2E=1`, run with `--no-file-parallelism`):
 * "Continue in hub" takes a PhpStorm-held session over through Swttch's `release`.
 *
 * A dev core runs with a temp registry dir. A real `claude -p` harness session (haiku) stands in
 * for PhpStorm's CLI and has a plugin entry for its PID, owned by a test-run fake Swttch 0.39.4
 * backend whose route answers `capabilities` (the pinned list), `activity` and `release`
 * (SIGTERM the harness CLI, wait for its exit, remove its entry, 200 — what Swttch does).
 *
 * Refusal: `activity` running -> `sessions.continue {takeOver:true}` is `channel_busy`
 * (`turn_running`), the CLI is untouched, no `release` call, no hub host. Success: `activity`
 * idle -> accepted; the session is held by the hub's host (same id), the host's own registry
 * entry is present (part 1), exactly one process runs the session, and no `second_writer`
 * warning ever shows. Nothing is written outside temp dirs and the sandbox; every process stops.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CommandRejected,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  type Session,
  SessionsContinueAccepted,
} from "@agent-hub/contract";
import { SWTTCH_PINNED_ACTIONS } from "@agent-hub/session-host/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir } from "./support/paths.ts";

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

/** Process ids whose args name the session id (the CLI), as `ps` lists them. */
function processesOf(sessionId: string): number[] {
  const out = execFileSync("ps", ["-axo", "pid=,args="], { encoding: "utf8" });
  return out
    .split("\n")
    .filter((line) => line.includes(sessionId) && !line.includes("ps -axo"))
    .map((line) => Number.parseInt(line.trim(), 10));
}

describe.skipIf(!ENABLED)(
  "Continue in hub: take-over through Swttch release (real claude, haiku)",
  { timeout: 600_000 },
  () => {
    let core: DevCore | undefined;
    let client: HubClient;
    let events: EventStream;
    let project: string;
    let sessionId = "";
    let harness: HarnessSession | undefined;
    let fake: Server | undefined;
    let tmp = "";
    let registryDir = "";
    let harnessEntryPath = "";
    let activity: "idle" | "running" = "idle";
    const routeCalls: string[] = [];
    const fakeToken = `AHTOKEN${randomUUID()}`;

    function hostPids(): number[] {
      return (core?.logs() ?? []).flatMap((line) =>
        line.event === "host_spawned" && typeof line.hostPid === "number" ? [line.hostPid] : [],
      );
    }

    async function snapshotSession(): Promise<Session | undefined> {
      return (await client.snapshot()).sessions.find((s) => s.sessionId === sessionId);
    }

    function hostEntryExists(): boolean {
      return readdirSync(registryDir).some((name) => {
        if (!name.endsWith(".json")) return false;
        try {
          const entry = JSON.parse(readFileSync(join(registryDir, name), "utf8")) as {
            owner?: { argv1?: string };
          };
          return entry.owner?.argv1?.startsWith("agent-hub-host ") === true;
        } catch {
          return false;
        }
      });
    }

    beforeAll(async () => {
      project = e2eDir("proj-continue-in-hub");
      writeFileSync(
        join(project, "CLAUDE.md"),
        "# proj-continue-in-hub (agent-hub e2e sandbox)\n\nAnswer briefly.\n",
      );
      tmp = mkdtempSync(join(tmpdir(), "ah-takeover-"));
      registryDir = join(tmp, "cli-registry");
      mkdirSync(registryDir);
      const home = mkdtempSync("/tmp/ah-e2e-");
      mkdirSync(join(project, ".claude"), { recursive: true });
      writeFileSync(
        join(project, ".claude", "settings.local.json"),
        `${JSON.stringify({ ...hookSettings(home), model: "haiku" }, null, 2)}\n`,
      );
      // The fake Swttch 0.39.4 route: capabilities, activity and release.
      fake = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          void (async () => {
            const reply = (status: number, body: unknown) => {
              res.writeHead(status, { "content-type": "application/json" });
              res.end(JSON.stringify(body));
            };
            if (req.headers["x-ccg-token"] !== fakeToken) return reply(401, {});
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { action?: string };
            if (body.action !== "capabilities") routeCalls.push(String(body.action));
            if (body.action === "capabilities") {
              return reply(200, { ok: true, actions: [...SWTTCH_PINNED_ACTIONS] });
            }
            if (body.action === "activity") {
              return reply(200, { ok: true, activity, turnStartedAt: null, inputMode: "default" });
            }
            if (body.action === "release") {
              // What Swttch does: stop its CLI at the turn boundary, drop its entry, answer.
              harness?.child.kill("SIGTERM");
              await harness?.exited;
              rmSync(harnessEntryPath, { force: true });
              return reply(200, { ok: true });
            }
            return reply(400, { error: "Unknown action" });
          })();
        });
      });
      await new Promise<void>((resolve) => fake?.listen(0, "127.0.0.1", resolve));
      core = await startDevCore(
        {
          claudeBin: claudeBin(),
          pollIdleMs: POLL_MS,
          pollBusyMs: POLL_MS,
          swttch: { registryDir },
        },
        { home },
      );
      client = await HubClient.pair(core.baseUrl, core.adminSock);
      const registered = await client.command("projects.register", { path: project });
      ProjectsRegisterAccepted.parse(registered.body);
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
      await new Promise<void>((resolve) => (fake ? fake.close(() => resolve()) : resolve()));
      if (tmp !== "") rmSync(tmp, { recursive: true, force: true });
    });

    it("refuses while the route says running, then takes the idle session over", async () => {
      // The PhpStorm stand-in: a real CLI with a plugin entry owned by the fake backend.
      harness = HarnessSession.start({
        cwd: project,
        settingsPath: writeHarnessSettings(hookSettings(core?.home ?? ""), "continue-in-hub"),
        extraArgs: ["--model", "haiku"],
      });
      sessionId = harness.sessionId;
      const harnessPid = harness.pid;
      if (harnessPid === undefined) throw new Error("harness did not start");
      harnessEntryPath = join(registryDir, `${harnessPid}.json`);
      const fakePort = (fake?.address() as { port: number } | null)?.port ?? 0;
      writeFileSync(
        harnessEntryPath,
        JSON.stringify({
          pid: harnessPid,
          sessionId,
          workingDir: project,
          startedAt: Date.now(),
          owner: {
            pid: process.pid,
            argv1: join(tmp, "claude-code-gui", "0.39.4", "backend", "backend.mjs"),
          },
          control: { port: fakePort, token: fakeToken },
        }),
      );
      harness.send("Reply only OK.");
      await harness.waitForResult(TURN_MS);
      const offered = await until("take-over offered", 60_000, async () => {
        const session = await snapshotSession();
        return session?.holder === "plugin" && session.state === "idle" && session.steer.takeOver
          ? session
          : null;
      });
      expect(offered.steer).toMatchObject({ takeOver: true, continue: false });

      // Refusal: the route says a turn is running. Nothing is released, nothing started.
      activity = "running";
      const refused = await client.command("sessions.continue", {
        sessionId,
        text: "Reply only DONE.",
        takeOver: true,
      });
      expect(refused.status).toBe(409);
      expect(CommandRejected.parse(refused.body).error).toMatchObject({
        code: "channel_busy",
        details: { reason: "turn_running" },
      });
      expect(routeCalls).toEqual(["activity"]);
      expect(harness.running).toBe(true);
      expect(existsSync(harnessEntryPath)).toBe(true);
      expect(hostPids()).toEqual([]);
      expect(await snapshotSession()).toMatchObject({ holder: "plugin", live: true });

      // Success: idle -> release -> the CLI is gone -> the hub's host continues the session.
      activity = "idle";
      const from = events.events.at(-1)?.seq ?? 0;
      const answer = await client.command("sessions.continue", {
        sessionId,
        text: "Reply only DONE.",
        takeOver: true,
      });
      expect(answer.status).toBe(200);
      const accepted = SessionsContinueAccepted.parse(answer.body).result;
      expect(accepted.sessionId).toBe(sessionId);
      expect(accepted.session).toMatchObject({ sessionId, holder: "host" });
      expect(routeCalls).toEqual(["activity", "activity", "release"]);
      expect(harness.running).toBe(false);
      expect(existsSync(harnessEntryPath)).toBe(false);

      await until("host idle", TURN_MS, async () => {
        const session = await snapshotSession();
        return session?.holder === "host" && session.state === "idle" ? session : null;
      });
      expect(hostEntryExists()).toBe(true);
      // Exactly one CLI runs the session (the host's); the plugin's is gone.
      expect(processesOf(sessionId).filter((pid) => pid !== harnessPid)).toHaveLength(1);
      expect(processesOf(sessionId)).not.toContain(harnessPid);
      const warned = events.events.filter(
        (event: EventEnvelope) =>
          event.seq > from &&
          (event.type === "session.added" || event.type === "session.updated") &&
          (event.data as { session: Session }).session.sessionId === sessionId &&
          (event.data as { session: Session }).session.warning === "second_writer",
      );
      expect(warned).toEqual([]);
      expect((await snapshotSession())?.warning ?? null).not.toBe("second_writer");
    });
  },
);
