/**
 * FB-82 X7, real processes: a core and a host of the previous build (no start time in the lock
 * or the host record) are still recognised. A second core exits 75 while the first lives; after
 * the first dies, a new core relinks the host and the host record gains a start time.
 */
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
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  AdminPairingCode,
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
  holdPorts,
  startCore,
  waitForMeta,
  withTimeout,
} from "./support/core-process.ts";
import { DeviceClient, fetchHttp, newCommandId } from "./support/device-client.ts";
import { createSandbox, type Sandbox } from "./support/sandbox.ts";

const FAKE_CLAUDE = fileURLToPath(
  new URL("../../session-host/test/fake-claude.mjs", import.meta.url),
);

async function until(what: string, ms: number, check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function hostRecord(home: string, sessionId: string): Record<string, unknown> | null {
  const db = new DatabaseSync(join(home, "hub.db"), { readOnly: true });
  try {
    const row = db
      .prepare("SELECT value_json FROM provider_state WHERE provider = 'claude' AND key = ?")
      .get(`host/${sessionId}`) as { value_json: string } | undefined;
    return row ? (JSON.parse(row.value_json) as Record<string, unknown>) : null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

function hostPidOf(home: string, sessionId: string): number {
  const logs = join(home, "logs");
  const lines = readdirSync(logs)
    .filter((name) => name.startsWith(`host-${sessionId}-`))
    .flatMap((name) => readFileSync(join(logs, name), "utf8").split("\n"))
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { event?: string; pid?: number });
  return Number(lines.find((line) => line.event === "host_started")?.pid);
}

describe("identity of the core lock and the hosts (real processes)", { timeout: 90_000 }, () => {
  let root: string;
  let home: string;
  let sandbox: Sandbox;
  let cores: CoreProcess[] = [];
  let hostPid: number | null = null;
  let heldPorts: (() => Promise<void>) | null = null;

  beforeEach(() => {
    root = realpathSync(mkdtempSync("/tmp/ah-id-"));
    home = join(root, "h");
    mkdirSync(home);
    sandbox = createSandbox("identity-e2e");
  });
  afterEach(async () => {
    await heldPorts?.();
    heldPorts = null;
    if (hostPid !== null) {
      try {
        process.kill(-hostPid, "SIGKILL");
      } catch {
        // gone
      }
    }
    for (const core of cores) {
      if (core.child.exitCode === null && core.child.signalCode === null) {
        core.child.kill("SIGKILL");
        await core.exit;
      }
    }
    cores = [];
    rmSync(root, { recursive: true, force: true });
    sandbox.remove();
  });

  const start = (offset: number): CoreProcess => {
    const core = startCore(home, offset, { dev: true });
    cores.push(core);
    return core;
  };

  it("a previous-build lock holds a second core off (75); the host record gains a start time after a relink", async () => {
    const offset = await freeOffset();
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        claudeBin: FAKE_CLAUDE,
        launchTimeoutMs: 15_000,
        pollBusyMs: 60_000,
        pollIdleMs: 60_000,
        swttch: { registryDir: join(root, "no-registry") },
      }),
    );
    const first = start(offset);
    const apiPort = BASE_API + offset;
    await waitForMeta(apiPort, first, 15_000);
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
    const answer = await client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId,
      prompt: "Hi",
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const sessionId = SessionsLaunchAccepted.parse(answer.body).result.sessionId;
    const snapshot = async () =>
      Snapshot.parse(
        (await client.http({ method: "GET", url: "/api/v1/snapshot", token: client.token ?? "" }))
          .body,
      );
    await until("idle", 8000, async () => {
      const row = (await snapshot()).sessions.find((s) => s.sessionId === sessionId);
      return row?.state === "idle";
    });
    hostPid = hostPidOf(home, sessionId);
    // The new build wrote a start time into both.
    expect(typeof JSON.parse(readFileSync(join(home, "core.lock"), "utf8")).startTime).toBe(
      "string",
    );
    await until("record has a start time", 5000, () => {
      return typeof hostRecord(home, sessionId)?.startTime === "string";
    });

    // As the previous build left them: no start time in the lock, none in the record.
    const lock = JSON.parse(readFileSync(join(home, "core.lock"), "utf8"));
    delete lock.startTime;
    writeFileSync(join(home, "core.lock"), `${JSON.stringify(lock)}\n`);

    const second = start(offset);
    expect(await withTimeout(second.exit, 10_000, "second core exit")).toBe(75);
    expect(second.stderr()).toContain("another_core_running");
    expect(first.child.exitCode).toBeNull();

    first.child.kill("SIGKILL");
    await first.exit;
    heldPorts = await holdPorts(offset);
    const store = new DatabaseSync(join(home, "hub.db"));
    try {
      const row = store
        .prepare("SELECT value_json FROM provider_state WHERE provider = 'claude' AND key = ?")
        .get(`host/${sessionId}`) as { value_json: string };
      const value = JSON.parse(row.value_json);
      delete value.startTime;
      store
        .prepare("UPDATE provider_state SET value_json = ? WHERE provider = 'claude' AND key = ?")
        .run(JSON.stringify(value), `host/${sessionId}`);
    } finally {
      store.close();
    }
    expect(hostRecord(home, sessionId)?.startTime).toBeUndefined();

    await heldPorts?.();
    heldPorts = null;
    const third = start(offset);
    await waitForMeta(apiPort, third, 15_000);
    await client.signIn();
    await until("host relinked", 8000, async () => {
      const row = (await snapshot()).sessions.find((s) => s.sessionId === sessionId);
      return row?.holder === "host" && row.live === true;
    });
    await until("record gains a start time", 8000, () => {
      return typeof hostRecord(home, sessionId)?.startTime === "string";
    });
    expect(existsSync(join(home, "core.lock"))).toBe(true);
  });
});
