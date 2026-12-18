import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GuardHome } from "../lib/state.mjs";
import { FAST_TIMING, runCli, until } from "./support/cli.mjs";
import { startFakeHub } from "./support/fake-hub.mjs";

let home;
let hub;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "guard-cli-"));
});
afterEach(async () => {
  // Never leave a detached guard behind.
  const holder = new GuardHome(home).lockHolder();
  if (holder) process.kill(holder.pid, "SIGTERM");
  await hub?.close();
  hub = undefined;
  rmSync(home, { recursive: true, force: true });
});

describe("guard.mjs commands", () => {
  it("--help lists every command", async () => {
    const r = await runCli(["--help"], { home });
    expect(r.status).toBe(0);
    for (const c of [
      "pair",
      "start",
      "status",
      "check",
      "usage",
      "add-session",
      "done",
      "stop",
      "logs",
    ]) {
      expect(r.stdout).toContain(`guard.mjs ${c}`);
    }
  });

  it("start refuses when not paired, with instructions", async () => {
    const r = await runCli(["start", "--session", "s", "--until", "2099-01-01 00:00"], { home });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("not paired");
    expect(r.stderr).toContain("guard.mjs pair <CODE>");
  });

  it("start needs a session and a stop condition", async () => {
    writeFileSync(join(home, "device.json"), JSON.stringify({ deviceId: "dev_x", privateKey: {} }));
    const noSession = await runCli(["start", "--until", "2099-01-01 00:00"], { home });
    expect(noSession.stderr).toContain("no session to guard");
    const noCondition = await runCli(["start", "--session", "s"], { home });
    expect(noCondition.stderr).toContain("needs a stop condition");
    const envSession = await runCli(["start"], {
      home,
      env: { CLAUDE_CODE_SESSION_ID: "from-env" },
    });
    expect(envSession.stderr).toContain("needs a stop condition");
    const floor = await runCli(
      ["start", "--session", "s", "--max-wakes", "1", "--session-floor", "30%"],
      { home },
    );
    expect(floor.stderr).toContain("--session-floor needs --until");
  });

  it("rejects malformed values", async () => {
    writeFileSync(join(home, "device.json"), JSON.stringify({ deviceId: "dev_x", privateKey: {} }));
    expect(
      (await runCli(["start", "--session", "s", "--weekly-cap", "40"], { home })).stderr,
    ).toContain("--weekly-cap");
    expect(
      (await runCli(["start", "--session", "s", "--until", "tomorrow"], { home })).stderr,
    ).toContain("--until");
    expect(
      (await runCli(["start", "--session", "s", "--until", "2020-01-01 00:00"], { home })).stderr,
    ).toContain("past");
  });

  it("done and add-session need a guard that is running", async () => {
    expect((await runCli(["done", "--session", "s"], { home })).stdout).toContain("not running");
    expect((await runCli(["add-session", "s"], { home })).status).toBe(1);
    expect((await runCli(["done"], { home })).stderr).toContain("no session");
  });

  it("check: no run is STOP (3); the STOP file wins; conditions give CONTINUE (0), PAUSE (4), STOP (3)", async () => {
    expect((await runCli(["check"], { home })).status).toBe(3);
    const cfg = {
      sessions: ["s"],
      until: Date.now() + 3_600_000,
      stopWhen: [],
      stallMinutes: 15,
      cwd: home,
    };
    const gh = new GuardHome(home);
    gh.writeJson("run.json", { cfg, port: 1, startedAt: Date.now() });
    const usageFile = join(home, "usage-input.json");
    const env = { AGENT_HUB_GUARD_USAGE_FILE: usageFile };
    const sample = (five) =>
      writeFileSync(
        usageFile,
        JSON.stringify({
          five_hour: five,
          seven_day: { utilization: 0.1, resets_at: 4e9, status: "allowed" },
        }),
      );
    const soon = Math.floor(Date.now() / 1000) + 1800;

    sample({ utilization: 0.2, resets_at: soon, status: "allowed" });
    const ok = await runCli(["check"], { home, env });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(/^CONTINUE/);
    expect(ok.stdout).toContain("[the guard process is not running]");

    sample({ utilization: 1, resets_at: soon, status: "rejected" });
    const paused = await runCli(["usage", "--fresh"], { home, env });
    expect(paused.status).toBe(0);
    const pause = await runCli(["check"], { home, env });
    expect(pause.status).toBe(4);
    expect(pause.stdout).toMatch(/^PAUSE/);

    gh.writeJson("STOP", { at: Date.now(), code: "deadline", reason: "deadline reached" });
    const stop = await runCli(["check"], { home, env });
    expect(stop.status).toBe(3);
    expect(stop.stdout).toBe("STOP: deadline reached\n");
  });

  it("files are private: state dir 0700, files 0600", async () => {
    const gh = new GuardHome(home);
    gh.writeJson("device.json", { a: 1 });
    const { statSync } = await import("node:fs");
    expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(statSync(join(home, "device.json")).mode & 0o777).toBe(0o600);
  });
});

