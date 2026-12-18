/**
 * Story 1.8 in a spawned core (criteria 1–6): a fake `claudeBin` lists a live `sleep` child
 * under a sandbox root, a temp Swttch registry holds a marker-token entry for it plus a
 * foreign entry, and a fake control route on an ephemeral port answers every action with the
 * `capabilities` reply (since E02 story 5 the case also sends one `send_message`; any 2xx is
 * accepted, the recorded replies are covered by `test/api/plugin.test.ts`). Never the real
 * registry, `~/.agent-hub` or ports 47800/47801.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "node:sqlite";
import {
  AdminPairingCode,
  ProjectsRegisterAccepted,
  type Session,
  Snapshot,
} from "@agent-hub/contract";
import { afterEach, beforeEach, expect, it } from "vitest";
import { macOnly } from "../../../test-support/platform.ts";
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

const gated = macOnly("Swttch (PhpStorm) sharing is macOS-only (U5), sh stub");

const INSIDE_ID = "cccccccc-1111-4111-8111-111111111111";
const FOREIGN_ID = "dddddddd-2222-4222-8222-222222222222";
const ACTIONS = [
  "interrupt",
  "send_message",
  "answer_tool",
  "activity",
  "set_model",
  "set_permission_mode",
  "rename",
  "start_session",
  "await_turn_end",
  "release",
];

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

interface ControlCall {
  method: string;
  url: string;
  token: string | undefined;
  body: string;
}

/** A fake Swttch backend: answers `capabilities` like 0.39.1 and records every request. */
async function startControlServer(): Promise<{
  server: Server;
  port: number;
  calls: ControlCall[];
}> {
  const calls: ControlCall[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      const token = request.headers["x-ccg-token"];
      calls.push({
        method: String(request.method),
        url: String(request.url),
        token: typeof token === "string" ? token : undefined,
        body,
      });
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ ok: true, actions: ACTIONS }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port, calls };
}

/** A paired, signed-in client with snapshot and a raw event socket. */
async function connectClient(home: string, apiPort: number) {
  const code = AdminPairingCode.parse(
    (await adminRequest(join(home, "admin.sock"), "POST", "/admin/v1/pairing-codes")).body,
  );
  const client = await DeviceClient.create(fetchHttp(`http://127.0.0.1:${apiPort}`));
  await client.pair(code.code, "Test");
  await client.signIn();
  const token = client.token ?? "";
  const snapshot = async () =>
    Snapshot.parse((await client.http({ method: "GET", url: "/api/v1/snapshot", token })).body);
  return { client, token, snapshot };
}

function openEvents(apiPort: number, token: string): Promise<{ frames: string[]; ws: WebSocket }> {
  const ws = new WebSocket(`ws://127.0.0.1:${apiPort}/api/v1/events`);
  const frames: string[] = [];
  return new Promise((resolve, reject) => {
    ws.addEventListener("message", (message) => {
      const text = String(message.data);
      frames.push(text);
      const frame = JSON.parse(text) as { op?: string };
      if (frame.op === "ready") resolve({ frames, ws });
      if (frame.op === "ping") ws.send(JSON.stringify({ op: "pong" }));
    });
    ws.addEventListener("open", () => ws.send(JSON.stringify({ op: "auth", token })));
    ws.addEventListener("error", () => reject(new Error("event socket error")));
  });
}

