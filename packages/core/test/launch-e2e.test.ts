/**
 * Launch through a spawned dev core, the session host built from source and the fake CLI
 * (E02 story 2, criteria 3, 6 and 9; the review's high-risk checks): the host runs in its own
 * process group, its CLI's env is clean although the core's env holds a parent Claude Code
 * session's variables, no hub secret is in argv or env, the socket is 0600 and refuses a frame
 * without the token, a second host for the session exits 75, the ingress answers a host
 * session's `PermissionRequest` with no decision, stop ends host and CLI within 10 s, a launch
 * whose CLI dies before init leaves nothing behind, and a stopped core leaves its hosts running.
 * (A missing `claudeBin` and the other failure stages are covered in `test/api/steer.test.ts`.)
 */
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AdminPairingCode,
  CommandRejected,
  ProjectsRegisterAccepted,
  SessionsLaunchAccepted,
  Snapshot,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  adminRequest,
  BASE_API,
  type CoreProcess,
  freeOffset,
  startCore,
  stopCore,
  waitForMeta,
} from "./support/core-process.ts";
import { DeviceClient, fetchHttp, newCommandId } from "./support/device-client.ts";
import { createSandbox, type Sandbox } from "./support/sandbox.ts";

const FAKE_CLAUDE = fileURLToPath(
  new URL("../../session-host/test/fake-claude.mjs", import.meta.url),
);
const HOST_MAIN = fileURLToPath(new URL("../../session-host/src/main.ts", import.meta.url));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function pgid(pid: number): number {
  return Number(
    execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).trim(),
  );
}

async function until(
  what: string,
  ms: number,
  check: () => boolean | Promise<boolean>,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Sends one line and resolves with the first line the socket answers. */
function firstAnswer(path: string, line: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const socket = connect({ path });
    let buffer = "";
    socket.once("error", reject);
    socket.once("connect", () => socket.write(`${line}\n`));
    socket.on("data", (chunk) => {
      buffer += String(chunk);
      const index = buffer.indexOf("\n");
      if (index >= 0) {
        socket.destroy();
        resolve(JSON.parse(buffer.slice(0, index)));
      }
    });
  });
}

