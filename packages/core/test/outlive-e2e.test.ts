/**
 * Hub agents outlive the core (E02 story 3, criteria 1, 2, 3 and 8, fake-CLI layer): a spawned
 * dev core launches session hosts built from source with the fake CLI, then is killed with
 * `kill -9`. The hosts and their CLIs keep running and a running turn ends; a host that exits
 * while the core is down is found vanished. The core restarted on the same home links every
 * live host within 5 s of `/api/meta` (live, holder host, real state, a pending request as
 * waiting, the vanished one asleep with its host key deleted) and sent the hosts nothing but
 * `hello`; a dev clock jump re-reads the hosts and ends in `resync` with correct states.
 * An upgrade case (FB-49 P4b-3): a v24 store with open `hosts` rows and no host keys, as the
 * previous build left it, is migrated by 0025 and its running hosts relink.
 * Every host is stopped by the test.
 */
import { execFileSync } from "node:child_process";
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
import { connect } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  AdminPairingCode,
  ProjectsRegisterAccepted,
  type Session,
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
} from "./support/core-process.ts";
import { DeviceClient, fetchHttp, newCommandId } from "./support/device-client.ts";
import { createSandbox, type Sandbox } from "./support/sandbox.ts";

const FAKE_CLAUDE = fileURLToPath(
  new URL("../../session-host/test/fake-claude.mjs", import.meta.url),
);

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

interface WsSocket {
  frames: Array<{ op?: string }>;
  close(): void;
}

