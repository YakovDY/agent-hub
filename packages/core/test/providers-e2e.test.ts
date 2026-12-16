/**
 * FB-15: a spawned core with provider plugins: a good one, one whose `start` loops forever and
 * one that throws. The core answers as fast as without plugins, the good plugin's session is in
 * the snapshot with `provider: "demo"` and watch-only steer, the other two are logged as off,
 * and a session outside every root leaves no trace in a snapshot, the store or the logs.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "node:sqlite";
import {
  AdminPairingCode,
  AdminProviders,
  ProjectsRegisterAccepted,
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

describe("provider plugins in a spawned core", { timeout: 60_000 }, () => {
  let root: string;
  let home: string;
  let sandbox: Sandbox;
  let core: CoreProcess | null = null;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ah-"));
    home = join(root, "h");
    sandbox = createSandbox("providers-e2e");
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

  it("shows the good plugin's session, switches off the others and keeps outside sessions out", async () => {
    const offset = await freeOffset();
    const apiPort = BASE_API + offset;
    const project = sandbox.dir("proj");
    sandbox.dir("proj/sub");
    const outside = join(root, "outside-client");
    mkdirSync(outside);
    const plugins = join(root, "plugins");
    mkdirSync(plugins);
    const good = join(plugins, "good.mjs");
    writeFileSync(
      good,
      `export default {
  id: "demo", name: "Demo agent",
  start(ctx) {
    const send = (n) => {
      ctx.report({ type: "session", sessionId: "s1", cwd: ${JSON.stringify(join(project, "sub"))}, state: n % 2 ? "working" : "idle", title: "Demo work", tool: n % 2 ? "Edit" : null });
      ctx.report({ type: "session", sessionId: "out1", cwd: ${JSON.stringify(outside)}, state: "idle", title: "outside secret title" });
    };
    let n = 0;
    send(n++);
    setInterval(() => send(n++), 300);
  },
};\n`,
    );
    const looper = join(plugins, "looper.mjs");
    writeFileSync(
      looper,
      `export default { id: "looper", name: "Looper", start() { for (;;) {} } };\n`,
    );
    const thrower = join(plugins, "thrower.mjs");
    writeFileSync(
      thrower,
      `export default { id: "thrower", name: "Thrower", start() { throw new Error("boom"); } };\n`,
    );
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        claudeBin: "/usr/bin/false",
        pollBusyMs: 60_000,
        pollIdleMs: 60_000,
        swttch: { registryDir: join(root, "no-registry") },
        providers: [good, looper, thrower],
      }),
    );

    const started = Date.now();
    core = startCore(home, offset);
    await waitForMeta(apiPort, core);
    expect(Date.now() - started).toBeLessThan(5000);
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

    const found = await until("provider session", 10_000, async () => {
      const snap = await snapshot();
      return snap.sessions.length > 0 ? snap : null;
    });
    expect(found.sessions).toHaveLength(1);
    expect(found.sessions[0]).toMatchObject({
      sessionId: "demo:s1",
      provider: "demo",
      projectId,
      relativeCwd: "sub",
      title: "Demo work",
      live: true,
      steer: {
        message: false,
        interrupt: false,
        continue: false,
        stop: false,
        reason: "watch_only",
      },
    });

    // FB-49: Claude is listed first (a legacy config), then the three plugins in order.
    expect(found.providers?.map((p) => [p.id, p.state])).toContainEqual(["claude", "on"]);
    expect(found.providers?.find((p) => p.id === "demo")).toMatchObject({
      name: "Demo agent",
      capabilities: { sessions: true },
    });

    const readLog = () =>
      filesUnder(join(home, "logs"))
        .map((file) => readFileSync(file, "utf8"))
        .join("");
    await until("both off in the log", 15_000, async () => {
      const log = readLog();
      // By position: an error may overtake the plugin's hello, and then its id is unknown.
      return log.includes('"index":3') && log.includes('"reason":"start_timeout"') ? true : null;
    });
    const log = readLog();
    expect(log).toContain('"event":"provider_off"');
    // The index is the position in the effective `providers`, where Claude comes first.
    expect(log).toContain('"index":3');
    expect(log).toContain('"index":2');
    expect(log).not.toContain("boom");
    const admin = AdminProviders.parse(
      (await adminRequest(join(home, "admin.sock"), "GET", "/admin/v1/providers")).body,
    );
    expect(admin.providers.map((p) => [p.index, p.id, p.state])).toEqual([
      [0, "claude", "on"],
      [1, "demo", "on"],
      [2, "looper", "off"],
      [3, "thrower", "off"],
    ]);

    const db = new Database(join(home, "hub.db"), { readOnly: true });
    try {
      expect(db.prepare("SELECT session_id, provider FROM sessions").all()).toEqual([
        { session_id: "demo:s1", provider: "demo" },
      ]);
    } finally {
      db.close();
    }

    expect(await stopCore(core)).toBe(0);
    for (const file of filesUnder(home)) {
      const bytes = readFileSync(file);
      for (const secret of ["out1", outside, "outside secret title"]) {
        expect(bytes.includes(Buffer.from(secret)), `${secret} in ${file}`).toBe(false);
      }
    }
  });
});
