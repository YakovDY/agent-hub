import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { AdminStatus, Meta } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ipv6Loopback, listeningAddresses } from "../../../test-support/listening.ts";
import { adminRequest, freeOffset } from "./support/core-process.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const BASE_API = 47800;
const BASE_HOOK = 47801;

interface Core {
  child: ChildProcess;
  exit: Promise<number | null>;
  stderr: () => string;
}

function startCore(home: string, offset: number, extra: Record<string, string> = {}): Core {
  const child = spawn(process.execPath, ["--conditions=development", MAIN], {
    env: {
      ...process.env,
      AGENT_HUB_HOME: home,
      AGENT_HUB_PORT_OFFSET: String(offset),
      AGENT_HUB_DEV: "",
      ...extra,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const exit = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, exit, stderr: () => stderr };
}

async function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out: ${what}`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function getMeta(apiPort: number): Promise<Meta | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${apiPort}/api/meta`);
    return response.ok ? Meta.parse(await response.json()) : null;
  } catch {
    return null;
  }
}

async function waitForMeta(apiPort: number, core: Core, ms = 5000): Promise<Meta> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (core.child.exitCode !== null) {
      throw new Error(`core exited ${core.child.exitCode}: ${core.stderr()}`);
    }
    const meta = await getMeta(apiPort);
    if (meta) return meta;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`no /api/meta on ${apiPort} within ${ms} ms`);
}

function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen({ port, host: "127.0.0.1" }, () => server.close(() => resolve(true)));
  });
}

function readLogLines(home: string): Array<Record<string, unknown>> {
  const dir = join(home, "logs");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.startsWith("core-"))
    .flatMap((name) => readFileSync(join(dir, name), "utf8").split("\n").filter(Boolean))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** The status of a `SessionStart` posted to the hook socket. */
function hookStatus(socketPath: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { socketPath, method: "POST", path: "/hook/v1/SessionStart", headers, agent: false },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    request.on("error", reject);
    request.end(
      JSON.stringify({ hook_event_name: "SessionStart", session_id: "s", cwd: "/nowhere" }),
    );
  });
}

/** The status of `GET /api/meta` asked on `::1` with this `Host`. */
function metaStatusOn6(port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: "::1", port, path: "/api/meta", headers: { host }, agent: false },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    request.on("error", reject);
    request.end();
  });
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

const CLAUDE = "@agent-hub/provider-claude";

