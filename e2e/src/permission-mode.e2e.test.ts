/**
 * FB-110 (gated: `AGENT_HUB_E2E=1`, run with `--no-file-parallelism`): one hub agent with a real
 * `claude` (haiku, one one-word turn) launched in the `default` permission mode is switched to
 * `plan` through `sessions.setPermissionMode`. The session says `plan`, the host took it, the
 * conversation holds the change, and a core killed and started again still shows `plan`. The
 * switch itself starts no model turn.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CommandRejected,
  ConversationPage,
  ProjectsRegisterAccepted,
  type Session,
  SessionsLaunchAccepted,
  SessionsSetPermissionModeAccepted,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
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
  "switching the permission mode of a hub agent (real claude, haiku)",
  { timeout: 600_000 },
  () => {
    let core: DevCore | undefined;
    let home: string;
    let client: HubClient;
    let project: string;
    let projectId: string;
    let sessionId = "";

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

    async function session(): Promise<Session | undefined> {
      return (await client.snapshot()).sessions.find((s) => s.sessionId === sessionId);
    }

    beforeAll(async () => {
      project = e2eDir("permission-mode-a");
      writeFileSync(join(project, "CLAUDE.md"), "# permission-mode-a (agent-hub e2e sandbox)\n");
      // A /tmp home: host socket paths stay under 103 bytes.
      home = mkdtempSync("/tmp/ah-e2e-");
      mkdirSync(join(project, ".claude"), { recursive: true });
      writeFileSync(
        join(project, ".claude", "settings.local.json"),
        `${JSON.stringify(hookSettings(home, {}), null, 2)}\n`,
      );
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
        const pid = hostPid();
        await client.command("sessions.stop", { sessionId, interrupt: true }).catch(() => {});
        await until("host gone", 12_000, () => (alive(pid) ? null : true)).catch(() => {});
        if (alive(pid)) {
          try {
            process.kill(-pid, "SIGTERM");
          } catch {
            // gone
          }
        }
      }
      await core?.dispose();
    });

    it("switches default to plan and keeps it over a core restart", async () => {
      const launched = await client.command("sessions.launch", {
        projectId,
        prompt: "Reply with the single word: ok",
        title: "E2E permission mode",
        permissionMode: "default",
        model: "haiku",
      });
      expect(launched.status).toBe(200);
      sessionId = SessionsLaunchAccepted.parse(launched.body).result.sessionId;
      const before = await until("the first turn ends", TURN_MS, async () => {
        const found = await session();
        return hostLog().some((line) => line.event === "turn_ended") && found?.state === "idle"
          ? found
          : null;
      });
      expect(before.permissionMode).toBe("default");
      expect(before.steer).toMatchObject({ permissionMode: true, permissionModeReason: null });

      const bypass = await client.command("sessions.setPermissionMode", {
        sessionId,
        mode: "bypassPermissions",
      });
      expect(bypass.status).toBe(400);
      expect(CommandRejected.parse(bypass.body).error.code).toBe("bad_request");

      const switched = await client.command("sessions.setPermissionMode", {
        sessionId,
        mode: "plan",
      });
      expect(switched.status).toBe(200);
      expect(SessionsSetPermissionModeAccepted.parse(switched.body).result.permissionMode).toBe(
        "plan",
      );
      expect((await session())?.permissionMode).toBe("plan");
      expect(hostLog()).toContainEqual(
        expect.objectContaining({ event: "permission_mode", mode: "plan" }),
      );
      const page = await client.http("GET", `/api/v1/sessions/${sessionId}/conversation?limit=500`);
      expect(page.status).toBe(200);
      expect(
        ConversationPage.parse(page.body).items.find((item) => item.permissionChange)
          ?.permissionChange,
      ).toMatchObject({ from: "default", to: "plan", source: "hub" });
      // The switch started no turn.
      expect(hostLog().filter((line) => line.event === "turn_ended")).toHaveLength(1);

      const previous = core as DevCore;
      await previous.kill();
      core = await startDevCore({}, { reuse: { home, offset: previous.offset } });
      await client.signIn();
      const after = await until("plan after the restart", 10_000, async () => {
        const found = await session();
        return found?.holder === "host" && found.steer.permissionMode === true ? found : null;
      });
      expect(after.permissionMode).toBe("plan");
    });
  },
);
