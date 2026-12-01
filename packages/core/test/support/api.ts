/** Builds the interface API on a temp store for `inject` and listened-server tests. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Meta } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { AuthState } from "../../src/api/auth/state.ts";
import type { WsTimings } from "../../src/api/events-socket.ts";
import { buildApi } from "../../src/api/server.ts";
import { type Change, Roster } from "../../src/domain/roster.ts";
import { applyAndCommit } from "../../src/domain/roster-sink.ts";
import type { Signal } from "../../src/domain/signals.ts";
import { EventBus } from "../../src/events/bus.ts";
import { createLogger, type Logger } from "../../src/log.ts";
import { type Db, openStore } from "../../src/store/db.ts";
import { listProjects } from "../../src/store/projects.ts";
import { type Http, injectHttp } from "./device-client.ts";

export const TEST_EPOCH = "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
/** A fake API port for `inject` tests; nothing binds it. */
export const FAKE_API_PORT = 48977;

export const META: Meta = {
  apiVersion: 1,
  minClientVersion: "0.1.0",
  coreVersion: "0.1.0",
  epoch: TEST_EPOCH,
};

export interface TestApi {
  app: FastifyInstance;
  db: Db;
  bus: EventBus;
  auth: AuthState;
  log: Logger;
  logLines: string[];
  dir: string;
  /** `Host` the guard accepts. */
  host: string;
  http: Http;
  clock: { now: number };
  /** The roster (no poller runs): feed it with `apply`. */
  roster: Roster;
  /** PIDs the roster's `isAlive` reports as alive (default: every PID). */
  deadPids: Set<number>;
  /** Applies a signal and commits it like the core's sink. */
  apply(signal: Signal): Change[];
  port: () => number;
  close(): Promise<void>;
}

export interface TestApiOptions {
  webDist?: string;
  allowedHosts?: string[];
  tokenTtlMs?: number;
  wsTimings?: Partial<WsTimings>;
  /** Use a controllable clock (starts at real now). */
  fakeClock?: boolean;
  /** Listen on 127.0.0.1:0 (for WebSocket tests). */
  listen?: boolean;
  /** `$HOME` for the project rules (default: a dir that is never registered). */
  homeDir?: string;
  rosterWindowMs?: number;
}

/** `Snapshot.core` the test API reports. */
export const TEST_CORE_STARTED_AT = "2026-12-01T10:00:00.000Z";

export async function createTestApi(options: TestApiOptions = {}): Promise<TestApi> {
  const dir = mkdtempSync(join(tmpdir(), "ah-api-"));
  const logLines: string[] = [];
  // Every level goes to `logLines` (mirrored), so tests can search the log for secrets.
  const capture: Logger = createLogger({
    dir: null,
    mirrorToStderr: true,
    stderr: (line) => logLines.push(line),
  });
  const db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
  const clock = { now: Date.now() };
  const now = options.fakeClock ? () => clock.now : Date.now;
  const bus = new EventBus({ epoch: TEST_EPOCH, now });
  const auth = new AuthState({
    db,
    bus,
    log: capture,
    now,
    ...(options.tokenTtlMs === undefined ? {} : { tokenTtlMs: options.tokenTtlMs }),
  });
  const deadPids = new Set<number>();
  const roster = new Roster({
    roots: () => listProjects(db).map((row) => ({ projectId: row.id, rootPath: row.rootPath })),
    isAlive: (pid) => !deadPids.has(pid),
    hookGraceMs: 1000,
    rosterWindowMs: options.rosterWindowMs ?? 48 * 3_600_000,
    log: capture,
  });
  let port = FAKE_API_PORT;
  const app = await buildApi({
    meta: () => META,
    log: capture,
    webDist: options.webDist ?? join(dir, "no-web"),
    db,
    bus,
    auth,
    apiPort: () => port,
    allowedHosts: options.allowedHosts ?? [],
    ...(options.wsTimings ? { wsTimings: options.wsTimings } : {}),
    projects: {
      homeDir: options.homeDir ?? join(dir, "home"),
      rosterWindowMs: options.rosterWindowMs ?? 48 * 3_600_000,
    },
    snapshotCore: () => ({
      version: META.coreVersion,
      startedAt: TEST_CORE_STARTED_AT,
      reconciledAt: TEST_CORE_STARTED_AT,
    }),
    health: () => roster.health,
    roster,
  });
  if (options.listen) {
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    port = typeof address === "object" && address ? address.port : 0;
  }
  const host = `localhost:${port}`;
  return {
    app,
    db,
    bus,
    auth,
    log: capture,
    logLines,
    dir,
    host,
    http: injectHttp(app, host),
    clock,
    roster,
    deadPids,
    apply: (signal) => applyAndCommit({ roster, db, bus, log: capture }, signal),
    port: () => port,
    async close() {
      auth.sockets.closeAll(1001, "test end");
      await app.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A paired and signed-in device through the admin path (`auth.createPairingCode`). */
export async function pairedDevice(api: TestApi, name = "Test device") {
  const { DeviceClient } = await import("./device-client.ts");
  const client = await DeviceClient.create(api.http);
  const code = api.auth.createPairingCode(api.port());
  await client.pair(code.code, name);
  await client.signIn();
  return client;
}