async function openSocket(apiPort: number, token: string): Promise<WsSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${apiPort}/api/v1/events`);
  const frames: Array<{ op?: string }> = [];
  ws.addEventListener("message", (event) => {
    const frame = JSON.parse(String(event.data)) as { op?: string };
    if (frame.op === "ping") ws.send(JSON.stringify({ op: "pong" }));
    frames.push(frame);
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", () => reject(new Error("socket error")));
  });
  ws.send(JSON.stringify({ op: "auth", token }));
  await until("ws ready", 5000, () => frames.some((f) => f.op === "ready"));
  return { frames, close: () => ws.close() };
}

/** Lines of a host's log (all dates). */
function hostLog(home: string, sessionId: string): Array<Record<string, unknown>> {
  const logs = join(home, "logs");
  return readdirSync(logs)
    .filter((name) => name.startsWith(`host-${sessionId}-`))
    .flatMap((name) => readFileSync(join(logs, name), "utf8").split("\n"))
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Says hello with the token and sends `stop` (the test stops a host itself). */
/** Retries while the host still holds the killed core's connection (`error: busy`). */
async function stopHostDirectly(socketPath: string, token: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((await stopHostOnce(socketPath, token)) !== "busy") return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the host stayed busy");
}

function stopHostOnce(socketPath: string, token: string): Promise<"sent" | "busy"> {
  return new Promise((resolve, reject) => {
    let received = "";
    const socket = connect({ path: socketPath });
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.write(`${JSON.stringify({ t: "hello", v: 1, token, coreEpoch: "test" })}\n`);
      socket.write(`${JSON.stringify({ t: "stop", id: "s1", interrupt: true })}\n`);
    });
    socket.on("data", (data: Buffer) => {
      received += data.toString();
    });
    socket.on("close", () => resolve(/"code":"busy"/.test(received) ? "busy" : "sent"));
  });
}

describe("hub agents outlive the core (spawned core, real host, fake CLI)", {
  timeout: 90_000,
}, () => {
  let root: string;
  let home: string;
  let sandbox: Sandbox;
  let agentsFile: string;
  let cores: CoreProcess[] = [];
  const hostPids = new Set<number>();
  /** Releases ports held between a kill and the restart (also on a failed assertion). */
  let heldPorts: (() => Promise<void>) | null = null;

  beforeEach(() => {
    root = realpathSync(mkdtempSync("/tmp/ah-oe-"));
    home = join(root, "h");
    mkdirSync(home);
    sandbox = createSandbox("outlive-e2e");
    agentsFile = join(root, "agents.json");
  });
  afterEach(async () => {
    await heldPorts?.();
    heldPorts = null;
    for (const pid of hostPids) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // gone
      }
    }
    hostPids.clear();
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

  function start(offset: number): CoreProcess {
    const core = startCore(home, offset, {
      dev: true,
      env: { FAKE_CLAUDE_AGENTS: agentsFile },
    });
    cores.push(core);
    return core;
  }

  async function bootFirst() {
    for (let attempt = 1; ; attempt += 1) {
      const offset = await freeOffset();
      writeFileSync(
        join(home, "config.json"),
        JSON.stringify({
          claudeBin: FAKE_CLAUDE,
          launchTimeoutMs: 15_000,
          // Only reconcile polls: the fake `agents` lists what the test writes.
          pollBusyMs: 60_000,
          pollIdleMs: 60_000,
          swttch: { registryDir: join(root, "no-registry") },
        }),
      );
      const core = start(offset);
      try {
        await waitForMeta(BASE_API + offset, core, 15_000);
        return { core, offset };
      } catch (error) {
        // Parallel test files pick offsets from one range; a lost race exits 75: pick again.
        if (attempt >= 3 || !String(error).includes("core exited 75")) throw error;
      }
    }
  }

  it("keeps hosts through kill -9, relinks them within 5 s of /api/meta, re-reads them on wake", async () => {
    const { core, offset } = await bootFirst();
    const apiPort = BASE_API + offset;
    const sock = join(home, "admin.sock");
    const code = AdminPairingCode.parse(
      (await adminRequest(sock, "POST", "/admin/v1/pairing-codes")).body,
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
    const session = async (id: string): Promise<Session | undefined> =>
      (await snapshot()).sessions.find((s) => s.sessionId === id);
    const launch = async (prompt: string) => {
      const answer = await client.command("sessions.launch", {
        commandId: newCommandId(),
        projectId,
        prompt,
      });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return SessionsLaunchAccepted.parse(answer.body).result.sessionId;
    };

    // Three hub agents: a 4 s turn, a pending permission request, one that exits while the
    // core is down.
    const turning = await launch("[[wait:4000]]");
    const asking = await launch("[[perm]]");
    const leaving = await launch("Hi");
    await until("asking waits", 5000, async () => (await session(asking))?.state === "waiting");
    await until("leaving idle", 5000, async () => (await session(leaving))?.state === "idle");
    const hostPidOf = (id: string) => {
      const started = hostLog(home, id).find((line) => line.event === "host_started");
      return Number(started?.pid);
    };
    const claudePidOf = (id: string) => {
      const spawned = hostLog(home, id).find((line) => line.event === "cli_spawned");
      return Number(spawned?.claudePid);
    };
    for (const id of [turning, asking, leaving]) hostPids.add(hostPidOf(id));
    // The poll lists the CLIs as `claude agents --json` does for SDK sessions.
    writeFileSync(
      agentsFile,
      JSON.stringify(
        [turning, asking].map((id) => ({
          pid: claudePidOf(id),
          cwd: project,
          kind: "interactive",
          startedAt: Date.now() - 5000,
          sessionId: id,
        })),
      ),
    );

    // Criterion 3: the hosts run in their own process groups, not the core's.
    for (const id of [turning, asking, leaving]) {
      expect(pgid(hostPidOf(id))).toBe(hostPidOf(id));
      expect(pgid(hostPidOf(id))).not.toBe(pgid(core.child.pid as number));
    }

    // Criterion 1: kill -9 the core mid-turn; hosts and CLIs keep running, the turn ends.
    core.child.kill("SIGKILL");
    await core.exit;
    const killedAt = Date.now();
    heldPorts = await holdPorts(offset);
    for (const id of [turning, asking, leaving]) {
      expect(alive(hostPidOf(id))).toBe(true);
      expect(alive(claudePidOf(id))).toBe(true);
    }
    expect(hostLog(home, turning).some((line) => line.event === "turn_ended")).toBe(false);
    await until("the turn ends without the core", 10_000, () =>
      hostLog(home, turning).some((line) => line.event === "turn_ended"),
    );
    // A host that exits while the core is down.
    const token = readFileSync(join(home, "host.token"), "utf8").trim();
    await stopHostDirectly(join(home, "hosts", `${leaving}.sock`), token);
    await until("leaving host gone", 10_000, () => !alive(hostPidOf(leaving)));
    expect(alive(hostPidOf(asking))).toBe(true);
    const commandsBefore = (id: string) =>
      hostLog(home, id).filter((line) => line.event === "command").length;
    const before = { turning: commandsBefore(turning), asking: commandsBefore(asking) };

    // Criterion 2: restart on the same home (and ports, held since the kill).
    await heldPorts?.();
    heldPorts = null;
    const restarted = start(offset);
    const restartedAt = Date.now();
    await waitForMeta(apiPort, restarted, 15_000);
    const metaAt = Date.now();
    await client.signIn();
    await until("hosts relinked with real states", 5000, async () => {
      const snap = await snapshot();
      const find = (id: string) => snap.sessions.find((s) => s.sessionId === id);
      return (
        find(turning)?.holder === "host" &&
        find(turning)?.state === "idle" &&
        find(turning)?.steer.message === true &&
        find(asking)?.holder === "host" &&
        find(asking)?.state === "waiting" &&
        find(leaving)?.state === "asleep"
      );
    });
    const restoreMs = Date.now() - metaAt;
    expect(restoreMs).toBeLessThan(5000);
    const snap = await snapshot();
    expect(snap.sessions.find((s) => s.sessionId === turning)).toMatchObject({
      live: true,
      holder: "host",
      origin: "hub",
      state: "idle",
    });
    expect(snap.sessions.find((s) => s.sessionId === asking)).toMatchObject({
      live: true,
      holder: "host",
      state: "waiting",
      waitingFor: "permission_prompt",
    });
    expect(snap.sessions.find((s) => s.sessionId === leaving)).toMatchObject({
      live: false,
      holder: "none",
      state: "asleep",
      steer: { continue: true },
    });
    // The core sent the hosts nothing but hello: no command reached them after the kill.
    expect(commandsBefore(turning)).toBe(before.turning);
    expect(commandsBefore(asking)).toBe(before.asking);
    for (const id of [turning, asking]) {
      const after = hostLog(home, id).filter((line) => Date.parse(String(line.at)) >= killedAt);
      expect(after.filter((line) => line.event === "command")).toEqual([]);
      expect(after.some((line) => line.event === "core_connected")).toBe(true);
    }
    // The vanished host's key is deleted; the live ones keep theirs (plugin storage, P4b-3).
    const db = new DatabaseSync(join(home, "hub.db"), { readOnly: true });
    try {
      const keys = (
        db
          .prepare("SELECT key FROM provider_state WHERE provider = 'claude' AND key LIKE 'host/%'")
          .all() as Array<{ key: string }>
      ).map((row) => row.key);
      expect(keys.sort()).toEqual([`host/${asking}`, `host/${turning}`].sort());
      const value = db
        .prepare("SELECT value_json FROM provider_state WHERE provider = 'claude' AND key = ?")
        .get(`host/${turning}`) as { value_json: string };
      expect(JSON.parse(value.value_json)).toMatchObject({
        hostPid: hostPidOf(turning),
        origin: "launch",
      });
    } finally {
      db.close();
    }

    // Criterion 8: a dev clock jump re-reads the hosts and ends in resync with correct states.
    const socket = await openSocket(apiPort, client.token ?? "");
    const from = socket.frames.length;
    const jumpedAt = Date.now();
    expect(await adminRequest(sock, "POST", "/admin/v1/debug/clock-jump", { ms: 60_000 })).toEqual({
      status: 202,
      body: {},
    });
    await until("resync after the wake", 5000, () =>
      socket.frames.slice(from).some((f) => f.op === "resync"),
    );
    expect(Date.now() - jumpedAt).toBeLessThan(5000);
    socket.close();
    const woke = await snapshot();
    expect(woke.sessions.find((s) => s.sessionId === turning)).toMatchObject({
      holder: "host",
      state: "idle",
      steer: { message: true, reason: null },
    });
    expect(woke.sessions.find((s) => s.sessionId === asking)).toMatchObject({
      holder: "host",
      state: "waiting",
    });
    // The wake re-read reconnected (a second hello after the restart's), still no command.
    for (const id of [turning, asking]) {
      const connects = hostLog(home, id).filter(
        (line) => line.event === "core_connected" && Date.parse(String(line.at)) >= restartedAt,
      );
      expect(connects.length).toBeGreaterThanOrEqual(2);
      expect(commandsBefore(id)).toBe(id === turning ? before.turning : before.asking);
    }
    expect(existsSync(join(home, "hosts", `${leaving}.sock`))).toBe(false);
  });

  it("upgrade: a v24 store with open hosts rows relinks the running hosts, keeps a removal, ends the dead one", async () => {
    const { core, offset } = await bootFirst();
    const apiPort = BASE_API + offset;
    const sock = join(home, "admin.sock");
    const code = AdminPairingCode.parse(
      (await adminRequest(sock, "POST", "/admin/v1/pairing-codes")).body,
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
    const session = async (id: string): Promise<Session | undefined> =>
      (await snapshot()).sessions.find((s) => s.sessionId === id);
    const launch = async (prompt: string) => {
      const answer = await client.command("sessions.launch", {
        commandId: newCommandId(),
        projectId,
        prompt,
      });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return SessionsLaunchAccepted.parse(answer.body).result.sessionId;
    };
    const idling = await launch("Hi");
    const asking = await launch("[[perm]]");
    const dead = await launch("Hi");
    await until("asking waits", 5000, async () => (await session(asking))?.state === "waiting");
    await until("idling idle", 5000, async () => (await session(idling))?.state === "idle");
    await until("dead idle", 5000, async () => (await session(dead))?.state === "idle");
    const hostPidOf = (id: string) =>
      Number(hostLog(home, id).find((line) => line.event === "host_started")?.pid);
    for (const id of [idling, asking, dead]) hostPids.add(hostPidOf(id));
    // The user removes the idle session; the host keeps running.
    const removal = await client.command("sessions.remove", {
      commandId: newCommandId(),
      sessionId: idling,
    });
    expect(removal.status, JSON.stringify(removal.body)).toBe(200);
    expect(await session(idling)).toBeUndefined();

    // The host keys are written behind (25 ms): wait until all three are stored before the kill.
    await until("host keys stored", 5000, () => {
      const reader = new DatabaseSync(join(home, "hub.db"), { readOnly: true });
      try {
        const row = reader
          .prepare(
            "SELECT COUNT(*) AS n FROM provider_state WHERE provider = 'claude' AND key LIKE 'host/%'",
          )
          .get() as { n: number };
        return row.n === 3;
      } finally {
        reader.close();
      }
    });
    core.child.kill("SIGKILL");
    await core.exit;
    heldPorts = await holdPorts(offset);
    const token = readFileSync(join(home, "host.token"), "utf8").trim();
    await stopHostDirectly(join(home, "hosts", `${dead}.sock`), token);
    await until("dead host gone", 10_000, () => !alive(hostPidOf(dead)));

    // Put the store back as the previous build left it: open `hosts` rows, no host keys, v24 (the restart then runs 0025 to 0028).
    const store = new DatabaseSync(join(home, "hub.db"));
    try {
      const keyed = store
        .prepare(
          "SELECT key, value_json FROM provider_state WHERE provider = 'claude' AND key LIKE 'host/%'",
        )
        .all() as Array<{ key: string; value_json: string }>;
      expect(keyed.map((row) => row.key).sort()).toEqual(
        [idling, asking, dead].map((id) => `host/${id}`).sort(),
      );
      // Schema 26 has no `hosts` table: make the one a build of schema 24 had (migration 0002).
      store.exec(
        `CREATE TABLE hosts (
           session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
           host_pid INTEGER NOT NULL, claude_pid INTEGER, socket_path TEXT NOT NULL,
           origin TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER, exit_reason TEXT
         ) STRICT`,
      );
      const insert = store.prepare(
        "INSERT INTO hosts (session_id, host_pid, claude_pid, socket_path, origin, started_at) VALUES (?, ?, ?, ?, ?, ?)",
      );
      for (const row of keyed) {
        const value = JSON.parse(row.value_json) as {
          hostPid: number;
          claudePid: number | null;
          socketPath: string;
          origin: string;
          startedAt: number;
        };
        insert.run(
          row.key.slice("host/".length),
          value.hostPid,
          value.claudePid,
          value.socketPath,
          value.origin,
          value.startedAt,
        );
      }
      store.exec("DELETE FROM provider_state WHERE provider = 'claude' AND key LIKE 'host/%'");
      // 0027 (FB-95), 0028 to 0030 (FB-83) add what the restart adds again.
      store.exec("DROP TABLE command_starts");
      store.exec("ALTER TABLE projects DROP COLUMN folder_trusted_at");
      store.exec("ALTER TABLE devices DROP COLUMN role");
      store.exec("ALTER TABLE devices DROP COLUMN rights");
      store.exec("DROP INDEX projects_owner_remote");
      store.exec("ALTER TABLE projects DROP COLUMN owner");
      store.exec("ALTER TABLE projects DROP COLUMN remote_id");
      store.exec("ALTER TABLE sessions DROP COLUMN created_at");
      store.exec("PRAGMA user_version = 24");
    } finally {
      store.close();
    }

    await heldPorts?.();
    heldPorts = null;
    const restarted = start(offset);
    await waitForMeta(apiPort, restarted, 15_000);
    await client.signIn();
    await until("running hosts relinked, the dead one asleep", 8000, async () => {
      const snap = await snapshot();
      const find = (id: string) => snap.sessions.find((s) => s.sessionId === id);
      return (
        find(asking)?.holder === "host" &&
        find(asking)?.state === "waiting" &&
        find(dead)?.state === "asleep"
      );
    });
    const snap = await snapshot();
    expect(snap.sessions.find((s) => s.sessionId === asking)).toMatchObject({
      live: true,
      holder: "host",
      steer: { stop: true },
    });
    expect(snap.sessions.find((s) => s.sessionId === dead)).toMatchObject({
      live: false,
      holder: "none",
      state: "asleep",
    });
    // The removal survived the relink: the idle session is still hidden, and its host still runs.
    expect(snap.sessions.find((s) => s.sessionId === idling)).toBeUndefined();
    expect(alive(hostPidOf(idling))).toBe(true);
    await until("the removed session's host is linked again", 8000, () => {
      const linked = hostLog(home, idling).filter((line) => line.event === "core_connected");
      return linked.length === 2;
    });
    expect(await session(idling)).toBeUndefined();

    await until("host keys settled", 5000, () => {
      const db = new DatabaseSync(join(home, "hub.db"), { readOnly: true });
      try {
        const keys = (
          db
            .prepare(
              "SELECT key FROM provider_state WHERE provider = 'claude' AND key LIKE 'host/%'",
            )
            .all() as Array<{ key: string }>
        ).map((row) => row.key);
        return (
          keys.includes(`host/${asking}`) &&
          keys.includes(`host/${idling}`) &&
          !keys.includes(`host/${dead}`)
        );
      } finally {
        db.close();
      }
    });
    const db = new DatabaseSync(join(home, "hub.db"), { readOnly: true });
    try {
      expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 32 });
      const removed = db
        .prepare("SELECT removed_at FROM sessions WHERE session_id = ?")
        .get(idling) as { removed_at: number | null };
      expect(removed.removed_at).not.toBeNull();
    } finally {
      db.close();
    }

    // The relinked host takes a message; the prompt is work, so the removed session comes back.
    const sent = await client.command("sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId: idling,
      text: "Again",
    });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    await until("the removed session works again", 5000, async () => {
      const again = await session(idling);
      return again?.holder === "host" && again.live === true;
    });
  });

  it("a wake during a launch in flight leaves the launch's link alone", async () => {
    const { offset } = await bootFirst();
    const apiPort = BASE_API + offset;
    const sock = join(home, "admin.sock");
    const code = AdminPairingCode.parse(
      (await adminRequest(sock, "POST", "/admin/v1/pairing-codes")).body,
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

    // The first turn starts 3 s after the message: the launch is in flight that long.
    const launching = client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId,
      prompt: "[[late-start:3000]] hi",
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await adminRequest(sock, "POST", "/admin/v1/debug/clock-jump", { ms: 60_000 })).toEqual({
      status: 202,
      body: {},
    });
    const answer = await launching;
    const acceptedAt = Date.now();
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const { sessionId } = SessionsLaunchAccepted.parse(answer.body).result;
    const lines = hostLog(home, sessionId);
    const hostPid = Number(lines.find((line) => line.event === "host_started")?.pid);
    const claudePid = Number(lines.find((line) => line.event === "cli_spawned")?.claudePid);
    hostPids.add(hostPid);

    // The wake reconcile ran while the launch was in flight.
    const coreLines = readdirSync(join(home, "logs"))
      .filter((name) => name.startsWith("core-"))
      .flatMap((name) => readFileSync(join(home, "logs", name), "utf8").split("\n"))
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(
      coreLines.some(
        (line) =>
          line.event === "reconcile_finished" &&
          line.trigger === "wake" &&
          Date.parse(String(line.at)) < acceptedAt,
      ),
    ).toBe(true);
    // The launch's link was not re-read: one connection up to the accept.
    expect(
      lines.filter(
        (line) => line.event === "core_connected" && Date.parse(String(line.at)) <= acceptedAt,
      ),
    ).toHaveLength(1);
    expect(alive(hostPid)).toBe(true);
    expect(alive(claudePid)).toBe(true);
    const snap = Snapshot.parse(
      (await client.http({ method: "GET", url: "/api/v1/snapshot", token: client.token ?? "" }))
        .body,
    );
    expect(snap.sessions.find((s) => s.sessionId === sessionId)).toMatchObject({
      live: true,
      holder: "host",
      steer: { message: true, stop: true, reason: null },
    });

    // The test stops the host itself.
    const stop = await client.command("sessions.stop", { commandId: newCommandId(), sessionId });
    expect(stop.status).toBe(200);
    await until("host and CLI gone", 10_000, () => !alive(hostPid) && !alive(claudePid));
  });
});
