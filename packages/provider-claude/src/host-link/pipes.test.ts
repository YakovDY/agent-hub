/**
 * FB-82 X8: the Claude plugin's host links, watcher and launcher over named pipes (a win32
 * `Ipc` over Unix sockets here) against a small host stand-in made with `ipc.createServer`.
 * The real `HostServer` is not importable here; `session-host/test/server-pipes.test.ts` covers
 * it. Pipes have no files: the open host records give the ids and the addresses.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server, Socket } from "node:net";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createLogger } from "@agent-hub/core/internal/log";
import type { Ipc } from "@agent-hub/platform/ipc";
import type { HostSpec, ReadyFrame } from "@agent-hub/session-host/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pipeDial, pipeIpc } from "../../../../test-support/pipe-ipc.ts";
import { Launcher } from "../control/launcher.ts";
import { HostStore } from "../host-store.ts";
import { memoryStorage } from "../storage.ts";
import { HostLinks, LinkError } from "./link.ts";
import { HostWatcher, type OpenHost } from "./watch.ts";

const TOKEN = "p".repeat(43);
const S1 = "0b5f6c2e-1111-4111-8111-111111111111";
const S2 = "1c6a7d3f-2222-4222-8222-222222222222";
const ROOT = "/w/a";

let dir = "";
let ipc: Ipc;
const servers: Server[] = [];
const cleanup: Array<() => void> = [];
const log = createLogger({ dir: null, stderr: () => {} });

beforeEach(() => {
  dir = mkdtempSync("/tmp/ah-pp-");
  ipc = pipeIpc(dir);
});
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
  for (const server of servers.splice(0)) server.close();
  rmSync(dir, { recursive: true, force: true });
});

function ready(sessionId: string, pid: number): ReadyFrame {
  return {
    t: "ready",
    v: 1,
    hostVersion: "fake",
    sessionId,
    pid,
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

/** A host stand-in on a pipe: answers `hello` with `ready`; counts authenticated connections. */
async function pipeHost(sessionId: string, pid: number, token = TOKEN) {
  const address = ipc.newPipeName("host");
  const seen = { connections: 0, frames: [] as Array<Record<string, unknown>> };
  const server = ipc.createServer({
    address,
    token,
    onConnection: (socket: Socket) => {
      seen.connections += 1;
      socket.on("error", () => {});
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += String(chunk);
        for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
          const frame = JSON.parse(buffer.slice(0, i)) as Record<string, unknown>;
          buffer = buffer.slice(i + 1);
          seen.frames.push(frame);
          if (frame.t === "hello") socket.write(`${JSON.stringify(ready(sessionId, pid))}\n`);
        }
      });
    },
  });
  servers.push(server);
  await ipc.listen(server, address);
  return { address, seen };
}

function makeLinks(token = TOKEN) {
  const links = new HostLinks({
    token,
    ipc,
    coreEpoch: "ep",
    commandTimeoutMs: 1000,
    log,
    onSignal: () => {},
    timings: { aliveRecheckMs: 10 },
  });
  cleanup.push(() => links.closeAll());
  return links;
}

describe("HostLinks over pipes", () => {
  it("links a host that proves the token", async () => {
    const host = await pipeHost(S1, 4242);
    const link = await makeLinks().connect(S1, host.address, 4242, 2000);
    expect(link.hostPid).toBe(4242);
    expect(host.seen.frames[0]).toMatchObject({ t: "hello", token: TOKEN });
  });

  it("a squatter that does not hold the token is `unauthenticated`, a missing pipe `absent`", async () => {
    const squatter = await pipeHost(S1, 4242, "q".repeat(43));
    const error = await makeLinks()
      .connect(S1, squatter.address, 4242, 2000)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LinkError);
    expect((error as LinkError).code).toBe("unauthenticated");
    expect(squatter.seen.connections).toBe(0);
    const absent = await makeLinks()
      .connect(S1, ipc.newPipeName("host"), null, 2000)
      .catch((e: unknown) => e);
    expect((absent as LinkError).code).toBe("absent");
  });
});