describe("agent-hub-core boot (real process)", { timeout: 30_000 }, () => {
  let root: string;
  let home: string;
  let offset: number;
  const cores: Core[] = [];

  function launch(extra: Record<string, string> = {}): Core {
    const core = startCore(home, offset, extra);
    cores.push(core);
    return core;
  }

  async function stop(core: Core): Promise<number | null> {
    core.child.kill("SIGTERM");
    return withTimeout(core.exit, 5000, "core exit after SIGTERM");
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "agent-hub-boot-"));
    home = join(root, "home");
    offset = await freeOffset();
  });

  afterEach(async () => {
    for (const core of cores.splice(0)) {
      if (core.child.exitCode === null && core.child.signalCode === null) {
        core.child.kill("SIGKILL");
        await core.exit;
      }
    }
    rmSync(root, { recursive: true, force: true });
  });

  it("replaces an older installed hook script and renews the token it exposed", async () => {
    const old = `Authorization: Bearer ${"a".repeat(43)}\n`;
    mkdirSync(join(home, "bin"), { recursive: true });
    writeFileSync(join(home, "bin", "agent-hub-hook"), "#!/bin/sh\n# older\n", { mode: 0o755 });
    writeFileSync(join(home, "hook.url"), "http://127.0.0.1:47801/hook/v1\n");
    writeFileSync(join(home, "hook.token"), old, { mode: 0o600 });
    const core = launch();
    await waitForMeta(BASE_API + offset, core, 15_000);
    expect(readFileSync(join(home, "bin", "agent-hub-hook"), "utf8")).toBe(
      readFileSync(new URL("../../hook-shim/agent-hub-hook", import.meta.url), "utf8"),
    );
    const renewed = readFileSync(join(home, "hook.token"), "utf8");
    expect(renewed).not.toBe(old);
    expect(await stop(core)).toBe(0);
    // The next start keeps the token.
    const again = launch();
    await waitForMeta(BASE_API + offset, again, 15_000);
    expect(readFileSync(join(home, "hook.token"), "utf8")).toBe(renewed);
    expect(await stop(again)).toBe(0);
  });

  it("serves one's own interface from config.json; an unusable folder never stops it (FB-106)", async () => {
    const ui = join(root, "ui");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "config.json"), JSON.stringify({ interfaceDir: ui }));
    const core = launch();
    await waitForMeta(BASE_API + offset, core, 15_000);
    const own = () => fetch(`http://localhost:${BASE_API + offset}/own/`);
    expect((await own()).status).toBe(503);
    await expect
      .poll(() => readLogLines(home).map((line) => line.event), { timeout: 10_000 })
      .toContain("interface_folder_unusable");
    mkdirSync(ui);
    writeFileSync(join(ui, "index.html"), "own page");
    const page = await own();
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("own page");
    expect(await stop(core)).toBe(0);
  });

  it("boots alone within 5 s on loopback with a migrated WAL store", async () => {
    const started = Date.now();
    const core = launch();
    const meta = await waitForMeta(BASE_API + offset, core);
    expect(Date.now() - started).toBeLessThanOrEqual(5000);

    const corePackage = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    expect(meta).toMatchObject({
      apiVersion: 1,
      minClientVersion: "0.1.0",
      coreVersion: corePackage.version,
      features: [
        "core-link-1",
        "core-control-1",
        "core-projects-1",
        "core-bytes-1",
        "core-gateway-1",
      ],
    });
    expect(meta.epoch).toMatch(/^ep_[0-9A-HJKMNP-TV-Z]{26}$/);

    const apiPort = BASE_API + offset;
    const hookPort = BASE_HOOK + offset;
    expect(readFileSync(join(home, "hook.url"), "utf8")).toBe("unix:hook.sock\n");
    expect(statSync(join(home, "hook.sock")).mode & 0o777).toBe(0o600);
    expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(existsSync(join(home, "logs"))).toBe(true);
    expect(existsSync(join(home, "backup", "hub-pre-0001.db"))).toBe(true);

    const lock = JSON.parse(readFileSync(join(home, "core.lock"), "utf8"));
    expect(lock).toEqual({
      pid: core.child.pid,
      epoch: meta.epoch,
      startedAt: expect.any(String),
      startTime: expect.any(String),
    });
    expect(
      execFileSync("/bin/ps", ["-o", "comm=", "-p", String(core.child.pid)], {
        encoding: "utf8",
      }).trim(),
    ).toBe("agent-hub-core");

    expect(listeningAddresses(core.child.pid ?? 0).sort()).toEqual(
      [`127.0.0.1:${apiPort}`, `127.0.0.1:${hookPort}`, ...ipv6Loopback(apiPort)].sort(),
    );
    // `localhost` may mean `::1`: the API answers there too, under the same Host rule.
    if (ipv6Loopback(apiPort).length > 0) {
      expect(await metaStatusOn6(apiPort, `localhost:${apiPort}`)).toBe(200);
      expect(await metaStatusOn6(apiPort, `[::1]:${apiPort}`)).toBe(421);
    }
    // The hook ingress is on the socket; it refuses a caller without the token. The token file
    // is one header line. The TCP hook port takes nothing.
    const sock = join(home, "hook.sock");
    expect(await hookStatus(sock, {})).toBe(401);
    const tokenLine = readFileSync(join(home, "hook.token"), "utf8");
    expect(tokenLine).toMatch(/^Authorization: Bearer [A-Za-z0-9_-]{43}\n$/);
    expect(statSync(join(home, "hook.token")).mode & 0o777).toBe(0o600);
    const authorization = tokenLine.trim().slice("Authorization: ".length);
    expect(await hookStatus(sock, { authorization })).toBe(204);
    const tcp = await fetch(`http://127.0.0.1:${hookPort}/hook/v1/SessionStart`, {
      method: "POST",
      headers: { authorization },
      body: "{}",
    });
    expect(tcp.status).toBe(404);

    const db = new Database(join(home, "hub.db"), { readOnly: true });
    try {
      expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 32 });
      expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
      const tables = db
        .prepare(
          "SELECT name, strict FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all();
      expect(tables).toEqual(
        [
          "artifacts",
          "attention_requests",
          "command_starts",
          "commands",
          "devices",
          "freshness_hourly",
          "hub_messages",
          "load_samples",
          "meta",
          "metric_events",
          "projects",
          "provider_state",
          "push_subscriptions",
          "session_setting_events",
          "session_settings",
          "sessions",
          "subagents",
          "uploads",
          "watchdog_events",
        ].map((name) => ({ name, strict: 1 })),
      );
    } finally {
      db.close();
    }
  });

  it("boot order: store → plugin prepare (hooks apply) → reconcile → admin → API → plugin start", async () => {
    const core = launch();
    await waitForMeta(BASE_API + offset, core);
    const deadline = Date.now() + 5000;
    let events: unknown[] = [];
    while (Date.now() < deadline) {
      events = readLogLines(home).map((line) => line.event);
      if (events.includes("provider_started")) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const at = (name: string) => events.indexOf(name);
    const order = [
      "core_starting",
      // The Claude plugin took the hook port (the second single-instance lock): hooks apply from here.
      "provider_prepared",
      "reconcile_started",
      "reconcile_finished",
      "admin_listening",
      "core_ready",
      // Schedulers start only after the API bound.
      "provider_started",
    ];
    for (const name of order) expect(at(name), `${name} logged`).toBeGreaterThanOrEqual(0);
    const positions = order.map(at);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    await stop(core);
  });

  it("boots without the Claude plugin when a v2 config does not connect it (AD-117)", async () => {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "config.json"), JSON.stringify({ configVersion: 2, providers: [] }));
    const core = launch();
    await waitForMeta(BASE_API + offset, core);
    const events = readLogLines(home).map((line) => line.event);
    expect(events).toContain("core_ready");
    expect(events).not.toContain("provider_prepared");
    // No hook port is bound and no hook.url is written: nothing connected owns hooks.
    expect(await canBind(BASE_HOOK + offset)).toBe(true);
    expect(existsSync(join(home, "hook.url"))).toBe(false);
    await stop(core);
  });

  it("after a rollback Swttch's newer record in `meta` wins; an odd unknown key is named (FB-94)", async () => {
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        claudeBin: "/usr/bin/false",
        swttch: { enabled: false, "my key": 1 },
      }),
    );
    const first = launch();
    await waitForMeta(BASE_API + offset, first);
    await stop(first);
    // What a release before FB-94 leaves: it wrote `meta` alone, the plugin's storage is older.
    const told = (action: string) =>
      JSON.stringify({ backends: [{ actions: [action], version: null }] });
    const db = new Database(join(home, "hub.db"));
    db.prepare(
      "INSERT OR REPLACE INTO provider_state (provider, key, value_json, updated_at) VALUES ('claude', 'swttchCapabilities', ?, 1)",
    ).run(told("older"));
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('swttch_capabilities', ?)").run(
      told("newer"),
    );
    db.close();
    const core = launch();
    await waitForMeta(BASE_API + offset, core);
    const census = await adminRequest(join(home, "admin.sock"), "GET", "/admin/v1/census");
    expect(census.body).toMatchObject({ swttch: { backends: [{ actions: ["newer"] }] } });
    expect(readLogLines(home)).toContainEqual(
      expect.objectContaining({ event: "config_unknown_key", key: "swttch.my_key" }),
    );
    await stop(core);
  });

  it("admin.sock answers as soon as /api/meta first does (admin binds first; 3 boots)", async () => {
    const apiPort = BASE_API + offset;
    const sock = join(home, "admin.sock");
    for (let boot = 1; boot <= 3; boot += 1) {
      const core = launch();
      const deadline = Date.now() + 10_000;
      let up = false;
      while (!up) {
        if (core.child.exitCode !== null) {
          throw new Error(`core exited ${core.child.exitCode}: ${core.stderr()}`);
        }
        if (Date.now() > deadline) throw new Error(`boot ${boot}: no /api/meta within 10 s`);
        try {
          up = (await fetch(`http://127.0.0.1:${apiPort}/api/meta`)).ok;
        } catch {
          // not up yet
        }
        if (!up) await new Promise((resolve) => setTimeout(resolve, 5));
      }
      // The first 200: the admin socket must already answer (no ENOENT or refusal).
      const status = await adminRequest(sock, "GET", "/admin/v1/status");
      expect(status.status, `boot ${boot}`).toBe(200);
      expect(AdminStatus.parse(status.body).ports.api).toBe(apiPort);
      expect(await stop(core), `boot ${boot} exit`).toBe(0);
      expect(existsSync(sock), `boot ${boot}: socket removed on stop`).toBe(false);
    }
  });

  it("refuses a second core with exit 75 while the first keeps serving", async () => {
    const first = launch();
    const meta = await waitForMeta(BASE_API + offset, first);
    const lockBefore = readFileSync(join(home, "core.lock"), "utf8");
    const hookUrlMtime = statSync(join(home, "hook.url")).mtimeMs;

    const second = launch();
    expect(await withTimeout(second.exit, 10_000, "second core exit")).toBe(75);
    expect(second.stderr()).toContain("another_core_running");

    expect(readFileSync(join(home, "core.lock"), "utf8")).toBe(lockBefore);
    expect(statSync(join(home, "hook.url")).mtimeMs).toBe(hookUrlMtime);
    expect(await getMeta(BASE_API + offset)).toEqual(meta);
  });

  it("exits 1 when the API port is taken, closing admin.sock and removing the lock", async () => {
    const blocker: Server = createServer();
    await new Promise<void>((resolve) =>
      blocker.listen({ port: BASE_API + offset, host: "127.0.0.1" }, resolve),
    );
    try {
      const core = launch();
      expect(await withTimeout(core.exit, 10_000, "core exit")).toBe(1);
      expect(existsSync(join(home, "admin.sock"))).toBe(false);
      expect(existsSync(join(home, "core.lock"))).toBe(false);
      // Admin first: the socket listened before the API port bind failed.
      const events = readLogLines(home).map((line) => line.event);
      expect(events).toContain("api_bind_failed");
      expect(events.indexOf("admin_listening")).toBeGreaterThanOrEqual(0);
      expect(events.indexOf("admin_listening")).toBeLessThan(events.indexOf("api_bind_failed"));
      expect(await canBind(BASE_HOOK + offset)).toBe(true);
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  it("exits 75 when the hook port is already bound", async () => {
    const blocker: Server = createServer();
    await new Promise<void>((resolve) =>
      blocker.listen({ port: BASE_HOOK + offset, host: "127.0.0.1" }, resolve),
    );
    // FB-94: the plugin writes `hook.url` only once its port is bound: the holder's line stays.
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "hook.url"), "the holder's line\n");
    try {
      const core = launch();
      expect(await withTimeout(core.exit, 10_000, "core exit")).toBe(75);
      expect(readFileSync(join(home, "hook.url"), "utf8")).toBe("the holder's line\n");
      expect(existsSync(join(home, "core.lock"))).toBe(false);
      expect(await canBind(BASE_API + offset)).toBe(true);
      // The Claude plugin's `prepare` fails with `lock_held` before anything else runs (AD-102).
      const events = readLogLines(home).map((line) => line.event);
      expect(events).toContain("hook_port_in_use");
      expect(events).not.toContain("reconcile_started");
      expect(events).not.toContain("provider_prepared");
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  it("replaces a stale lock (dead PID, or alive but not agent-hub-core) and starts", async () => {
    const dead = spawn(process.execPath, ["-e", ""]);
    await new Promise((resolve) => dead.on("exit", resolve));
    for (const pid of [dead.pid, process.pid]) {
      rmSync(home, { recursive: true, force: true });
      mkdirSync(home, { recursive: true });
      writeFileSync(
        join(home, "core.lock"),
        JSON.stringify({
          pid,
          epoch: "ep_01J00000000000000000000000",
          startedAt: "2026-01-01T00:00:00.000Z",
        }),
      );
      const core = launch();
      const meta = await waitForMeta(BASE_API + offset, core);
      const lock = JSON.parse(readFileSync(join(home, "core.lock"), "utf8"));
      expect(lock).toMatchObject({ pid: core.child.pid, epoch: meta.epoch });
      expect(await stop(core)).toBe(0);
    }
  });

  it("stops cleanly on POST /admin/v1/shutdown like on SIGTERM (X7)", async () => {
    const core = launch();
    const meta = await waitForMeta(BASE_API + offset, core);
    const sock = join(home, "admin.sock");
    const stoppedAfter = Date.now();
    const answer = await adminRequest(sock, "POST", "/admin/v1/shutdown");
    expect(answer.status).toBe(202);
    expect(answer.body).toEqual({ pid: core.child.pid, epoch: meta.epoch });
    expect(await withTimeout(core.exit, 5000, "core exit after shutdown")).toBe(0);
    expect(existsSync(join(home, "core.lock"))).toBe(false);
    expect(existsSync(sock)).toBe(false);
    const db = new Database(join(home, "hub.db"), { readOnly: true });
    try {
      const row = db
        .prepare("SELECT value FROM meta WHERE key = 'last_clean_shutdown_at'")
        .get() as { value: string };
      expect(Number(row.value)).toBeGreaterThanOrEqual(stoppedAfter);
    } finally {
      db.close();
    }
    const stopping = readLogLines(home).filter((line) => line.event === "core_stopping");
    expect(stopping).toHaveLength(1);
    expect(stopping[0]).toMatchObject({ signal: "admin" });
  });

  it("writes the start time into the lock (X7)", async () => {
    const first = launch();
    await waitForMeta(BASE_API + offset, first);
    const lock = JSON.parse(readFileSync(join(home, "core.lock"), "utf8"));
    expect(typeof lock.startTime).toBe("string");
    expect(lock.startTime.length).toBeGreaterThan(0);
  });

  it("stops cleanly on SIGTERM and gets a new epoch on restart", async () => {
    const first = launch();
    const before = await waitForMeta(BASE_API + offset, first);
    const token = readFileSync(join(home, "hook.token"), "utf8");
    const stoppedAfter = Date.now();
    expect(await stop(first)).toBe(0);

    expect(existsSync(join(home, "core.lock"))).toBe(false);
    expect(await canBind(BASE_API + offset)).toBe(true);
    expect(await canBind(BASE_HOOK + offset)).toBe(true);
    const db = new Database(join(home, "hub.db"), { readOnly: true });
    try {
      const row = db
        .prepare("SELECT value FROM meta WHERE key = 'last_clean_shutdown_at'")
        .get() as {
        value: string;
      };
      expect(Number(row.value)).toBeGreaterThanOrEqual(stoppedAfter);
    } finally {
      db.close();
    }

    const second = launch();
    const after = await waitForMeta(BASE_API + offset, second);
    expect(after.epoch).not.toBe(before.epoch);
    // The hook token survives a restart (the installed shims keep working).
    expect(readFileSync(join(home, "hook.token"), "utf8")).toBe(token);

    second.child.kill("SIGINT");
    expect(await withTimeout(second.exit, 5000, "core exit after SIGINT")).toBe(0);
    expect(existsSync(join(home, "core.lock"))).toBe(false);
  });

  it("exits non-zero on an invalid config.json before binding any port", async () => {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "config.json"), JSON.stringify({ apiPort: "x" }));
    const core = launch();
    const code = await withTimeout(core.exit, 10_000, "core exit");
    expect(code).not.toBe(0);
    expect([75, 78]).not.toContain(code);
    expect(readLogLines(home)).toContainEqual(
      expect.objectContaining({ event: "config_invalid", key: "apiPort" }),
    );
    expect(existsSync(join(home, "hook.url"))).toBe(false);
    expect(existsSync(join(home, "hub.db"))).toBe(false);
    expect(await canBind(BASE_API + offset)).toBe(true);
    expect(await canBind(BASE_HOOK + offset)).toBe(true);
  });

  describe("login shell PATH (posix)", () => {
    /** A fake login shell that prints one extra absolute entry between the core's markers. */
    function fakeShell(): string {
      const path = join(root, "fake-shell");
      writeFileSync(
        path,
        `#!/bin/sh\nopen=$(printf '%s' "$2" | sed -n "s/.*'\\(__AH_[0-9a-f]*_BEGIN__\\)'.*/\\1/p")\nclose=$(printf '%s' "$2" | sed -n "s/.*'\\(__AH_[0-9a-f]*_END__\\)'.*/\\1/p")\nprintf '%s' "$open/fake/nvm/bin$close"\n`,
        { mode: 0o755 },
      );
      return path;
    }
    const events = () => readLogLines(home).map((line) => line.event);

    it.skipIf(process.platform === "win32")(
      "applies it at start and logs the count only",
      async () => {
        const core = launch({ SHELL: fakeShell() });
        await waitForMeta(BASE_API + offset, core);
        const line = readLogLines(home).find((entry) => entry.event === "login_path_applied");
        expect(line).toMatchObject({ added: 1 });
        expect(JSON.stringify(line)).not.toContain("/fake/nvm/bin");
        await stop(core);
      },
    );

    it.skipIf(process.platform === "win32")(
      "is skipped for a dev core and with loginShellPath false",
      async () => {
        const dev = launch({ SHELL: fakeShell(), AGENT_HUB_DEV: "1" });
        await waitForMeta(BASE_API + offset, dev);
        expect(events()).not.toContain("login_path_applied");
        await stop(dev);
        rmSync(home, { recursive: true, force: true });
        mkdirSync(home, { recursive: true, mode: 0o700 });
        writeFileSync(join(home, "config.json"), JSON.stringify({ loginShellPath: false }));
        const off = launch({ SHELL: fakeShell() });
        await waitForMeta(BASE_API + offset, off);
        expect(events()).not.toContain("login_path_applied");
        expect(events()).not.toContain("login_path_failed");
        await stop(off);
      },
    );
  });

  it("req 8: exits non-zero on a watchdog config that cannot meet the flag band", async () => {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "config.json"), JSON.stringify({ watchdogFlagMs: 600000 }));
    const core = launch();
    const code = await withTimeout(core.exit, 10_000, "core exit");
    expect(code).not.toBe(0);
    expect([75, 78]).not.toContain(code);
    expect(readLogLines(home)).toContainEqual(
      expect.objectContaining({ event: "config_invalid", key: "watchdogFlagMs" }),
    );
    expect(existsSync(join(home, "hub.db"))).toBe(false);
  });

  it.each([
    ["at the top level", { pollBusyMs: 0 }, "pollBusyMs"],
    [
      "under providerOptions",
      { configVersion: 2, providers: [CLAUDE], providerOptions: { claude: { pollBusyMs: 0 } } },
      "providerOptions.claude.pollBusyMs",
    ],
  ])(
    "FB-94: a wrong setting of the plugin, %s, stops the core with its key",
    async (_at, config, key) => {
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "config.json"), JSON.stringify(config));
      const core = launch();
      expect(await withTimeout(core.exit, 10_000, "core exit")).toBe(1);
      expect(readLogLines(home)).toContainEqual(
        expect.objectContaining({ event: "config_invalid", key }),
      );
      expect(existsSync(join(home, "hook.url"))).toBe(false);
      expect(existsSync(join(home, "core.lock"))).toBe(false);
      expect(await canBind(BASE_HOOK + offset)).toBe(true);
    },
  );

  it("exits non-zero when admin.sock is a regular file, keeping the file and removing the lock", async () => {
    mkdirSync(home, { recursive: true });
    const sockPath = join(home, "admin.sock");
    writeFileSync(sockPath, "not a socket");
    const core = launch();
    const code = await withTimeout(core.exit, 10_000, "core exit");
    expect(code).toBe(1);
    expect(readFileSync(sockPath, "utf8")).toBe("not a socket");
    expect(existsSync(join(home, "core.lock"))).toBe(false);
    expect(readLogLines(home)).toContainEqual(
      expect.objectContaining({ event: "admin_bind_failed" }),
    );
    expect(await canBind(BASE_API + offset)).toBe(true);
    expect(await canBind(BASE_HOOK + offset)).toBe(true);
  });

  it("exits 78 on a store newer than the code and leaves it unchanged", async () => {
    mkdirSync(home, { recursive: true });
    const dbPath = join(home, "hub.db");
    const seed = new Database(dbPath);
    seed.exec("CREATE TABLE future (x INTEGER) STRICT; PRAGMA user_version = 99;");
    seed.close();
    const before = sha256(dbPath);

    const core = launch();
    expect(await withTimeout(core.exit, 10_000, "core exit")).toBe(78);
    expect(sha256(dbPath)).toBe(before);
    expect(readLogLines(home)).toContainEqual(
      expect.objectContaining({ event: "store_too_new", userVersion: 99 }),
    );
    expect(existsSync(join(home, "core.lock"))).toBe(false);
  });
});
