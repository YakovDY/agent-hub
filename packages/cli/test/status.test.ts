import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BASE_API,
  BASE_HOOK,
  type CoreProcess,
  freeOffset,
  startCore,
  stopCore,
  waitForMeta,
} from "../../core/test/support/core-process.ts";
import { agentHubHome } from "../src/admin-client.ts";
import { run } from "../src/main.ts";
import { runCli } from "./support.ts";

describe("agent-hub status", { timeout: 60_000 }, () => {
  let root: string;
  let home: string;
  let offset: number;
  let core: CoreProcess | null = null;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "ah-"));
    home = join(root, "h");
    offset = await freeOffset();
  });
  afterEach(async () => {
    if (core && core.child.exitCode === null && core.child.signalCode === null) {
      core.child.kill("SIGKILL");
      await core.exit;
    }
    core = null;
    rmSync(root, { recursive: true, force: true });
  });

  it("prints version, epoch, ports, counts and health of the running core", async () => {
    core = startCore(home, offset);
    const meta = await waitForMeta(BASE_API + offset, core);
    const result = await runCli(["status"], { home, tty: false });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`agent-hub core ${meta.coreVersion} (API v1)`);
    expect(result.stdout).toContain(meta.epoch);
    expect(result.stdout).toContain(`pid      ${core.child.pid}`);
    expect(result.stdout).toContain(`api ${BASE_API + offset}, hook ${BASE_HOOK + offset}`);
    expect(result.stdout).toContain("devices 0, projects 0, sessions 0, sockets 0");
    expect(result.stdout).toContain("health   store ok");
    expect(result.stdout).toMatch(
      /push \(enabled (true|false), subscriptions 0, failingForDay 0\)/,
    );
    expect(result.stdout).not.toContain("[object Object]");
  });

  it("FB-49 P10: names the connected providers", async () => {
    core = startCore(home, offset);
    await waitForMeta(BASE_API + offset, core);
    const result = await runCli(["status"], { home, tty: false });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/^providers claude \S+ \(api 2, (starting|on)\)$/m);
  });

  it("exits 1 when the core is not running: no socket, or a stale one", async () => {
    const none = await runCli(["status"], { home, tty: false });
    expect(none.status).toBe(1);
    expect(none.stderr).toContain("not running");

    core = startCore(home, offset);
    await waitForMeta(BASE_API + offset, core);
    await stopCore(core, "SIGKILL"); // leaves admin.sock behind
    const stale = await runCli(["status"], { home, tty: false });
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain("not running");
  });
});

describe("agent-hub command line", { timeout: 30_000 }, () => {
  function io() {
    const out: string[] = [];
    const err: string[] = [];
    return {
      io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t), isTty: true },
      out,
      err,
    };
  }

  it("exits 2 with usage for no or an unknown command, 0 for --help", async () => {
    for (const argv of [[], ["nope"], ["status", "extra"]]) {
      const { io: fake, err } = io();
      expect(await run(argv, fake), argv.join(" ")).toBe(2);
      expect(err.join("")).toContain("Usage: agent-hub");
    }
    const help = io();
    expect(await run(["--help"], help.io)).toBe(0);
    expect(help.out.join("")).toContain("pair");
  });

  it("reads the home from AGENT_HUB_HOME (default ~/.agent-hub)", () => {
    expect(agentHubHome({ AGENT_HUB_HOME: "/tmp/x/h" })).toBe("/tmp/x/h");
    expect(agentHubHome({})).toMatch(/\/\.agent-hub$/);
    expect(agentHubHome({ AGENT_HUB_HOME: "~/hub" })).toMatch(/\/hub$/);
  });
});