describe("HostWatcher over pipes", () => {
  function watcher(
    open: OpenHost[],
    extra: Partial<ConstructorParameters<typeof HostWatcher>[0]> = {},
  ) {
    const links = makeLinks();
    const ended: Array<{ sessionId: string; reason: string }> = [];
    const w = new HostWatcher({
      hostsDir: join(dir, "no-such-hosts-dir"),
      ipc,
      links,
      onSignal: () => {},
      endHost: (sessionId, reason) => {
        ended.push({ sessionId, reason });
        const index = open.findIndex((row) => row.sessionId === sessionId);
        if (index >= 0) open.splice(index, 1);
      },
      openHosts: () => [...open],
      isLaunching: () => false,
      hostProcesses: async () => {
        throw new Error("ps must not run on pipes");
      },
      log,
      ...extra,
    });
    cleanup.push(() => w.stop());
    return { w, links, ended };
  }

  it("finds hosts by their records, never by files, and leaves a host without a record alone", async () => {
    const recorded = await pipeHost(S1, 4242);
    const unrecorded = await pipeHost(S2, 4243);
    const open: OpenHost[] = [
      { sessionId: S1, hostPid: 4242, startTime: "T", socketPath: recorded.address },
    ];
    const { w, links } = watcher(open, { identify: async () => "same" });
    expect(w.socketIds()).toEqual([S1]);
    await w.reconcileHosts("start", 2000);
    expect(links.get(S1)).toBeDefined();
    expect(links.get(S2)).toBeUndefined();
    expect(unrecorded.seen.connections).toBe(0);
  });

  it("starts without a directory watch (no hosts dir needed)", () => {
    const warned: string[] = [];
    const quiet = {
      ...log,
      warn: (event: string) => warned.push(event),
    } as typeof log;
    const { w } = watcher([], { log: quiet });
    w.start();
    expect(warned).not.toContain("host_watch_failed");
  });

  it("an unlinked record is a vanish candidate and the identity decides", async () => {
    const identities = new Map([
      [S1, "gone"],
      [S2, "same"],
    ]);
    const open: OpenHost[] = [
      { sessionId: S1, hostPid: 2 ** 22, startTime: "T", socketPath: ipc.newPipeName("host") },
      { sessionId: S2, hostPid: 2 ** 22 + 1, startTime: "T", socketPath: ipc.newPipeName("host") },
    ];
    const { w, ended } = watcher(open, {
      isAlive: () => true,
      identify: async (record) =>
        (identities.get(open.find((row) => row.hostPid === record.pid)?.sessionId ?? "") ??
          "unknown") as never,
    });
    await w.rescan();
    expect(ended).toEqual([{ sessionId: S1, reason: "vanished" }]);
  });
});

