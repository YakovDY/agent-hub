/**
 * `agent-hub uninstall` with live hub agents (E02 story 3, criterion 9) on a temp `HOME` with
 * the recording `launchctl` stub and in-process fake session hosts on sockets under the state
 * dir (a short `/tmp` `AGENT_HUB_HOME`: socket paths ≤103 bytes). Without `--stop-hosts` the
 * hosts keep running, are printed (session id, pid, project root) and `hosts/`, `host.token`
 * and `logs/` stay; with it each gets `stop {interrupt: true}` and SIGTERM after the grace if
 * still alive. Stale sockets are ignored; an always-busy host is listed as unreachable.
 */
import { type ChildProcess, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Ipc } from "@agent-hub/platform/ipc";
import { stopHost } from "@agent-hub/provider-claude/setup/hosts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { pipeIpc } from "../../../test-support/pipe-ipc.ts";
import { posixOnly } from "../../../test-support/platform.ts";
import type { InstallContext } from "../src/install/context.ts";
import { run } from "../src/main.ts";
import { createTempHome, fakeIo, type TempHome, testContext } from "./install-support.ts";

const gated = posixOnly("launchctl stub and shell stubs");
const posix = posixOnly("Unix sockets and signals");

const CLAUDE = "@agent-hub/provider-claude";
const TOKEN = "t".repeat(43);
const ROOT = "/w/proj-a";
const A = "0b5f6c2e-1111-4111-8111-111111111111";
const B = "1c6a7d3f-2222-4222-8222-222222222222";
const C = "2d7b8e40-3333-4333-8333-333333333333";

type Frame = Record<string, unknown> & { t: string };

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A fake host: `ready` with the pid of a sleeper child; obeys `stop` unless told not to. */
class FakeHost {
  readonly frames: Frame[] = [];
  readonly proc: ChildProcess;
  private server: Server | null = null;
  private core: Socket | null = null;

  constructor(
    readonly path: string,
    readonly sessionId: string,
    readonly behaviour: "obey" | "ignore-stop" | "busy",
    /** FB-82 X8: a win32 `Ipc`; then `path` is the pipe name and the token handshake comes first. */
    private readonly ipc?: Ipc,
  ) {
    this.proc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
  }

  get pid(): number {
    return this.proc.pid as number;
  }

  listen(): Promise<void> {
    if (this.ipc) {
      const server = this.ipc.createServer({
        address: this.path,
        token: TOKEN,
        onConnection: (socket) => this.accept(socket),
      });
      this.server = server;
      return this.ipc.listen(server, this.path);
    }
    const server = createServer((socket) => this.accept(socket));
    this.server = server;
    return new Promise((resolve) => server.listen(this.path, () => resolve()));
  }

  get listening(): boolean {
    return this.server?.listening ?? false;
  }

  async close(): Promise<void> {
    this.core?.destroy();
    const server = this.server;
    this.server = null;
    if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (this.proc.exitCode === null && this.proc.signalCode === null) this.proc.kill("SIGKILL");
  }

  private accept(socket: Socket): void {
    socket.on("error", () => {});
    if (this.behaviour === "busy" || this.core !== null) {
      socket.resume();
      socket.end(`${JSON.stringify({ t: "error", code: "busy" })}\n`);
      return;
    }
    this.core = socket;
    socket.on("close", () => {
      if (this.core === socket) this.core = null;
    });
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += String(chunk);
      for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
        const frame = JSON.parse(buffer.slice(0, i)) as Frame;
        buffer = buffer.slice(i + 1);
        this.frames.push(frame);
        if (frame.t === "hello") {
          if (frame.token !== TOKEN) {
            socket.end(`${JSON.stringify({ t: "error", code: "unauthenticated" })}\n`);
            return;
          }
          socket.write(`${JSON.stringify(this.ready())}\n`);
        } else if (frame.t === "stop") {
          socket.write(
            `${JSON.stringify({ t: "ack", id: frame.id, ok: true, code: null, detail: null })}\n`,
          );
          if (this.behaviour === "obey") {
            this.proc.kill("SIGTERM");
            void this.close();
          }
        }
      }
    });
  }

  private ready(): Frame {
    return {
      t: "ready",
      v: 1,
      hostVersion: "fake",
      sessionId: this.sessionId,
      pid: this.pid,
      claudePid: null,
      projectRoot: ROOT,
      cwd: ROOT,
      origin: "launch",
      startedAt: "2026-12-02T10:00:00.000Z",
      state: "idle",
      waitingFor: null,
      permissionMode: null,
      model: null,
      pending: [],
      lastTurn: null,
    };
  }
}

