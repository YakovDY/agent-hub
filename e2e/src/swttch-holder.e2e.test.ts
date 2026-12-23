/**
 * FB-7 harness check (gated: `AGENT_HUB_E2E=1`, run with `--no-file-parallelism`): a hub-launched
 * session announces itself to Swttch as its holder and hands the session over on `release`.
 *
 * A dev core runs with a temp registry dir holding a fake Swttch 0.39.4 backend entry (the test
 * serves its route and answers `capabilities` with the pinned list), so the core sees a pinned
 * Swttch. The hub launches a haiku session in a sandbox project. The test then acts as Swttch:
 * finds the host's entry, asks `activity` (idle), forwards `send_message` ("Reply only OK."),
 * waits for the turn with `await_turn_end`, calls `release` (200) and sees the entry and the
 * host gone. A terminal-style `claude --resume` (the harness) with a plugin entry for its PID
 * is then the session's live process, held by the plugin (origin stays `hub`), with no
 * `second_writer` warning since the release. Nothing is
 * written outside temp dirs and the sandbox; every process is stopped.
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
  type EventEnvelope,
  ProjectsRegisterAccepted,
  type Session,
  SessionsLaunchAccepted,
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

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!ENABLED)(
  "session host as Swttch holder (real claude, haiku)",
  { timeout: 600_000 },
  () => {
    let core: DevCore | undefined;
    let client: HubClient;
    let events: EventStream;
    let projectId: string;
    let project: string;
    let sessionId = "";
    let harness: HarnessSession | undefined;
    let fake: Server | undefined;
    let tmp = "";
    let fakePort = 0;
    let registryDir = "";
    const fakeToken = `AHTOKEN${randomUUID()}`;

    function hostPids(): number[] {
      return (core?.logs() ?? []).flatMap((line) =>
        line.event === "host_spawned" && typeof line.hostPid === "number" ? [line.hostPid] : [],
      );
    }

    async function snapshotSession(): Promise<Session | undefined> {
      return (await client.snapshot()).sessions.find((s) => s.sessionId === sessionId);
    }

    interface HolderEntry {
      pid: number;
      sessionId: string;
      owner: { pid: number; argv1: string };
      control: { port: number; token: string };
    }

    function hostEntry(): { path: string; entry: HolderEntry } | null {
      for (const name of readdirSync(registryDir)) {
        if (!name.endsWith(".json")) continue;
        const path = join(registryDir, name);
        try {
          const entry = JSON.parse(readFileSync(path, "utf8")) as HolderEntry;
          if (entry.owner.argv1.startsWith("agent-hub-host ")) return { path, entry };
        } catch {
          // being written
        }
      }
      return null;
    }

    async function control(entry: HolderEntry, body: Record<string, unknown>) {
      const response = await fetch(
        `http://127.0.0.1:${entry.control.port}/internal/session-control`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-ccg-token": entry.control.token },
          body: JSON.stringify({ sessionId: entry.sessionId, ...body }),
        },
      );
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    }

    beforeAll(async () => {
      project = e2eDir("proj-swttch-holder");
      writeFileSync(
        join(project, "CLAUDE.md"),
        "# proj-swttch-holder (agent-hub e2e sandbox)\n\nAnswer briefly.\n",
      );
      tmp = mkdtempSync(join(tmpdir(), "ah-holder-"));
      registryDir = join(tmp, "cli-registry");
      mkdirSync(registryDir);
      const home = mkdtempSync("/tmp/ah-e2e-");
      mkdirSync(join(project, ".claude"), { recursive: true });
      writeFileSync(
        join(project, ".claude", "settings.local.json"),
        `${JSON.stringify({ ...hookSettings(home), model: "haiku" }, null, 2)}\n`,
      );
      // The fake Swttch 0.39.4 backend: only `capabilities` is ever called by the core.
      fake = createServer((req, res) => {
        req.resume();
        req.on("end", () => {
          const ok = req.headers["x-ccg-token"] === fakeToken;
          res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
          res.end(JSON.stringify(ok ? { ok: true, actions: [...SWTTCH_PINNED_ACTIONS] } : {}));
        });
      });
      await new Promise<void>((resolve) => fake?.listen(0, "127.0.0.1", resolve));
      const address = fake.address();
      fakePort = typeof address === "object" && address ? address.port : 0;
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
      projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
      events = await client.events();
      writeFileSync(
        join(registryDir, "fake-backend.json"),
        JSON.stringify({
          pid: process.pid,
          sessionId: randomUUID(),
          workingDir: project,
          startedAt: Date.now(),
          owner: {
            pid: process.pid,
            argv1: join(tmp, "claude-code-gui", "0.39.4", "backend", "backend.mjs"),
          },
          control: { port: fakePort, token: fakeToken },
        }),
      );
      await until("swttch ok", 20_000, async () =>
        (await client.snapshot()).health.swttch === "ok" ? true : null,
      );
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

    it("registers the host, serves Swttch's route, and hands over on release", async () => {
      const launched = await client.command("sessions.launch", {
        projectId,
        prompt: "Reply only OK.",
        title: "E2E holder",
        permissionMode: "default",
        model: "haiku",
      });
      expect(launched.status).toBe(200);
      sessionId = SessionsLaunchAccepted.parse(launched.body).result.sessionId;
      const hostPid = hostPids()[0] as number;
      await until("first turn idle", TURN_MS, async () =>
        (await snapshotSession())?.state === "idle" ? true : null,
      );
      const found = await until("host entry", 30_000, () => hostEntry());
      const { entry, path } = found;
      expect(entry.sessionId).toBe(sessionId);
      expect(entry.owner.pid).toBe(hostPid);
      expect(entry.pid).toBe((await snapshotSession())?.pid);
      // Both of Swttch's liveness checks, as it makes them.
      const ps = (pid: number) =>
        execFileSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" });
      expect(ps(entry.pid)).toContain(sessionId);
      expect(ps(hostPid)).toContain(entry.owner.argv1);
      // The core ignores the host's entry: health stays ok through the fake backend only, and
      // capabilities were asked of that backend only.
      expect((await client.snapshot()).health.swttch).toBe("ok");

      expect(await control(entry, { action: "capabilities" })).toMatchObject({ status: 200 });
      expect(await control(entry, { action: "activity" })).toMatchObject({
        status: 200,
        body: { ok: true, activity: "idle" },
      });
      const before = await control(entry, { action: "await_turn_end", after: 0, waitMs: 0 });
      const turnEnds = Number(before.body.turnEnds);
      expect(
        (await control(entry, { action: "send_message", text: "Reply only OK." })).status,
      ).toBe(200);
      const ended = await control(entry, {
        action: "await_turn_end",
        after: turnEnds,
        waitMs: 55_000,
      });
      expect(ended.body).toMatchObject({ ok: true, ended: true });

      const releasedFrom = events.events.at(-1)?.seq ?? 0;
      expect((await control(entry, { action: "release", interrupt: false })).status).toBe(200);
      expect(existsSync(path)).toBe(false);
      await until("host gone", 30_000, () => (alive(hostPid) ? null : true));
      await until("not held", 30_000, async () => {
        const session = await snapshotSession();
        return session?.holder === "none" ? true : null;
      });

      // A CLI resuming the session (what Swttch does after the take-over): holder plugin.
      harness = HarnessSession.start({
        cwd: project,
        settingsPath: writeHarnessSettings({}, "swttch-holder-resume"),
        resume: sessionId,
        extraArgs: ["--model", "haiku"],
      });
      const harnessPid = harness.pid;
      if (harnessPid === undefined) throw new Error("harness did not start");
      writeFileSync(
        join(registryDir, `${harnessPid}.json`),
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
      // A normal holder change: the resumed CLI is the session's live process, held by the plugin.
      await until("resumed CLI held by the plugin", 60_000, async () => {
        const session = await snapshotSession();
        return session?.live === true && session.pid === harnessPid && session.holder === "plugin"
          ? session
          : null;
      });
      await harness.waitForResult(TURN_MS).catch(() => null);
      const session = await snapshotSession();
      expect(session).toMatchObject({ live: true, warning: null, holder: "plugin", origin: "hub" });
      const sinceRelease = events.events.filter(
        (event: EventEnvelope) =>
          event.seq > releasedFrom &&
          (event.type === "session.added" || event.type === "session.updated") &&
          (event.data as { session: Session }).session.sessionId === sessionId &&
          (event.data as { session: Session }).session.warning === "second_writer",
      );
      expect(sinceRelease).toEqual([]);
      await harness.close(10_000);
    });
  },
);