describe("Launcher over pipes", () => {
  function launcher(extra: Record<string, unknown> = {}) {
    const hosts = new HostStore(memoryStorage());
    const links = makeLinks();
    const l = new Launcher({
      db: {} as never,
      hosts,
      roster: { entry: () => undefined } as never,
      links,
      log,
      config: {
        claudeBin: process.execPath,
        maxHosts: 4,
        launchTimeoutMs: 1500,
        allowBypassLaunch: false,
        hostIdleStopMin: 60,
        sessionHostEntry: "/x/host.js",
      },
      paths: {
        hosts: join(dir, "hosts"),
        hostToken: join(dir, "host.token"),
        logs: join(dir, "logs"),
      },
      coreDev: false,
      onSignal: () => {},
      ipc,
      ...extra,
    } as never);
    return { l, hosts, links };
  }

  const probeOf = (l: Launcher, sessionId: string): Promise<string> =>
    (l as unknown as { probeSession(id: string): Promise<string> }).probeSession(sessionId);

  it("the continue guard reads the record: none is absent, a dead pid stale without connecting", async () => {
    const host = await pipeHost(S1, 4242);
    const { l, hosts } = launcher({ lifecycle: { isAlive: (pid: number) => pid === 4242 } });
    expect(await probeOf(l, S1)).toBe("absent");
    hosts.put(S1, {
      hostPid: 999_999,
      claudePid: null,
      socketPath: host.address,
      origin: "launch",
      startedAt: 1,
      startTime: null,
    });
    expect(await probeOf(l, S1)).toBe("stale");
    expect(host.seen.connections).toBe(0);
    hosts.put(S1, {
      hostPid: 4242,
      claudePid: null,
      socketPath: host.address,
      origin: "launch",
      startedAt: 1,
      startTime: null,
    });
    expect(await probeOf(l, S1)).toBe("live");
  });

  it.each([
    ["other", "stale"],
    ["gone", "stale"],
    ["same", "live"],
    ["unknown", "live"],
  ])(
    "a pipe whose peer does not prove the token: pid identity %s is %s",
    async (identity, result) => {
      const squatter = await pipeHost(S1, 4242, "q".repeat(43));
      const { l, hosts } = launcher({
        lifecycle: { isAlive: () => true, identify: async () => identity },
      });
      hosts.put(S1, {
        hostPid: 4242,
        claudePid: null,
        socketPath: squatter.address,
        origin: "launch",
        startedAt: 1,
        startTime: null,
      });
      expect(await probeOf(l, S1)).toBe(result);
    },
  );

  it.each([
    ["other", "stale"],
    ["gone", "stale"],
    ["same", "live"],
    ["unknown", "live"],
  ])(
    "a live pid whose pipe does not exist yet (host still starting): identity %s is %s",
    async (identity, result) => {
      const { l, hosts } = launcher({
        lifecycle: { isAlive: () => true, identify: async () => identity },
      });
      hosts.put(S1, {
        hostPid: 4242,
        claudePid: null,
        socketPath: ipc.newPipeName("host"),
        origin: "launch",
        startedAt: 1,
        startTime: null,
      });
      expect(await probeOf(l, S1)).toBe(result);
    },
  );

  it("puts the record before the spec reaches the host's stdin, and a failed launch deletes it", async () => {
    const stdin = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      pid: 31337,
      exitCode: null as number | null,
      signalCode: null,
      stdin,
      unref() {},
    });
    const recordAtSpec: unknown[] = [];
    const specs: HostSpec[] = [];
    const startAtExit: Array<string | null> = [];
    const { l, hosts } = launcher({
      lifecycle: {
        startTimeOf: async () => "T9",
        spawnDetached: () => child,
        killTree: async () => {
          child.exitCode = 0;
          child.emit("exit", 0);
          return true;
        },
      },
    });
    stdin.on("data", (chunk) => {
      recordAtSpec.push(hosts.get(S1));
      specs.push(JSON.parse(String(chunk)) as HostSpec);
      // The host dies before it ever listens.
      setTimeout(() => {
        startAtExit.push(hosts.get(S1)?.startTime ?? null);
        child.exitCode = 1;
        child.emit("exit", 1);
      }, 20);
    });
    const plan = {
      mode: "launch",
      projectRoot: ROOT,
      cwd: ROOT,
      firstMessage: "hi",
      title: null,
    };
    await expect(
      (l as unknown as { run(id: string, plan: unknown): Promise<void> }).run(S1, plan),
    ).rejects.toThrow();
    expect(specs).toHaveLength(1);
    const spec = specs[0] as HostSpec;
    expect(spec.endpoint).toMatch(/^\\\\\.\\pipe\\agent-hub-host-[0-9a-f]{64}$/);
    expect(recordAtSpec[0]).toMatchObject({ hostPid: 31337, socketPath: spec.endpoint });
    // The early record got its start time before any `ready`.
    expect(startAtExit).toEqual(["T9"]);
    expect(hosts.get(S1)).toBeNull();
    // No raw socket file is made or looked for.
    expect(pipeDial(dir)(spec.endpoint as string)).toContain(dir);
  });

  it.each([
    ["survives the kill: its record stays, so no second host starts", true],
    ["is gone: its record goes", false],
  ])("a failed launch whose host %s", async (_what, survives) => {
    const { l, hosts } = launcher({
      lifecycle: {
        isAlive: () => survives,
        identify: async () => "same",
        killTree: async () => false,
      },
    });
    const socketPath = ipc.newPipeName("host");
    hosts.put(S1, {
      hostPid: 31337,
      claudePid: null,
      socketPath,
      origin: "launch",
      startedAt: 1,
      startTime: "T9",
    });
    const child = { pid: 31337, exitCode: null, signalCode: null };
    await (l as unknown as { cleanup(...args: unknown[]): Promise<void> }).cleanup(
      S1,
      socketPath,
      child,
      Promise.resolve(),
      null,
    );
    expect(hosts.get(S1) !== null).toBe(survives);
    expect(await probeOf(l, S1)).toBe(survives ? "live" : "absent");
  });
});