gated.describe("Swttch registry in a spawned core", { timeout: 90_000 }, () => {
  let root: string;
  let sandbox: Sandbox;
  let sleeper: ChildProcess;
  let control: Awaited<ReturnType<typeof startControlServer>>;
  const cores: CoreProcess[] = [];

  beforeEach(async () => {
    // Short path: a macOS Unix socket path is at most 103 bytes.
    root = mkdtempSync(join(tmpdir(), "ah-"));
    sandbox = createSandbox("swttch-e2e");
    sleeper = spawn("sleep", ["300"], { stdio: "ignore" });
    control = await startControlServer();
  });
  afterEach(async () => {
    for (const core of cores) {
      if (core.child.exitCode === null && core.child.signalCode === null) {
        core.child.kill("SIGKILL");
        await core.exit;
      }
    }
    cores.length = 0;
    sleeper.kill("SIGKILL");
    await new Promise<void>((resolve) => control.server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
    sandbox.remove();
  });

  async function boot(home: string, config: Record<string, unknown>) {
    const offset = await freeOffset();
    const apiPort = BASE_API + offset;
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "config.json"), JSON.stringify(config));
    const core = startCore(home, offset);
    cores.push(core);
    await waitForMeta(apiPort, core);
    return { core, apiPort };
  }

  it("marks the plugin session, steers it through the route, follows the entry and leaks nothing", async () => {
    const pid = sleeper.pid;
    if (pid === undefined) throw new Error("sleep did not start");
    const project = sandbox.dir("proj");
    const sub = sandbox.dir("proj/sub");
    const outside = join(root, "outside-client");
    mkdirSync(outside);
    const registryDir = join(root, "reg");
    mkdirSync(registryDir);
    const marker = `AHTOKEN${randomUUID().replaceAll("-", "")}`;
    const foreignToken = `AHFOREIGN${randomUUID().replaceAll("-", "")}`;
    const entryPath = join(registryDir, `${pid}.json`);
    writeFileSync(
      entryPath,
      JSON.stringify({
        pid,
        sessionId: INSIDE_ID,
        workingDir: sub,
        startedAt: Date.now(),
        owner: { pid: process.pid, argv1: "/fake/backend.js" },
        control: { port: control.port, token: marker },
      }),
    );
    writeFileSync(
      join(registryDir, `${process.pid}.json`),
      JSON.stringify({
        pid: process.pid,
        sessionId: FOREIGN_ID,
        workingDir: outside,
        startedAt: Date.now(),
        owner: { pid: process.pid, argv1: "/fake/backend.js" },
        control: { port: control.port, token: foreignToken },
      }),
    );
    const rowsFile = join(root, "rows.json");
    writeFileSync(
      rowsFile,
      JSON.stringify([
        {
          pid,
          cwd: sub,
          kind: "interactive",
          startedAt: Date.now(),
          sessionId: INSIDE_ID,
          status: "idle",
        },
      ]),
    );
    const fakeClaude = join(root, "claude");
    writeFileSync(fakeClaude, `#!/bin/sh\ncat '${rowsFile}'\n`);
    chmodSync(fakeClaude, 0o755);

    const home = join(root, "h");
    const { core, apiPort } = await boot(home, {
      claudeBin: fakeClaude,
      pollBusyMs: 200,
      pollIdleMs: 300,
      swttch: { registryDir },
    });
    const { client, token, snapshot } = await connectClient(home, apiPort);
    const events = await openEvents(apiPort, token);
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: project,
    });
    expect(registered.status).toBe(200);
    ProjectsRegisterAccepted.parse(registered.body);

    // Criterion 1 and 3: plugin/plugin, health ok, one capabilities call.
    const held = await until("plugin session", 10_000, async () => {
      const snap = await snapshot();
      const session = snap.sessions.find((s) => s.sessionId === INSIDE_ID);
      const called = control.calls.length > 0;
      return session?.holder === "plugin" && snap.health.swttch === "ok" && called ? snap : null;
    });
    expect(held.sessions.map((s: Session) => [s.sessionId, s.origin, s.holder])).toEqual([
      [INSIDE_ID, "plugin", "plugin"],
    ]);
    expect(control.calls.length).toBeGreaterThanOrEqual(1);
    for (const call of control.calls) {
      expect(call.method).toBe("POST");
      expect(call.url).toBe("/internal/session-control");
      expect(call.token).toBe(marker);
      expect(JSON.parse(call.body)).toEqual({ sessionId: INSIDE_ID, action: "capabilities" });
    }
    // Criterion 3: names only in meta.swttch_capabilities.
    const readStored = () => {
      const db = new Database(join(home, "hub.db"), { readOnly: true });
      try {
        const row = db.prepare("SELECT value FROM meta WHERE key = 'swttch_capabilities'").get() as
          | { value: string }
          | undefined;
        return row ? (JSON.parse(row.value) as { backends: Array<Record<string, unknown>> }) : null;
      } finally {
        db.close();
      }
    };
    const stored = await until("capabilities stored", 5000, async () => {
      const value = readStored();
      return value && value.backends.length > 0 ? value : null;
    });
    expect(stored.backends).toEqual([
      { ownerPid: process.pid, actions: ACTIONS, version: null, checkedAt: expect.any(String) },
    ]);

    // E02 story 5, criterion 1: a message to the plugin-held session reaches the route.
    const steerable = await until("steer.message", 5000, async () => {
      const session = (await snapshot()).sessions.find((s) => s.sessionId === INSIDE_ID);
      return session?.steer.message ? session : null;
    });
    expect(steerable.steer.message).toBe(true);
    const sent = await client.command("sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId: INSIDE_ID,
      text: "Hi through the plugin",
    });
    expect(sent.status).toBe(200);
    expect((sent.body as { result: { delivery: string } }).result.delivery).toBe("plugin");
    const lastCall = control.calls.at(-1);
    expect(lastCall?.token).toBe(marker);
    expect(JSON.parse(lastCall?.body ?? "{}")).toMatchObject({
      sessionId: INSIDE_ID,
      action: "send_message",
      text: "Hi through the plugin",
    });

    // Criterion 2: the entry goes → holder none within 5 s, origin stays plugin.
    unlinkSync(entryPath);
    const removedAt = Date.now();
    const released = await until("holder none", 5000, async () => {
      const session = (await snapshot()).sessions.find((s) => s.sessionId === INSIDE_ID);
      return session?.holder === "none" ? session : null;
    });
    expect(Date.now() - removedAt).toBeLessThanOrEqual(5000);
    expect(released.origin).toBe("plugin");
    const finalSnapshot = await snapshot();
    events.ws.close();

    expect(await stopCore(core)).toBe(0);
    // The backend went with its entry.
    expect(readStored()).toEqual({ backends: [] });

    // Criteria 5 and 6: neither the token nor the foreign entry leaves any trace.
    const wire = JSON.stringify([held, finalSnapshot, events.frames]);
    const secrets = [marker, foreignToken, FOREIGN_ID, outside];
    for (const secret of secrets) {
      expect(wire.includes(secret), `${secret} on the wire`).toBe(false);
      expect(core.stderr().includes(secret), `${secret} in stderr`).toBe(false);
    }
    for (const file of filesUnder(home)) {
      const bytes = readFileSync(file);
      for (const secret of secrets) {
        expect(bytes.includes(Buffer.from(secret)), `${secret} in ${file}`).toBe(false);
      }
    }
    expect(events.frames.some((f) => f.includes('"swttch":"ok"'))).toBe(true);
  });

  it("an empty registry dir is absent and enabled:false is disabled; discovery still works", async () => {
    const pid = sleeper.pid;
    if (pid === undefined) throw new Error("sleep did not start");
    const project = sandbox.dir("proj");
    const rowsFile = join(root, "rows.json");
    writeFileSync(
      rowsFile,
      JSON.stringify([
        {
          pid,
          cwd: project,
          kind: "interactive",
          startedAt: Date.now(),
          sessionId: INSIDE_ID,
          status: "idle",
        },
      ]),
    );
    const fakeClaude = join(root, "claude");
    writeFileSync(fakeClaude, `#!/bin/sh\ncat '${rowsFile}'\n`);
    chmodSync(fakeClaude, 0o755);
    const emptyDir = join(root, "empty-reg");
    mkdirSync(emptyDir);

    for (const [name, swttch, expected] of [
      ["absent", { registryDir: emptyDir }, "absent"],
      ["disabled", { enabled: false, registryDir: emptyDir }, "disabled"],
    ] as const) {
      const home = join(root, `h-${name}`);
      const { core, apiPort } = await boot(home, {
        claudeBin: fakeClaude,
        pollBusyMs: 200,
        pollIdleMs: 300,
        swttch,
      });
      const { client, snapshot } = await connectClient(home, apiPort);
      await client.command("projects.register", { commandId: newCommandId(), path: project });
      const snap = await until(`${name}: session listed`, 10_000, async () => {
        const s = await snapshot();
        return s.sessions.some((x) => x.sessionId === INSIDE_ID) ? s : null;
      });
      expect(snap.health.swttch).toBe(expected);
      expect(snap.sessions[0]).toMatchObject({ origin: "cli", holder: "none", live: true });
      expect(await stopCore(core)).toBe(0);
    }
    expect(control.calls).toEqual([]);
  });
});