describe("full lifecycle against a fake hub", { timeout: 40_000 }, () => {
  it("pair, start, wake at the reset, single instance, done, stop", async () => {
    hub = await startFakeHub({ code: "K7QM2XRT" });
    hub.setSession("sess-1", { state: "asleep", live: false });
    const env = {
      AGENT_HUB_GUARD_PORT: String(hub.port),
      AGENT_HUB_GUARD_USAGE_FILE: join(home, "usage-input.json"),
      AGENT_HUB_GUARD_TIMING: FAST_TIMING,
    };
    const now = Math.floor(Date.now() / 1000);
    const write = (five) =>
      writeFileSync(
        env.AGENT_HUB_GUARD_USAGE_FILE,
        JSON.stringify({
          five_hour: five,
          seven_day: { utilization: 0.05, resets_at: now + 86400, status: "allowed" },
        }),
      );
    write({ utilization: 1, resets_at: now + 2, status: "rejected" });

    const bad = await runCli(["pair", "WRONGCODE"], { home, env });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("pairing_code_invalid");
    const paired = await runCli(["pair", "k7qm-2xrt"], { home, env });
    expect(paired.status, paired.stderr).toBe(0);

    setTimeout(
      () => write({ utilization: 0.02, resets_at: now + 18_000, status: "allowed" }),
      2500,
    );
    const started = await runCli(
      [
        "start",
        "--session",
        "sess-1",
        "--max-wakes",
        "5",
        "--stop-when",
        `test -f ${join(home, "halt")}`,
      ],
      { home, env },
    );
    expect(started.status, started.stderr).toBe(0);
    expect(
      (await runCli(["start", "--session", "sess-1", "--max-wakes", "5"], { home, env })).stderr,
    ).toContain("already running");

    await until(
      "continue at the reset",
      () => hub.calls.some((c) => c.name === "sessions.continue"),
      20_000,
    );
    const status = await runCli(["status"], { home, env });
    expect(status.stdout).toContain("running");
    expect(status.stdout).toContain("sess-1");

    expect((await runCli(["add-session", "sess-2"], { home, env })).status).toBe(0);
    expect((await runCli(["done", "--session", "sess-1"], { home, env })).status).toBe(0);
    const stopped = await runCli(["stop"], { home, env });
    expect(stopped.stdout).toContain("guard stopped");
    expect(new GuardHome(home).lockHolder()).toBeNull();
    expect((await runCli(["check"], { home, env })).status).toBe(3);
    expect((await runCli(["logs", "-n", "5"], { home, env })).stdout).toContain("stop");
  });

  it("a stop-when command ends the run and writes STOP", async () => {
    hub = await startFakeHub();
    hub.setSession("sess-1", { state: "idle", live: true });
    const halt = join(home, "halt");
    const env = {
      AGENT_HUB_GUARD_PORT: String(hub.port),
      AGENT_HUB_GUARD_USAGE_FILE: join(home, "u.json"),
      AGENT_HUB_GUARD_TIMING: FAST_TIMING,
    };
    writeFileSync(
      env.AGENT_HUB_GUARD_USAGE_FILE,
      JSON.stringify({
        five_hour: {
          utilization: 0.1,
          resets_at: Math.floor(Date.now() / 1000) + 9000,
          status: "allowed",
        },
        seven_day: { utilization: 0.1, resets_at: 4e9, status: "allowed" },
      }),
    );
    expect((await runCli(["pair", hub.code], { home, env })).status).toBe(0);
    expect(
      (
        await runCli(["start", "--session", "sess-1", "--stop-when", `test -f ${halt}`], {
          home,
          env,
        })
      ).status,
    ).toBe(0);
    writeFileSync(halt, "");
    await until("STOP file", () => new GuardHome(home).readJson("STOP"), 10_000);
    expect(new GuardHome(home).readJson("STOP").code).toBe("stop_when");
    await until(
      "wrap-up",
      () => hub.calls.some((c) => String(c.body.text).includes("A stop condition is met")),
      5000,
    );
    await until("exit", () => new GuardHome(home).lockHolder() === null, 5000);
  });
});
