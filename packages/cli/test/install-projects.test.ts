/**
 * Story 1.6 criterion 9 (INV-5): install, hooked sessions and uninstall leave registered
 * projects untouched in git. Two git repos under `<repo>/sandbox/e2e/install-*` are
 * registered through a paired device on a dev core that runs on the temp state dir. With
 * `AGENT_HUB_E2E=1`, one harness session per repo runs the real `claude` (no model turn) with
 * `--settings` holding the `hooks` of the temp-installed `settings.json`, until the session
 * appears in the snapshot. The real `~/.claude/settings.json` is never read or written.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, writeHarnessSettings } from "../../../e2e/src/harness.ts";
import { E2E_ROOT, e2eDir } from "../../../e2e/src/support/paths.ts";
import {
  adminRequest,
  BASE_API,
  type CoreProcess,
  startCore,
  stopCore,
  waitForMeta,
} from "../../core/test/support/core-process.ts";
import { DeviceClient, fetchHttp, newCommandId } from "../../core/test/support/device-client.ts";
import { run } from "../src/main.ts";
import {
  createTempHome,
  fakeIo,
  freeInstallOffset,
  type TempHome,
  testContext,
  tree,
  writeConfig,
} from "./install-support.ts";

const E2E = process.env.AGENT_HUB_E2E === "1";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "agent-hub test",
      GIT_AUTHOR_EMAIL: "test@agent-hub.invalid",
      GIT_COMMITTER_NAME: "agent-hub test",
      GIT_COMMITTER_EMAIL: "test@agent-hub.invalid",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
}

function makeRepo(path: string): string {
  const dir = e2eDir(path);
  git(dir, ["init", "-q", "-b", "main"]);
  writeFileSync(join(dir, "README.md"), "fixture project\n");
  git(dir, ["add", "README.md"]);
  git(dir, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "init"]);
  return dir;
}

/** The project's files outside `.git/` (which `git status` itself may refresh). */
function worktreeFiles(repo: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(tree(repo)).filter(([path]) => path !== ".git" && !path.startsWith(".git/")),
  );
}

async function until(what: string, ms: number, check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

describe("criterion 9: nothing in client projects", { timeout: 240_000 }, () => {
  const id = randomUUID().slice(0, 8);
  const group = `install-${id}`;
  let t: TempHome;
  let core: CoreProcess | null = null;
  let repos: string[] = [];
  const sessions: HarnessSession[] = [];
  const settingsNames = ["install-a", "install-b"].map((n) => `${n}-${id}`);

  beforeAll(() => {
    t = createTempHome();
    writeConfig(t);
    repos = [makeRepo(join(group, "a")), makeRepo(join(group, "b"))];
  });
  afterAll(async () => {
    await Promise.all(sessions.map((s) => s.close()));
    if (core && core.child.exitCode === null && core.child.signalCode === null) {
      core.child.kill("SIGKILL");
      await core.exit;
    }
    t?.cleanup();
    rmSync(join(E2E_ROOT, group), { recursive: true, force: true });
    for (const name of settingsNames) {
      rmSync(join(E2E_ROOT, ".harness", `${name}.json`), { force: true });
    }
  });

  it("install, hooked sessions and uninstall leave git status of each project unchanged", async () => {
    const statusBefore = repos.map((repo) => git(repo, ["status", "--porcelain"]));
    const filesBefore = repos.map(worktreeFiles);
    const offset = await freeInstallOffset(1650, 1699);
    const ctx = testContext(t, offset);
    const apiPort = BASE_API + offset;

    core = startCore(t.stateDir, offset);
    await waitForMeta(apiPort, core);
    const code = (
      await adminRequest(join(t.stateDir, "admin.sock"), "POST", "/admin/v1/pairing-codes")
    ).body as { code: string };
    const device = await DeviceClient.create(fetchHttp(`http://127.0.0.1:${apiPort}`));
    await device.pair(code.code, "Install test");
    await device.signIn();
    for (const repo of repos) {
      const registered = await device.command("projects.register", {
        commandId: newCommandId(),
        path: repo,
      });
      expect(registered.status, JSON.stringify(registered.body)).toBe(200);
    }

    const io = fakeIo();
    expect(await run(["install", "--yes"], io.io, ctx), io.text()).toBe(0);

    if (E2E) {
      const installed = JSON.parse(readFileSync(t.settings, "utf8")) as { hooks: unknown };
      for (const [index, repo] of repos.entries()) {
        const name = settingsNames[index] ?? "install";
        const settingsPath = writeHarnessSettings({ hooks: installed.hooks }, name);
        const session = HarnessSession.start({ cwd: repo, settingsPath });
        sessions.push(session);
        await until(`session in ${name} appears in the snapshot`, 60_000, async () => {
          const snapshot = await device.http({
            method: "GET",
            url: "/api/v1/snapshot",
            token: device.token ?? "",
          });
          const list = (snapshot.body as { sessions?: Array<{ sessionId: string }> }).sessions;
          return (list ?? []).some((s) => s.sessionId === session.sessionId);
        });
      }
      await Promise.all(sessions.map((s) => s.close()));
    }
    expect(sessions).toHaveLength(E2E ? repos.length : 0);

    if (core) expect(await stopCore(core)).toBe(0);
    core = null;
    const removed = fakeIo();
    expect(await run(["uninstall", "--yes"], removed.io, ctx), removed.text()).toBe(0);

    expect(repos.map((repo) => git(repo, ["status", "--porcelain"]))).toEqual(statusBefore);
    expect(repos.map(worktreeFiles)).toEqual(filesBefore);
  });
});
