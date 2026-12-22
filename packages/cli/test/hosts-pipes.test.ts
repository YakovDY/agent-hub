/**
 * FB-82 X8: hub agents on win32 (a win32 `Ipc` over Unix sockets here): found by the `host/*`
 * rows of `provider_state` in `hub.db` (never by a socket listing), reached through the token
 * handshake; a missing `hub.db` is no hosts, an unreadable one is an error.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { encodeFrame, LineSplitter } from "@agent-hub/session-host/protocol";
import { afterEach, beforeEach, expect, it } from "vitest";
import { pipeIpc } from "../../../test-support/pipe-ipc.ts";
import { listHosts, recordedHostAddresses } from "../src/install/hosts.ts";

const TOKEN = "h".repeat(43);
const A = "0b5f6c2e-1111-4111-8111-111111111111";
const B = "1c6a7d3f-2222-4222-8222-222222222222";

let dir: string;
const servers: Server[] = [];

beforeEach(() => {
  dir = mkdtempSync("/tmp/ah-hp-");
});
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  rmSync(dir, { recursive: true, force: true });
});

function seed(rows: Array<[string, unknown]>): string {
  const path = join(dir, "hub.db");
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE provider_state (provider TEXT NOT NULL, key TEXT NOT NULL, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (provider, key))",
  );
  for (const [key, value] of rows) {
    db.prepare("INSERT INTO provider_state VALUES ('claude', ?, ?, 1)").run(
      key,
      JSON.stringify(value),
    );
  }
  db.close();
  return path;
}

it("a missing hub.db is no hosts; an unreadable one is an error, never no hosts", () => {
  expect(recordedHostAddresses(join(dir, "none.db"))).toEqual([]);
  const junk = join(dir, "hub.db");
  writeFileSync(junk, "this is not a database".repeat(100));
  expect(() => recordedHostAddresses(junk)).toThrow(/cannot read/);
  const empty = join(dir, "empty.db");
  new DatabaseSync(empty).close();
  expect(() => recordedHostAddresses(empty)).toThrow(/cannot read/);
});

it("lists the hosts of the records through the handshake and ignores a dead pipe", async () => {
  const ipc = pipeIpc(dir);
  writeFileSync(join(dir, "host.token"), `${TOKEN}\n`);
  const live = ipc.newPipeName("host");
  const dead = ipc.newPipeName("host");
  const hubDb = seed([
    [`host/${A}`, { hostPid: 1, socketPath: live }],
    [`host/${B}`, { hostPid: 2, socketPath: dead }],
    ["host/bad id!", { socketPath: live }],
    ["hookFieldCensus", {}],
  ]);
  const server = ipc.createServer({
    address: live,
    token: TOKEN,
    onConnection: (socket) => {
      const splitter = new LineSplitter(
        () =>
          socket.write(
            encodeFrame({
              t: "ready",
              v: 1,
              hostVersion: "fake",
              sessionId: A,
              pid: 4321,
              claudePid: null,
              projectRoot: "/w/p",
              cwd: "/w/p",
              origin: "launch",
              startedAt: "2026-12-02T10:00:00.000Z",
              state: "idle",
              waitingFor: null,
              permissionMode: null,
              model: null,
              pending: [],
              lastTurn: null,
            } as never),
          ),
        () => {},
      );
      socket.on("data", (data: Buffer) => splitter.push(data));
      socket.on("error", () => {});
    },
  });
  servers.push(server);
  await ipc.listen(server, live);
  const hosts = await listHosts(join(dir, "hosts"), join(dir, "host.token"), 0, {
    ipc,
    hubDb,
    isAlive: () => true,
  });
  expect(hosts).toEqual([
    { sessionId: A, address: live, pid: 4321, projectRoot: "/w/p", unreachable: null },
  ]);
});

it("a host that does not hold our token is unreachable (unauthenticated)", async () => {
  const ipc = pipeIpc(dir);
  writeFileSync(join(dir, "host.token"), `${"x".repeat(43)}\n`);
  const live = ipc.newPipeName("host");
  const hubDb = seed([[`host/${A}`, { hostPid: 1, socketPath: live }]]);
  const server = ipc.createServer({ address: live, token: TOKEN, onConnection() {} });
  servers.push(server);
  await ipc.listen(server, live);
  const hosts = await listHosts(join(dir, "hosts"), join(dir, "host.token"), 0, {
    ipc,
    hubDb,
    isAlive: () => true,
  });
  expect(hosts).toEqual([
    { sessionId: A, address: live, pid: null, projectRoot: null, unreachable: "unauthenticated" },
  ]);
});

it("a record whose host pid is dead is not a host, with or without the token", async () => {
  const ipc = pipeIpc(dir);
  const live = ipc.newPipeName("host");
  const hubDb = seed([
    [`host/${A}`, { hostPid: 111, socketPath: live }],
    [`host/${B}`, { hostPid: 222, socketPath: ipc.newPipeName("host") }],
  ]);
  const isAlive = (pid: number) => pid === 111;
  // No host.token at all: every left-over record would otherwise count as a running host.
  const hosts = await listHosts(join(dir, "hosts"), join(dir, "host.token"), 0, {
    ipc,
    hubDb,
    isAlive,
  });
  expect(hosts.map((host) => host.sessionId)).toEqual([A]);
});
