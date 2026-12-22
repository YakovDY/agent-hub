/**
 * The built product on one machine (FB-82 X11): the compiled core (`packages/core/dist`), the
 * compiled CLI and session host, a temp home and the repository's fake `claude`. No source runs
 * through `--conditions=development` here, so a build that works only from source fails this file.
 *
 * Covers: the core boots and listens on loopback only; `agent-hub status` answers; a device pairs
 * and signs in; a hub-launched session with the fake CLI runs two turns; the core restarts on the
 * same home and relinks the host; the process probe reports sane CPU and elapsed numbers; `agent-hub
 * doctor` gives a report of its own checks; and (Linux) `agent-hub install` with no systemd refuses
 * with a clear text and writes nothing.
 *
 * Needs `npm run build` first; it is skipped when there is no build, and on Windows (its half comes
 * with the Windows bring-up). Runs under `npm test` in CI, where the build step comes first.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AdminPairingCode,
  ProjectsRegisterAccepted,
  SessionsLaunchAccepted,
  Snapshot,
} from "@agent-hub/contract";
import { createProcessTable } from "@agent-hub/platform/process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ipv6Loopback, listeningAddresses } from "../../../test-support/listening.ts";
import { adminRequest, BASE_API, BASE_HOOK, freeOffset } from "./support/core-process.ts";
import { DeviceClient, fetchHttp, newCommandId } from "./support/device-client.ts";
import { createSandbox, type Sandbox } from "./support/sandbox.ts";

const root = (rel: string) => fileURLToPath(new URL(`../../../${rel}`, import.meta.url));
const CORE_DIST = root("packages/core/dist/main.js");
const CLI_DIST = root("packages/cli/dist/main.js");
const FAKE_CLAUDE = root("packages/session-host/test/fake-claude.mjs");
const BUILT = existsSync(CORE_DIST) && existsSync(CLI_DIST);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<T>(what: string, ms: number, probe: () => T | Promise<T>): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(50);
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

describe.skipIf(!BUILT || process.platform === "win32")(
  "the built product (compiled core, CLI and host, fake claude)",
  { timeout: 120_000 },
  () => {
    let tmp: string;
    let home: string;
    let userHome: string;
    let offset: number;
    let apiPort: number;
    let hookPort: number;
    let sandbox: Sandbox;
    let claudeWrapper = "";
    let core: ReturnType<typeof spawn> | null = null;
    let coreExit: Promise<number | null> = Promise.resolve(null);
    const hostPids = new Set<number>();

    const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
      ...process.env,
      HOME: userHome,
      AGENT_HUB_HOME: home,
      AGENT_HUB_PORT_OFFSET: String(offset),
      AGENT_HUB_DEV: "",
      ...extra,
    });

    function startBuiltCore(): void {
      const child = spawn(process.execPath, [CORE_DIST], {
        env: env(),
        stdio: ["ignore", "ignore", "pipe"],
      });
      child.stderr?.resume();
      core = child;
      coreExit = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
    }

    async function waitForCore(): Promise<{ epoch: string }> {
      return until("core answers /api/meta", 20_000, async () => {
        if (core?.exitCode != null) throw new Error(`core exited ${core.exitCode}`);
        try {
          const response = await fetch(`http://127.0.0.1:${apiPort}/api/meta`);
          return response.ok ? ((await response.json()) as { epoch: string }) : null;
        } catch {
          return null;
        }
      });
    }

    function cli(args: string[], extra: Record<string, string> = {}) {
      const result = spawnSync(process.execPath, [CLI_DIST, ...args], {
        env: env(extra),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60_000,
      });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    }

    beforeAll(async () => {
      tmp = realpathSync(mkdtempSync("/tmp/ah-bp-"));
      home = join(tmp, "h");
      userHome = join(tmp, "user");
      mkdirSync(home, { mode: 0o700 });
      mkdirSync(userHome);
      sandbox = createSandbox("built-product");
      offset = await freeOffset();
      apiPort = BASE_API + offset;
      hookPort = BASE_HOOK + offset;
      // `claude --version` and `claude mcp get` (install, doctor) are not part of the stream-json
      // protocol the fake speaks: a wrapper answers them (no MCP server registered) and hands the
      // rest to the fake, run by this node.
      claudeWrapper = join(tmp, "claude");
      writeFileSync(
        claudeWrapper,
        `#!/bin/sh\ncase "$1" in --version) echo "2.1.333 (Claude Code)" ;; mcp) echo "No MCP server found" >&2; exit 1 ;; *) exec '${process.execPath}' '${FAKE_CLAUDE}' "$@" ;; esac\n`,
        { mode: 0o755 },
      );
      writeFileSync(
        join(home, "config.json"),
        JSON.stringify({
          claudeBin: claudeWrapper,
          launchTimeoutMs: 15_000,
          pollBusyMs: 60_000,
          pollIdleMs: 60_000,
          swttch: { registryDir: join(tmp, "no-registry") },
        }),
      );
      // A machine where nothing listens (the discard port).
      mkdirSync(join(home, "machines"), { mode: 0o700 });
      const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
      ]);
      writeFileSync(
        join(home, "machines", "pc.json"),
        JSON.stringify({
          version: 1,
          id: "pc",
          label: "PC",
          origin: "http://127.0.0.1:9",
          deviceId: "dev_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          privateKeyJwk: await crypto.subtle.exportKey("jwk", key.privateKey),
          coreId: "core_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          addedAt: "2026-12-22T10:00:00.000Z",
        }),
        { mode: 0o600 },
      );
    });

    afterAll(async () => {
      for (const pid of hostPids) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // gone
        }
      }
      if (core && core.exitCode === null && core.signalCode === null) core.kill("SIGKILL");
      await coreExit;
      rmSync(tmp, { recursive: true, force: true });
      sandbox?.remove();
    });

    let client: DeviceClient;
    let sessionId = "";
    let hostPid = 0;
    let firstEpoch = "";

    const hostLog = () =>
      readdirSync(join(home, "logs"))
        .filter((name) => name.startsWith(`host-${sessionId}-`))
        .flatMap((name) => readFileSync(join(home, "logs", name), "utf8").split("\n"))
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);

    const snapshot = async () =>
      Snapshot.parse(
        (await client.http({ method: "GET", url: "/api/v1/snapshot", token: client.token ?? "" }))
          .body,
      );

    it("boots from dist and listens on loopback only", async () => {
      startBuiltCore();
      firstEpoch = (await waitForCore()).epoch;
      expect(firstEpoch).toMatch(/^ep_/);
      if (process.platform === "linux" || process.platform === "darwin") {
        expect(listeningAddresses(core?.pid ?? 0).sort()).toEqual(
          [`127.0.0.1:${apiPort}`, `127.0.0.1:${hookPort}`, ...ipv6Loopback(apiPort)].sort(),
        );
      }
    });

    it("agent-hub status answers over the admin endpoint", () => {
      const result = cli(["status"]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(`pid      ${core?.pid}`);
      expect(result.stdout).toContain(`ports    api ${apiPort}, hook ${hookPort}`);
      expect(result.stdout).toContain(`epoch    ${firstEpoch}`);
    });

    it("a client pairs with a code from the admin endpoint and signs in", async () => {
      const code = AdminPairingCode.parse(
        (await adminRequest(join(home, "admin.sock"), "POST", "/admin/v1/pairing-codes")).body,
      );
      client = await DeviceClient.create(fetchHttp(`http://127.0.0.1:${apiPort}`));
      await client.pair(code.code, "Linux proof");
      await client.signIn();
      expect((await client.listDevices()).length).toBe(1);
    });

    it("the compiled core runs the link of a machine in its worker (FB-83)", async () => {
      const read = async () =>
        (await snapshot()).providers?.find((provider) => provider.id === "pc") ?? null;
      const machine = await until("the link's worker is on", 15_000, async () => {
        const provider = await read();
        return provider?.state === "on" ? provider.machine : null;
      });
      expect(machine).toMatchObject({ label: "PC", link: "connecting" });
    });

    it("a hub-launched session with the fake CLI runs two turns", async () => {
      const project = sandbox.dir("proj");
      const registered = await client.command("projects.register", {
        commandId: newCommandId(),
        path: project,
      });
      const { projectId } = ProjectsRegisterAccepted.parse(registered.body).result.project;
      const launched = await client.command("sessions.launch", {
        commandId: newCommandId(),
        projectId,
        prompt: "Hello",
        title: "Built product",
        // A temporary folder the real profile does not trust (FB-95).
        trustFolder: true,
      });
      expect(launched.status, JSON.stringify(launched.body)).toBe(200);
      sessionId = SessionsLaunchAccepted.parse(launched.body).result.sessionId;
      await until("first turn ends", 15_000, () =>
        hostLog().some((line) => line.event === "turn_ended"),
      );
      const started = hostLog().find((line) => line.event === "host_started");
      hostPid = Number(started?.pid);
      expect(hostPid).toBeGreaterThan(1);
      hostPids.add(hostPid);
      const sent = await client.command("sessions.sendMessage", {
        commandId: newCommandId(),
        sessionId,
        text: "Again",
      });
      expect(sent.status, JSON.stringify(sent.body)).toBe(200);
      await until(
        "second turn ends",
        15_000,
        () => hostLog().filter((line) => line.event === "turn_ended").length >= 2,
      );
      const session = (await snapshot()).sessions.find((s) => s.sessionId === sessionId);
      expect(session).toMatchObject({ origin: "hub", holder: "host", live: true });
    });

    it("the process probe reads this machine: a busy child shows CPU, the host shows its age", async () => {
      const table = createProcessTable();
      const burner = spawn(
        process.execPath,
        ["-e", "const end=Date.now()+700;while(Date.now()<end);setTimeout(()=>{},3000)"],
        { stdio: "ignore" },
      );
      try {
        await sleep(1000);
        const result = await table.snapshot();
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const row = result.rows.find((r) => r.pid === burner.pid);
        expect(row?.ppid).toBe(process.pid);
        expect(row?.cpuMs).toBeGreaterThan(300);
        expect(row?.cpuMs).toBeLessThan(5000);
        expect(row?.elapsedMs).toBeGreaterThanOrEqual(900);
        expect(row?.elapsedMs).toBeLessThan(30_000);
        const host = result.rows.find((r) => r.pid === hostPid);
        expect(host?.elapsedMs).toBeGreaterThan(500);
        expect(host?.cpuMs).toBeGreaterThanOrEqual(0);
        expect(result.rows.find((r) => r.pid === 1)).toBeDefined();
      } finally {
        burner.kill("SIGKILL");
        table.close();
      }
    });

    it("the core restarts on the same home and relinks the host that kept running", async () => {
      const first = core;
      first?.kill("SIGTERM");
      await coreExit;
      expect(alive(hostPid)).toBe(true);
      startBuiltCore();
      const meta = await waitForCore();
      expect(meta.epoch).not.toBe(firstEpoch);
      await client.signIn();
      await until("host relinked", 5000, async () => {
        const session = (await snapshot()).sessions.find((s) => s.sessionId === sessionId);
        return session?.holder === "host" && session.live === true && session.state === "idle";
      });
      const status = cli(["status"]);
      expect(status.status, status.stderr).toBe(0);
      expect(status.stdout).toContain(`pid      ${core?.pid}`);
      expect(alive(hostPid)).toBe(true);
    });

    it("agent-hub doctor is honest: the running core passes, what was never installed is not called installed", () => {
      const result = cli(["doctor"]);
      expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
      expect(result.stdout).toMatch(/^doctor: \d+ failed, \d+ warnings$/m);
      // Every line is a check line or its detail; no stack trace and no token or path of the temp home.
      expect(result.stderr).not.toMatch(/at .*\(.*:\d+:\d+\)/);
      expect(result.stdout).not.toContain(readFileSync(join(home, "host.token"), "utf8").trim());
      const json = cli(["doctor", "--json"]);
      expect(json.status).toBe(0);
      const parsed = JSON.parse(json.stdout) as {
        checks: Array<{ id: string; status: string; title: string }>;
      };
      const status = (id: string) => parsed.checks.find((c) => c.id === id)?.status;
      expect(status("core")).toBe("pass");
      // macOS also looks for Swttch (version unknown is a warning); the claude version is supported.
      expect(["pass", "warn"]).toContain(status("versions"));
      // This home has no hook block, shim or service: a pass there would be a false report.
      for (const id of ["install.block", "install.shim", "install.mcp"]) {
        expect(status(id), id).toBe("warn");
      }
      // X10 on a real system: the listener check reads `/proc` (Linux) or `lsof` (macOS).
      expect(status("remote.listen")).toBe("pass");
      if (process.platform === "linux") {
        const service = parsed.checks.find((c) => c.id === "install.launchagent");
        expect(service?.title).toMatch(/systemd/);
      }
      expect(parsed.checks.length).toBeGreaterThan(3);
      expect(parsed.checks.every((c) => ["pass", "warn", "fail", "skip"].includes(c.status))).toBe(
        true,
      );
    });

    it.skipIf(process.platform !== "linux")(
      "agent-hub install without systemd refuses with a clear text and writes nothing",
      async () => {
        // An empty PATH: no systemctl, as in a container without systemd.
        const bin = join(tmp, "bin-no-systemd");
        mkdirSync(bin);
        const installHome = join(tmp, "h-install");
        mkdirSync(installHome, { mode: 0o700 });
        writeFileSync(
          join(installHome, "config.json"),
          JSON.stringify({ claudeBin: claudeWrapper }),
        );
        const before = readdirSync(userHome, { recursive: true }).sort();
        const result = cli(["install", "--yes"], {
          PATH: bin,
          AGENT_HUB_HOME: installHome,
          AGENT_HUB_PORT_OFFSET: String(await freeOffset()),
        });
        expect(result.status).not.toBe(0);
        const text = `${result.stdout}${result.stderr}`;
        expect(text).toMatch(/systemctl --user is not reachable/);
        expect(text).toMatch(/start the core by hand/);
        expect(text).not.toMatch(/at .*\(.*:\d+:\d+\)/);
        expect(readdirSync(userHome, { recursive: true }).sort()).toEqual(before);
        expect(existsSync(join(userHome, ".config", "systemd"))).toBe(false);
      },
    );
  },
);
