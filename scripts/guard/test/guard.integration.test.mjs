/**
 * The guard against a real (throwaway) dev core with the reference provider's fake agent. NO real
 * `claude` runs and the user's hub, `~/.agent-hub` and `~/.agent-hub-guard` are never touched: the
 * core has its own temp home and ports, the guard its own state dir, and usage comes from a file
 * (`AGENT_HUB_GUARD_USAGE_FILE`) so no real limit is needed. Skipped unless AGENT_HUB_E2E=1,
 * like the e2e suites (it starts a core).
 */
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startDevCore } from "../../../e2e/src/support/dev-core.ts";
import { adminRequest, HubClient } from "../../../e2e/src/support/hub-client.ts";
import { e2eDir, REPO_ROOT } from "../../../e2e/src/support/paths.ts";
import { GuardHome } from "../lib/state.mjs";
import { FAST_TIMING, runCli, until } from "./support/cli.mjs";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const PLUGIN = join(REPO_ROOT, "examples", "provider-reference", "plugin.ts");
const FAKE_AGENT = join(REPO_ROOT, "examples", "provider-reference", "fake-agent.ts");

/** `YYYY-MM-DD HH:MM`, the next minute boundary at least 30 s away. */
function nextMinute() {
  const d = new Date(Date.now() + 30_000);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const p = (n) => String(n).padStart(2, "0");
  return {
    text: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`,
    at: d.getTime(),
  };
}

describe.skipIf(!ENABLED)("session guard against a dev core", { timeout: 180_000 }, () => {
  let dir;
  let core;
  let client;
  let agentChild;
  let agentSocket;
  let guardHome;
  let env;

  const agent = async (cmd) => {
    const { createConnection } = await import("node:net");
    const socket = createConnection(agentSocket);
    await new Promise((resolve) => socket.once("connect", resolve));
    const answer = new Promise((resolve) =>
      socket.once("data", (chunk) => resolve(JSON.parse(String(chunk)))),
    );
    socket.write(`${JSON.stringify({ rid: 1, cmd })}\n`);
    const reply = await answer;
    socket.destroy();
    return reply;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-guard-"));
    agentSocket = join(dir, "a.sock");
    agentChild = spawn(
      process.execPath,
      [FAKE_AGENT, "--socket", agentSocket, "--exit-with-parent"],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    await new Promise((resolve) => agentChild.stdout.once("data", resolve));
    const claude = join(dir, "claude");
    writeFileSync(claude, "#!/bin/sh\necho '[]'\n");
    chmodSync(claude, 0o755);
    core = await startDevCore({
      configVersion: 2,
      providers: [PLUGIN],
      providerOptions: { reference: { agentSocket }, claude: { claudeBin: claude } },
    });
    client = await HubClient.pair(core.baseUrl, core.adminSock);
    const root = e2eDir("guard-integration");
    mkdirSync(root, { recursive: true });
    await client.command("projects.register", { path: root });
    guardHome = mkdtempSync(join(tmpdir(), "ah-guard-home-"));
    env = {
      AGENT_HUB_GUARD_PORT: String(core.apiPort),
      AGENT_HUB_GUARD_USAGE_FILE: join(guardHome, "usage-input.json"),
      AGENT_HUB_GUARD_TIMING: FAST_TIMING,
    };
  });

  afterAll(async () => {
    const holder = guardHome ? new GuardHome(guardHome).lockHolder() : null;
    if (holder) process.kill(holder.pid, "SIGTERM");
    await core?.dispose();
    agentChild?.kill();
    for (const d of [dir, guardHome]) if (d) rmSync(d, { recursive: true, force: true });
  });

  it("pairs with a user-made code, wakes an asleep session at the reset, and stops at its deadline", async () => {
    // The user's step: create a pairing code (the guard itself never mints one).
    const { code } = (await adminRequest(core.adminSock, "POST", "/admin/v1/pairing-codes")).body;
    await until(
      "provider on",
      async () =>
        (await client.snapshot()).providers?.find((p) => p.id === "reference")?.state === "on",
      20_000,
    );
    const project = (await client.snapshot()).projects[0];
    const launched = await client.command("sessions.launch", {
      projectId: project.projectId,
      prompt: "start",
    });
    expect(launched.status, JSON.stringify(launched.body)).toBe(200);
    const sessionId = String(launched.body.result?.sessionId ?? launched.body.sessionId);
    await client.command("sessions.interrupt", { sessionId });
    expect((await client.command("sessions.stop", { sessionId })).status).toBe(200);
    const sessionOf = async () =>
      (await client.snapshot()).sessions.find((s) => s.sessionId === sessionId);
    await until("asleep", async () => (await sessionOf())?.state === "asleep");

    // The window is exhausted for 3 s, then fresh.
    const now = Math.floor(Date.now() / 1000);
    const week = { utilization: 0.05, resets_at: now + 86_400, status: "allowed" };
    const usage = (five) =>
      writeFileSync(
        env.AGENT_HUB_GUARD_USAGE_FILE,
        JSON.stringify({ five_hour: five, seven_day: week }),
      );
    usage({ utilization: 1, resets_at: now + 3, status: "rejected" });
    setTimeout(
      () => usage({ utilization: 0.02, resets_at: now + 18_000, status: "allowed" }),
      3500,
    );

    const unpaired = await runCli(["start", "--session", sessionId, "--max-wakes", "9"], {
      home: guardHome,
      env,
    });
    expect(unpaired.stderr).toContain("not paired");
    const paired = await runCli(["pair", String(code)], { home: guardHome, env });
    expect(paired.status, paired.stderr).toBe(0);

    const deadline = nextMinute();
    const started = await runCli(
      ["start", "--session", sessionId, "--until", deadline.text, "--stall-minutes", "600"],
      { home: guardHome, env },
    );
    expect(started.status, started.stderr).toBe(0);

    // The reset wakes the asleep session through `sessions.continue`.
    await until("session live again", async () => (await sessionOf())?.live === true, 30_000);
    const inbox = (await agent("script.inbox")).inbox;
    const woke = inbox.find(
      (m) => m.cmd === "continue" && String(m.text).includes("automatic wake-up"),
    );
    expect(woke, JSON.stringify(inbox)).toBeTruthy();
    expect(woke.text).toContain("done --session");

    // The deadline ends the run: STOP file, a wrap-up message, the process gone.
    const gh = new GuardHome(guardHome);
    await until(
      "STOP file",
      () => gh.readJson("STOP"),
      Math.max(10_000, deadline.at - Date.now() + 30_000),
    );
    expect(gh.readJson("STOP").code).toBe("deadline");
    expect(Date.now()).toBeGreaterThanOrEqual(deadline.at);
    await until("guard exit", () => gh.lockHolder() === null, 10_000);
    const log = (await runCli(["logs", "-n", "40"], { home: guardHome, env })).stdout;
    expect(log).toContain("wake session=");
    expect(log).toContain("wrap_up session=");
    expect(log).not.toContain("automatic wake-up");
    expect((await runCli(["check"], { home: guardHome, env })).status).toBe(3);
  });
});