/** A socket file nobody listens on (its listener was SIGKILLed). */
async function staleSocket(path: string): Promise<void> {
  const child = spawn(
    process.execPath,
    [
      "-e",
      `require("node:net").createServer().listen(${JSON.stringify(path)}, () => console.log("up"))`,
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  await new Promise<void>((resolve) => child.stdout?.once("data", () => resolve()));
  child.kill("SIGKILL");
  await new Promise((resolve) => child.once("exit", resolve));
}

async function until(what: string, check: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

gated.describe("agent-hub uninstall and live hub agents", { timeout: 30_000 }, () => {
  let t: TempHome;
  let stateDir: string;
  let hostsDir: string;
  let ctx: InstallContext;
  let fakes: FakeHost[];

  beforeEach(() => {
    t = createTempHome();
    stateDir = realpathSync(mkdtempSync("/tmp/ahu-"));
    hostsDir = join(stateDir, "hosts");
    mkdirSync(hostsDir, { mode: 0o700 });
    mkdirSync(join(stateDir, "logs"));
    writeFileSync(join(stateDir, "logs", "host-x.jsonl"), "{}\n");
    writeFileSync(join(stateDir, "hook.token"), "hook\n");
    writeFileSync(join(stateDir, "host.token"), `${TOKEN}\n`, { mode: 0o600 });
    writeFileSync(join(stateDir, "config.json"), "{}\n");
    ctx = testContext(t, 0, {
      env: { HOME: t.home, AGENT_HUB_HOME: stateDir, PATH: "/usr/bin:/bin" },
      hostStopGraceMs: 500,
    });
    fakes = [];
  });

  afterEach(async () => {
    for (const fake of fakes) await fake.close();
    rmSync(stateDir, { recursive: true, force: true });
    t.cleanup();
  });

  async function fake(sessionId: string, behaviour: FakeHost["behaviour"]): Promise<FakeHost> {
    const host = new FakeHost(join(hostsDir, `${sessionId}.sock`), sessionId, behaviour);
    fakes.push(host);
    await host.listen();
    return host;
  }

  async function cli(args: string[]) {
    const io = fakeIo();
    const code = await run(args, io.io, ctx);
    return { code, text: io.text() };
  }

  it("a second uninstall with --stop-hosts stops the hosts a first one left and removes the dir", async () => {
    const a = await fake(A, "obey");
    const first = await cli(["uninstall", "--yes"]);
    expect(first.code, first.text).toBe(0);
    expect(readdirSync(stateDir).sort()).toEqual(["host.token", "hosts", "logs"]);
    const second = await cli(["uninstall", "--yes", "--stop-hosts"]);
    expect(second.code, second.text).toBe(0);
    expect(second.text).toContain(`${A} pid ${a.pid} ${ROOT}: stopped`);
    await until("host gone", () => !alive(a.pid));
    expect(existsSync(stateDir)).toBe(false);
  });

  it("without --stop-hosts: hosts keep running, are printed, and hosts/, host.token, logs/ stay", async () => {
    const a = await fake(A, "obey");
    const b = await fake(B, "obey");
    await staleSocket(join(hostsDir, `${C}.sock`));
    const { code, text } = await cli(["uninstall", "--yes"]);
    expect(code, text).toBe(0);
    const plan = text.slice(0, text.indexOf("State dir:"));
    for (const host of [a, b]) {
      expect(plan).toContain(`${host.sessionId} pid ${host.pid} ${ROOT}`);
      expect(text.split(`${host.sessionId} pid ${host.pid} ${ROOT}`).length).toBe(3);
      expect(alive(host.pid)).toBe(true);
      expect(host.listening).toBe(true);
      expect(host.frames.map((f) => f.t)).toEqual(["hello", "hello"]);
    }
    expect(text).not.toContain(C);
    expect(text).toContain("Hub agents left running (2; --stop-hosts stops them)");
    expect(text).toContain(`Kept hosts/, host.token and logs/ in ${stateDir}`);
    expect(readdirSync(stateDir).sort()).toEqual(["host.token", "hosts", "logs"]);
    expect(existsSync(join(stateDir, "logs", "host-x.jsonl"))).toBe(true);
    expect(text).toContain("agent-hub is uninstalled.");
  });

  it("--stop-hosts: each host gets stop {interrupt: true}, SIGTERM after the grace if alive", async () => {
    const a = await fake(A, "obey");
    const b = await fake(B, "ignore-stop");
    const started = Date.now();
    const { code, text } = await cli(["uninstall", "--yes", "--stop-hosts"]);
    expect(code, text).toBe(0);
    expect(text).toContain("stop each (stop with interrupt, SIGTERM after 10 s)");
    for (const host of [a, b]) {
      expect(host.frames.filter((f) => f.t === "stop")).toEqual([
        expect.objectContaining({ t: "stop", interrupt: true }),
      ]);
      expect(host.frames.map((f) => f.t).filter((t) => t !== "hello" && t !== "stop")).toEqual([]);
    }
    expect(text).toContain(`${A} pid ${a.pid} ${ROOT}: stopped`);
    expect(text).toContain(`${B} pid ${b.pid} ${ROOT}: terminated`);
    await until("both gone", () => !alive(a.pid) && !alive(b.pid));
    expect(b.proc.signalCode).toBe("SIGTERM");
    expect(Date.now() - started).toBeGreaterThanOrEqual(500);
    expect(existsSync(stateDir)).toBe(false);
  });

  it("a host that stays busy is listed as unreachable and its files are kept", async () => {
    const busy = await fake(A, "busy");
    const { code, text } = await cli(["uninstall", "--yes", "--stop-hosts"]);
    expect(code, text).toBe(0);
    expect(text).toContain(`${A} (busy: another connection holds it)`);
    expect(text).toContain("unreachable: not stopped");
    expect(alive(busy.pid)).toBe(true);
    expect(readdirSync(stateDir).sort()).toEqual(["host.token", "hosts", "logs"]);
  });

  it("hosts started before Claude was taken out of `providers` are still found", async () => {
    writeFileSync(
      join(stateDir, "config.json"),
      JSON.stringify({ configVersion: 2, providers: [] }),
    );
    const a = await fake(A, "obey");
    const { code, text } = await cli(["uninstall", "--yes", "--stop-hosts"]);
    expect(code, text).toBe(0);
    expect(text).toContain(`${A} pid ${a.pid} ${ROOT}: stopped`);
    expect(existsSync(stateDir)).toBe(false);
  });

  it.each([
    ["no manifest", null, {}],
    ["a manifest that names no setup", [], { configVersion: 2, providers: [CLAUDE] }],
    ["Claude taken out of `providers`", [], { configVersion: 2, providers: [] }],
  ])(
    "Claude's setup cannot be loaded (%s): the agents are unknown, never none, and nothing is removed",
    async (_what, setups, config) => {
      writeFileSync(join(stateDir, "config.json"), `${JSON.stringify(config)}\n`);
      if (setups !== null) {
        writeFileSync(
          join(stateDir, "install-manifest.json"),
          JSON.stringify({
            version: "0.5.0",
            installedAt: "2026-12-22T10:00:00.000Z",
            label: "x",
            plistPath: join(t.root, "x.plist"),
            setups,
          }),
        );
      }
      const a = await fake(A, "obey");
      const before = readdirSync(stateDir).sort();
      ctx = {
        ...ctx,
        setupLoader: async () => {
          throw new Error("unbuilt");
        },
      };
      const { code, text } = await cli(["uninstall", "--yes", "--stop-hosts"]);
      expect(code, text).toBe(1);
      expect(text).toContain(`Hub agents: unknown for ${CLAUDE}`);
      expect(text).not.toContain("none running");
      expect(text).not.toContain("agent-hub is uninstalled.");
      expect(alive(a.pid)).toBe(true);
      expect(readdirSync(stateDir).sort()).toEqual(before);
    },
  );

  it("with no live host: nothing about hosts is kept", async () => {
    await staleSocket(join(hostsDir, `${C}.sock`));
    const { code, text } = await cli(["uninstall", "--yes"]);
    expect(code, text).toBe(0);
    expect(text).toContain("Hub agents: none running");
    expect(existsSync(stateDir)).toBe(false);
  });
});

gated.describe("uninstall with hosts on pipes (win32)", { timeout: 30_000 }, () => {
  let t: TempHome;
  let stateDir: string;
  let sockDir: string;
  let ctx: InstallContext;
  let host: FakeHost | null;

  beforeEach(async () => {
    t = createTempHome();
    stateDir = realpathSync(mkdtempSync("/tmp/ahup-"));
    sockDir = realpathSync(mkdtempSync("/tmp/ahus-"));
    mkdirSync(join(stateDir, "hosts"), { mode: 0o700 });
    mkdirSync(join(stateDir, "logs"));
    writeFileSync(join(stateDir, "hook.token"), "hook\n");
    writeFileSync(join(stateDir, "host.token"), `${TOKEN}\n`, { mode: 0o600 });
    const ipc = pipeIpc(sockDir);
    ctx = {
      ...testContext(t, 0, {
        env: { HOME: t.home, AGENT_HUB_HOME: stateDir, PATH: "/usr/bin:/bin" },
        hostStopGraceMs: 500,
      }),
      ipc,
    };
    host = new FakeHost(ipc.newPipeName("host"), A, "obey", ipc);
    await host.listen();
    const db = new DatabaseSync(join(stateDir, "hub.db"));
    db.exec(
      "CREATE TABLE provider_state (provider TEXT NOT NULL, key TEXT NOT NULL, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (provider, key))",
    );
    db.prepare("INSERT INTO provider_state VALUES ('claude', ?, ?, 1)").run(
      `host/${A}`,
      JSON.stringify({ hostPid: host.pid, socketPath: host.path }),
    );
    db.close();
  });
  afterEach(async () => {
    await host?.close();
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(sockDir, { recursive: true, force: true });
    t.cleanup();
  });

  async function cli(args: string[]) {
    const io = fakeIo();
    const code = await run(args, io.io, ctx);
    return { code, text: io.text() };
  }

  it("without --stop-hosts: hub.db*, hosts/, host.token and logs/ stay and the texts name them", async () => {
    const { code, text } = await cli(["uninstall", "--yes"]);
    expect(code, text).toBe(0);
    expect(text).toContain(`${A} pid ${host?.pid} ${ROOT}`);
    expect(text).toContain("remove all but hosts/, host.token, logs/, hub.db*)");
    expect(text).toContain(`Kept hosts/, host.token, logs/ and hub.db* in ${stateDir}`);
    expect(readdirSync(stateDir).sort()).toEqual(["hosts", "hub.db", "host.token", "logs"].sort());
    expect(host?.frames.filter((f) => f.t === "stop")).toEqual([]);
  });

  it("--keep-data with running hosts lists hub.db* once", async () => {
    const { text } = await cli(["uninstall", "--yes", "--keep-data"]);
    expect(text).toContain("remove all but hub.db*, backup/, hosts/, host.token, logs/)");
  });

  it("with --stop-hosts the host gets stop and the state dir goes", async () => {
    const { code, text } = await cli(["uninstall", "--yes", "--stop-hosts"]);
    expect(code, text).toBe(0);
    expect(host?.frames.filter((f) => f.t === "stop")).toEqual([
      expect.objectContaining({ t: "stop", interrupt: true }),
    ]);
    expect(text).toContain(`${A} pid ${host?.pid} ${ROOT}: stopped`);
    expect(existsSync(stateDir)).toBe(false);
  });
});

posix.describe(
  "X7: stopHost checks whose process it is before it signals",
  { timeout: 30_000 },
  () => {
    let dir: string;
    let hosts: string;
    let token: string;
    const fakes: FakeHost[] = [];

    beforeEach(() => {
      dir = realpathSync(mkdtempSync("/tmp/ahs-"));
      hosts = join(dir, "hosts");
      mkdirSync(hosts, { mode: 0o700 });
      token = join(dir, "host.token");
      writeFileSync(token, `${TOKEN}\n`, { mode: 0o600 });
    });
    afterEach(async () => {
      for (const fake of fakes.splice(0)) await fake.close();
      rmSync(dir, { recursive: true, force: true });
    });

    async function run(identity: string, platform = "darwin") {
      const host = new FakeHost(join(hosts, `${A}.sock`), A, "ignore-stop");
      fakes.push(host);
      await host.listen();
      const trees: Array<[number, string]> = [];
      const outcome = await stopHost(
        hosts,
        token,
        { sessionId: A, pid: host.pid, projectRoot: ROOT, unreachable: null },
        100,
        {
          isAlive: (pid: number) => alive(pid),
          startTimeOf: async () => "T1",
          identify: async () => identity,
          killTree: async (pid: number, signal: string) => {
            trees.push([pid, signal]);
            return true;
          },
        } as never,
        platform,
      );
      return { host, outcome, trees };
    }

    it("same: SIGTERM as before", async () => {
      const { host, outcome } = await run("same");
      expect(outcome).toBe("terminated");
      expect(host.proc.signalCode).toBe("SIGTERM");
    });

    it("other or gone: stopped, no signal", async () => {
      for (const identity of ["other", "gone"]) {
        const { host, outcome } = await run(identity);
        expect(outcome).toBe("stopped");
        expect(host.proc.signalCode).toBeNull();
        await host.close();
      }
    });

    it("unknown: still_running, no signal", async () => {
      const { host, outcome } = await run("unknown");
      expect(outcome).toBe("still_running");
      expect(host.proc.signalCode).toBeNull();
    });

    it("win32: the tree is killed with SIGKILL instead of SIGTERM", async () => {
      const { host, outcome, trees } = await run("same", "win32");
      expect(trees).toEqual([[host.pid, "SIGKILL"]]);
      expect(host.proc.signalCode).toBeNull();
      expect(outcome).toBe("still_running");
    });
  },
);