describe("launch through a spawned core (real host, fake CLI)", { timeout: 90_000 }, () => {
  let root: string;
  let home: string;
  let sandbox: Sandbox;
  let core: CoreProcess | null = null;
  let recordPath: string;
  const hostPids = new Set<number>();

  /** Host PIDs from the core's log. */
  function loggedHostPids(): number[] {
    const logs = join(home, "logs");
    return readdirSync(logs)
      .filter((name) => name.startsWith("core-"))
      .flatMap((name) => readFileSync(join(logs, name), "utf8").split("\n"))
      .flatMap((line) => {
        if (!line.includes('"host_spawned"')) return [];
        const pid = (JSON.parse(line) as { hostPid?: number }).hostPid;
        return typeof pid === "number" ? [pid] : [];
      });
  }

  beforeEach(() => {
    root = realpathSync(mkdtempSync("/tmp/ah-le-"));
    home = join(root, "h");
    mkdirSync(home);
    sandbox = createSandbox("launch-e2e");
    recordPath = join(root, "cli-record.json");
  });
  afterEach(async () => {
    for (const pid of [...hostPids, ...(existsSync(join(home, "logs")) ? loggedHostPids() : [])]) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // gone
      }
    }
    if (core && core.child.exitCode === null && core.child.signalCode === null) {
      core.child.kill("SIGKILL");
      await core.exit;
    }
    core = null;
    rmSync(root, { recursive: true, force: true });
    sandbox.remove();
  });

  async function boot(config: Record<string, unknown> = {}) {
    // Parallel test files pick offsets from one range; a lost race exits 75: pick again.
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await bootOnce(config);
      } catch (error) {
        if (attempt >= 3 || !String(error).includes("core exited 75")) throw error;
      }
    }
  }

  async function bootOnce(config: Record<string, unknown>) {
    const offset = await freeOffset();
    const apiPort = BASE_API + offset;
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        claudeBin: FAKE_CLAUDE,
        launchTimeoutMs: 15_000,
        swttch: { registryDir: join(root, "no-registry") },
        ...config,
      }),
    );
    core = startCore(home, offset, {
      dev: true,
      env: {
        // A dev core started from inside a Claude Code session.
        CLAUDE_CODE_SESSION_ID: "parent-session-id",
        CLAUDE_CODE_MESSAGING_SOCKET: "/tmp/parent-messaging.sock",
        CLAUDE_CODE_MESSAGING_TOKEN: "parent-messaging-token",
        CLAUDECODE: "1",
        AGENT_HUB_X: "1",
        FAKE_CLAUDE_RECORD: recordPath,
      },
    });
    await waitForMeta(apiPort, core, 15_000);
    const code = AdminPairingCode.parse(
      (await adminRequest(join(home, "admin.sock"), "POST", "/admin/v1/pairing-codes")).body,
    );
    const client = await DeviceClient.create(fetchHttp(`http://127.0.0.1:${apiPort}`));
    await client.pair(code.code, "Test");
    await client.signIn();
    const project = sandbox.dir("proj");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: project,
    });
    const { projectId } = ProjectsRegisterAccepted.parse(registered.body).result.project;
    const snapshot = async () =>
      Snapshot.parse(
        (await client.http({ method: "GET", url: "/api/v1/snapshot", token: client.token ?? "" }))
          .body,
      );
    return { client, projectId, project, offset, snapshot };
  }

  it("launches detached and clean, guards its socket, stops within 10 s", async () => {
    // One core for the failure and the success path (fewer spawned cores racing for ports).
    const { client, projectId, project, snapshot } = await boot();

    // Criterion 9: a CLI that exits before the first turn fails at init and leaves nothing.
    const failed = await client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId,
      prompt: "Hi",
      model: "fake-exit-before-init",
    });
    expect(failed.status).toBe(502);
    expect(CommandRejected.parse(failed.body).error).toMatchObject({
      code: "launch_failed",
      details: { stage: "init" },
    });
    const failedPids = loggedHostPids();
    expect(failedPids).toHaveLength(1);
    await until("failed host gone", 5000, () => failedPids.every((pid) => !alive(pid)));
    expect(readdirSync(join(home, "hosts"))).toEqual([]);
    const answer = await client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId,
      prompt: "Hello",
      title: "Clean launch",
    });
    expect(answer.status).toBe(200);
    const { sessionId, session } = SessionsLaunchAccepted.parse(answer.body).result;
    expect(session).toMatchObject({
      origin: "hub",
      holder: "host",
      live: true,
      title: "Clean launch",
    });

    // Criterion 3: own process group, clean CLI env, no secret in argv or env.
    const record = JSON.parse(readFileSync(recordPath, "utf8")) as {
      argv: string[];
      env: Record<string, string>;
      ppid: number;
      cwd: string;
      pid: number;
    };
    const hostPid = record.ppid;
    hostPids.add(hostPid);
    expect(loggedHostPids()).toEqual([...failedPids, hostPid]);
    expect(pgid(hostPid)).toBe(hostPid);
    expect(pgid(hostPid)).not.toBe(pgid(core?.child.pid as number));
    expect(record.cwd).toBe(project);
    for (const key of Object.keys(record.env)) {
      expect(key).not.toMatch(
        /^(CLAUDE_CODE_SESSION_ID|CLAUDE_CODE_MESSAGING_|CLAUDECODE$|AGENT_HUB_)/,
      );
    }
    expect(record.env.CLAUDE_CODE_ENTRYPOINT).toBe("sdk-ts");
    expect(record.env.PWD).toBe(project);
    const hostToken = readFileSync(join(home, "host.token"), "utf8").trim();
    const hookToken = readFileSync(join(home, "hook.token"), "utf8")
      .trim()
      .split(" ")
      .at(-1) as string;
    for (const secret of [hostToken, hookToken]) {
      expect(JSON.stringify(record.argv)).not.toContain(secret);
      expect(JSON.stringify(record.env)).not.toContain(secret);
    }
    const hostCommand = execFileSync("ps", ["-o", "command=", "-p", String(hostPid)], {
      encoding: "utf8",
    });
    expect(hostCommand).toContain(`agent-hub-host ${sessionId.slice(0, 8)}`);
    expect(hostCommand).not.toContain(hostToken);

    const socketPath = join(home, "hosts", `${sessionId}.sock`);
    expect(statSync(socketPath).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, "hosts")).mode & 0o777).toBe(0o700);
    expect(
      await firstAnswer(
        socketPath,
        JSON.stringify({ t: "hello", v: 1, token: "wrong", coreEpoch: "x" }),
      ),
    ).toEqual({
      t: "error",
      code: "busy", // the core holds the one connection; a stranger never gets in
    });

    // A second host for the same session exits 75.
    const second = spawn(process.execPath, ["--conditions=development", HOST_MAIN], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    second.stdin.end(
      `${JSON.stringify({
        v: 1,
        sessionId,
        mode: "launch",
        projectRoot: project,
        cwd: project,
        claudeBin: FAKE_CLAUDE,
        hostsDir: join(home, "hosts"),
        tokenPath: join(home, "host.token"),
        idleStopMin: 60,
        logDir: join(home, "logs"),
      })}\n`,
    );
    expect(await new Promise((resolve) => second.once("exit", resolve))).toBe(75);
    expect(existsSync(socketPath)).toBe(true);

    // The ingress answers this session's PermissionRequest hook with no decision.
    const hook = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const request = httpRequest(
        {
          socketPath: join(home, "hook.sock"),
          method: "POST",
          path: "/hook/v1/PermissionRequest",
          headers: { authorization: `Bearer ${hookToken}`, "x-agent-hub-pid": String(record.pid) },
        },
        (response) => {
          let body = "";
          response.on("data", (chunk) => {
            body += String(chunk);
          });
          response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
        },
      );
      request.on("error", reject);
      request.end(
        JSON.stringify({
          hook_event_name: "PermissionRequest",
          session_id: sessionId,
          cwd: project,
          tool_name: "Bash",
        }),
      );
    });
    expect(hook).toEqual({ status: 204, body: "" });

    // Criterion 6: stop → host and CLI gone within 10 s, socket removed, asleep, continue.
    const started = Date.now();
    const stop = await client.command("sessions.stop", { commandId: newCommandId(), sessionId });
    expect(stop.status).toBe(200);
    await until("host and CLI gone", 10_000, () => !alive(hostPid) && !alive(record.pid));
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(existsSync(socketPath)).toBe(false);
    await until("asleep in the snapshot", 5000, async () => {
      const found = (await snapshot()).sessions.find((s) => s.sessionId === sessionId);
      return found?.state === "asleep" && found.steer.continue && !found.live;
    });
  });

  it("a stopped core leaves the host running; its socket refuses a frame without the token", async () => {
    const { client, projectId } = await boot();
    const answer = await client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId,
      prompt: "Hi",
    });
    const { sessionId } = SessionsLaunchAccepted.parse(answer.body).result;
    const socketPath = join(home, "hosts", `${sessionId}.sock`);
    // Stop the core: the host keeps running and accepts a new connection.
    expect(await stopCore(core as CoreProcess)).toBe(0);
    const record = JSON.parse(readFileSync(recordPath, "utf8")) as { ppid: number; pid: number };
    hostPids.add(record.ppid);
    expect(alive(record.ppid)).toBe(true);
    expect(alive(record.pid)).toBe(true);
    expect(existsSync(socketPath)).toBe(true);
    expect(
      await firstAnswer(
        socketPath,
        JSON.stringify({ t: "hello", v: 1, token: "wrong", coreEpoch: "x" }),
      ),
    ).toEqual({
      t: "error",
      code: "unauthenticated",
    });
    expect(await firstAnswer(socketPath, JSON.stringify({ t: "ping" }))).toEqual({
      t: "error",
      code: "unauthenticated",
    });
    // The test stops the host itself: hello with the token, then stop.
    const token = readFileSync(join(home, "host.token"), "utf8").trim();
    await new Promise<void>((resolve, reject) => {
      const socket = connect({ path: socketPath });
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.write(`${JSON.stringify({ t: "hello", v: 1, token, coreEpoch: "test" })}\n`);
        socket.write(`${JSON.stringify({ t: "stop", id: "s1", interrupt: true })}\n`);
      });
      socket.on("data", () => {});
      socket.on("close", () => resolve());
    });
    await until("host and CLI gone", 10_000, () => !alive(record.ppid) && !alive(record.pid));
    expect(existsSync(socketPath)).toBe(false);
  });
});
