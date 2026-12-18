import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "node:sqlite";
import { AdminPairingCode, ProjectsRegisterAccepted, Snapshot } from "@agent-hub/contract";
import { afterEach, beforeEach, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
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

const gated = posixOnly("sh claude stub, POSIX modes");

const INSIDE_ID = "aaaaaaaa-1111-4111-8111-111111111111";
const OUTSIDE_ID = "bbbbbbbb-2222-4222-8222-222222222222";

/** Every file under `dir`, recursively. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

async function until<T>(what: string, ms: number, probe: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

gated.describe("agents poll in a spawned core (fake claudeBin)", { timeout: 60_000 }, () => {
  let root: string;
  let home: string;
  let sandbox: Sandbox;
  let core: CoreProcess | null = null;

  beforeEach(() => {
    // Short path: a macOS Unix socket path is at most 103 bytes.
    root = mkdtempSync(join(tmpdir(), "ah-"));
    home = join(root, "h");
    sandbox = createSandbox("poll-e2e");
  });
  afterEach(async () => {
    if (core && core.child.exitCode === null && core.child.signalCode === null) {
      core.child.kill("SIGKILL");
      await core.exit;
    }
    core = null;
    rmSync(root, { recursive: true, force: true });
    sandbox.remove();
  });

  it("discovers a session under a registered root only, writes it through, fails and recovers health, and forgets a removed project", async () => {
    const offset = await freeOffset();
    const apiPort = BASE_API + offset;
    const project = sandbox.dir("proj");
    const outside = join(root, "outside-client");
    mkdirSync(outside);
    const rowsFile = join(root, "rows.json");
    const modeFile = join(root, "mode");
    const rows = [
      {
        pid: process.pid,
        cwd: join(project, "sub"),
        kind: "interactive",
        startedAt: Date.now(),
        sessionId: INSIDE_ID,
        status: "idle",
      },
      {
        pid: process.pid,
        cwd: outside,
        kind: "interactive",
        startedAt: Date.now(),
        sessionId: OUTSIDE_ID,
        name: "outside secret title",
        status: "busy",
      },
    ];
    sandbox.dir("proj/sub");
    writeFileSync(rowsFile, JSON.stringify(rows));
    writeFileSync(modeFile, "ok");
    const fakeClaude = join(root, "claude");
    writeFileSync(
      fakeClaude,
      `#!/bin/sh\n[ "$(cat '${modeFile}')" = ok ] || exit 7\ncat '${rowsFile}'\n`,
    );
    chmodSync(fakeClaude, 0o755);
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        claudeBin: fakeClaude,
        pollBusyMs: 200,
        pollIdleMs: 300,
        // Never the real Swttch registry.
        swttch: { registryDir: join(root, "no-registry") },
      }),
    );

    core = startCore(home, offset);
    await waitForMeta(apiPort, core);
    const code = AdminPairingCode.parse(
      (await adminRequest(join(home, "admin.sock"), "POST", "/admin/v1/pairing-codes")).body,
    );
    const client = await DeviceClient.create(fetchHttp(`http://127.0.0.1:${apiPort}`));
    await client.pair(code.code, "Test");
    await client.signIn();
    const snapshot = async () =>
      Snapshot.parse(
        (await client.http({ method: "GET", url: "/api/v1/snapshot", token: client.token ?? "" }))
          .body,
      );

    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: project,
    });
    const { projectId } = ProjectsRegisterAccepted.parse(registered.body).result.project;

    const found = await until("session in snapshot", 10_000, async () => {
      const snap = await snapshot();
      return snap.sessions.length > 0 ? snap : null;
    });
    expect(found.sessions.map((s) => [s.sessionId, s.projectId, s.relativeCwd, s.state])).toEqual([
      [INSIDE_ID, projectId, "sub", "idle"],
    ]);

    // Health: two failed polls in a row → failing; the next success → ok.
    writeFileSync(modeFile, "fail");
    await until("failing", 10_000, async () =>
      (await snapshot()).health.agentsPoll === "failing" ? true : null,
    );
    writeFileSync(modeFile, "ok");
    await until("ok again", 10_000, async () =>
      (await snapshot()).health.agentsPoll === "ok" ? true : null,
    );

    const dbPath = join(home, "hub.db");
    const readSessions = () => {
      const db = new Database(dbPath, { readOnly: true });
      try {
        return db.prepare("SELECT session_id, cwd FROM sessions").all() as Array<{
          session_id: string;
          cwd: string;
        }>;
      } finally {
        db.close();
      }
    };
    expect(readSessions()).toEqual([{ session_id: INSIDE_ID, cwd: join(project, "sub") }]);

    // Removal: the row goes with the project and the next polls do not bring it back.
    await client.command("projects.remove", { commandId: newCommandId(), projectId });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect((await snapshot()).sessions).toEqual([]);
    expect(readSessions()).toEqual([]);

    expect(await stopCore(core)).toBe(0);

    // The foreign row left no trace in the home: not in hub.db (WAL included) nor the logs.
    for (const file of filesUnder(home)) {
      const bytes = readFileSync(file);
      for (const secret of [OUTSIDE_ID, outside, "outside secret title"]) {
        expect(bytes.includes(Buffer.from(secret)), `${secret} in ${file}`).toBe(false);
      }
    }
    const log = filesUnder(join(home, "logs"))
      .map((file) => readFileSync(file, "utf8"))
      .join("");
    expect(log).toContain("agents_poll_failed");
    expect(log).toContain('"agentsPoll":"failing"');
    expect(log).not.toContain(project);
  });
});
