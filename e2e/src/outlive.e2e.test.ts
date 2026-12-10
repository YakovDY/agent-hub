/**
 * Harness check for E02 story 3, criteria 1 and 2 (gated: `AGENT_HUB_E2E=1`, run with
 * `--no-file-parallelism`). A dev core on a `/tmp` home launches a real `claude` (model haiku,
 * harmless prompts) through the session host in `<repo>/sandbox/e2e/outlive-a`. The core is
 * killed with `kill -9` 3 s into a 20 s python3 wait: the host and its CLI keep running and the
 * turn's result lands in the transcript; the core restarted on the same home shows the session
 * `live`, holder `host` and its real state within 5 s of `/api/meta`, and the host log shows no
 * command after the restart. A pending permission request survives a second `kill -9` and shows
 * `waiting` after the restart. Every host is stopped; timings go to
 * `sandbox/e2e/outlive-timings.json`.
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
  ProjectsRegisterAccepted,
  type Session,
  SessionsLaunchAccepted,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir, SANDBOX_ROOT } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const CODEWORD = "OSPREY-31";
/** A 20 s foreground wait; a bare `sleep` is blocked by the CLI, so an exact allow rule runs it. */
const WAIT_COMMAND = `python3 -c 'import time; time.sleep(20)'`;
const PERM_FILE = "e2e-outlive-perm.txt";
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
    await new Promise((resolve) => setTimeout(resolve, 100));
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
  "hub agents outlive the core (real claude, haiku)",
  { timeout: 900_000 },
  () => {
    let core: DevCore | undefined;
    let home: string;
    let client: HubClient;
    let projectId: string;
    let project: string;
    let sessionId: string;
    const timings: Record<string, number> = {};

    function hostLog(): Array<Record<string, unknown>> {
      const dir = join(home, "logs");
      return readdirSync(dir)
        .filter((name) => name.startsWith(`host-${sessionId}-`))
        .flatMap((name) => readFileSync(join(dir, name), "utf8").split("\n"))
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    }

    function hostPid(): number {
      return Number(hostLog().find((line) => line.event === "host_started")?.pid);
    }

    function claudePid(): number {
      return Number(hostLog().find((line) => line.event === "cli_spawned")?.claudePid);
    }

    async function session(): Promise<Session | undefined> {
      return (await client.snapshot()).sessions.find((s) => s.sessionId === sessionId);
    }

    async function conversation() {
      const answer = await client.http(
        "GET",
        `/api/v1/sessions/${sessionId}/conversation?limit=500`,
      );
      if (answer.status !== 200) return null;
      return ConversationPage.parse(answer.body).items;
    }

    /** kill -9 the core; the host and its CLI must stay. */
    async function killCore(): Promise<number> {
      await core?.kill();
      const killedAt = Date.now();
      expect(alive(hostPid())).toBe(true);
      expect(alive(claudePid())).toBe(true);
      return killedAt;
    }

    /** Restarts on the same home and ports; resolves with the time `/api/meta` answered. */
    async function restart(): Promise<number> {
      const previous = core as DevCore;
      core = await startDevCore({}, { reuse: { home, offset: previous.offset } });
      await client.signIn();
      return core.upAt;
    }

    beforeAll(async () => {
      project = e2eDir("outlive-a");
      writeFileSync(
        join(project, "CLAUDE.md"),
        `# outlive-a (agent-hub e2e sandbox)\n\nThe codeword is ${CODEWORD}.\n`,
      );
      // A /tmp home: host socket paths stay under 103 bytes.
      home = mkdtempSync("/tmp/ah-e2e-");
      mkdirSync(join(project, ".claude"), { recursive: true });
      writeFileSync(
        join(project, ".claude", "settings.local.json"),
        `${JSON.stringify(hookSettings(home, { allow: [`Bash(${WAIT_COMMAND})`] }), null, 2)}\n`,
      );
      rmSync(join(project, PERM_FILE), { force: true });
      core = await startDevCore(
        { claudeBin: claudeBin(), pollIdleMs: 2000, pollBusyMs: 2000 },
        { home },
      );
      client = await HubClient.pair(core.baseUrl, core.adminSock);
      const registered = await client.command("projects.register", { path: project });
      projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
    });

    afterAll(async () => {
      if (sessionId) {
        const found = await session().catch(() => undefined);
        if (found?.holder === "host") {
          await client.command("sessions.stop", { sessionId, interrupt: true }).catch(() => {});
        }
        await until("host gone", 12_000, () => (alive(hostPid()) ? null : true)).catch(() => {});
        const pid = hostPid();
        if (alive(pid)) {
          try {
            process.kill(-pid, "SIGTERM");
          } catch {
            // gone
          }
        }
      }
      await core?.dispose();
      rmSync(join(project, PERM_FILE), { force: true });
      mkdirSync(join(SANDBOX_ROOT, "e2e"), { recursive: true });
      writeFileSync(
        join(SANDBOX_ROOT, "e2e", "outlive-timings.json"),
        `${JSON.stringify(timings, null, 2)}\n`,
      );
    });

    it("a turn finishes without the core; the restart relinks within 5 s and sends no command (criteria 1, 2)", async () => {
      const answer = await client.command("sessions.launch", {
        projectId,
        prompt: `Use the Bash tool to run exactly: ${WAIT_COMMAND} — then reply with one word: finished.`,
        title: "E2E outlive",
        permissionMode: "default",
        model: "haiku",
      });
      expect(answer.status).toBe(200);
      sessionId = SessionsLaunchAccepted.parse(answer.body).result.sessionId;
      await until("the wait command running", 60_000, async () => {
        const items = await conversation();
        return items?.some(
          (item) =>
            item.kind === "tool_call" && (item.tool?.inputPreview ?? "").includes("time.sleep(20)"),
        )
          ? true
          : null;
      });
      await new Promise((resolve) => setTimeout(resolve, 3000));
      expect(hostLog().some((line) => line.event === "turn_ended")).toBe(false);

      const killedAt = await killCore();
      await until("the turn ends without the core", TURN_MS, () =>
        hostLog().some((line) => line.event === "turn_ended") ? true : null,
      );
      const ended = hostLog().find((line) => line.event === "turn_ended");
      timings.turnEndAfterKillMs = Date.parse(String(ended?.at)) - killedAt;
      expect(ended).toMatchObject({ resultSubtype: "success" });
      expect(alive(hostPid())).toBe(true);
      expect(alive(claudePid())).toBe(true);

      const upAt = await restart();
      const relinked = await until("live, holder host, idle", 5000, async () => {
        const found = await session();
        return found?.live && found.holder === "host" && found.state === "idle" ? found : null;
      });
      timings.relinkAfterMetaMs = Date.now() - upAt;
      expect(timings.relinkAfterMetaMs).toBeLessThan(5000);
      expect(relinked).toMatchObject({
        origin: "hub",
        title: "E2E outlive",
        steer: { message: true, stop: true, reason: null },
      });
      // The result of the turn that ran without the core is in the transcript: the agent's reply
      // after the wait (its wording varies with the user's settings, e.g. the reply language).
      await until("the final reply in the conversation", 30_000, async () => {
        const items = (await conversation()) ?? [];
        const wait = items.findIndex(
          (item) =>
            item.kind === "tool_call" && (item.tool?.inputPreview ?? "").includes("time.sleep(20)"),
        );
        return wait >= 0 &&
          items.slice(wait + 1).some((item) => item.kind === "assistant_text" && item.text)
          ? true
          : null;
      });
      // Only hello since the kill: no command reached the host.
      const since = hostLog().filter((line) => Date.parse(String(line.at)) >= killedAt);
      expect(since.filter((line) => line.event === "command")).toEqual([]);
      expect(since.some((line) => line.event === "core_connected")).toBe(true);
    });

    it("a pending permission request survives kill -9 and shows waiting after the restart", async () => {
      rmSync(join(project, PERM_FILE), { force: true });
      const sent = await client.command("sessions.sendMessage", {
        sessionId,
        text: `Use the Bash tool to run exactly: touch ${PERM_FILE} — then reply with one word: done.`,
      });
      expect(sent.status).toBe(200);
      const request = await until("permission request", 60_000, () => {
        return hostLog().find((line) => line.event === "permission_request") ?? null;
      });
      await until("waiting", 10_000, async () =>
        (await session())?.state === "waiting" ? true : null,
      );

      const killedAt = await killCore();
      await new Promise((resolve) => setTimeout(resolve, 2000));
      expect(
        hostLog().some(
          (line) => line.event === "permission_closed" && line.requestId === request.requestId,
        ),
      ).toBe(false);

      const upAt = await restart();
      const waiting = await until("waiting after the restart", 5000, async () => {
        const found = await session();
        return found?.holder === "host" && found.state === "waiting" ? found : null;
      });
      timings.waitingAfterMetaMs = Date.now() - upAt;
      expect(waiting).toMatchObject({ live: true, waitingFor: "permission_prompt" });
      expect(existsSync(join(project, PERM_FILE))).toBe(false);
      const since = hostLog().filter((line) => Date.parse(String(line.at)) >= killedAt);
      expect(since.filter((line) => line.event === "command")).toEqual([]);

      // Clean up through the hub: an interrupt closes the request, then stop.
      const interrupt = await client.command("sessions.interrupt", { sessionId });
      expect(interrupt.status).toBe(200);
      const stop = await client.command("sessions.stop", { sessionId });
      expect(stop.status).toBe(200);
      const pid = hostPid();
      await until("host gone", 12_000, () => (alive(pid) ? null : true));
      let listed = "";
      try {
        listed = execFileSync("pgrep", ["-f", "agent-hub-host"], { encoding: "utf8" });
      } catch {
        // exit 1: no match
      }
      expect(listed.split("\n")).not.toContain(String(pid));
      expect(existsSync(join(project, PERM_FILE))).toBe(false);
    });
  },
);
