/**
 * Live session hosts for `agent-hub uninstall` (E02 AD-47, story 3; the setup module's
 * `runningAgents` and `stopAgents` since FB-94 A3): finds the hosts under `<stateDir>/hosts/`,
 * reads each one's `ready` (connect + `hello` with `host.token`; `busy` is retried up to 3 s,
 * e.g. while a core still holds the link) and, for `stopAgents`, stops it:
 * `stop {interrupt: true}`, then SIGTERM to its pid after 10 s if still alive. Stale sockets
 * (refused, absent) are ignored. Nothing is sent but `hello` and `stop`.
 *
 * FB-82 X8, win32: there is no `*.sock` listing; the addresses are the `host/*` records of
 * `provider_state` in `hub.db` (read-only), and every connection first proves the host token.
 *
 * Runs in the CLI process only.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { Socket } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  RunningAgents,
  SetupContext,
  StoppedAgents,
} from "@agent-hub/contract/provider/setup";
import { ipc as defaultIpc, type Ipc } from "@agent-hub/platform/ipc";
import { createProcessLifecycle, type ProcessLifecycle } from "@agent-hub/platform/lifecycle";
import {
  encodeFrame,
  HOST_PROTOCOL_VERSION,
  HostSessionId,
  HostToCoreFrame,
  hostSocketName,
  LineSplitter,
  type ReadyFrame,
} from "@agent-hub/session-host/protocol";

/** How long `busy` is retried before a host counts as unreachable. */
export const HOST_BUSY_WINDOW_MS = 3_000;
const BUSY_RETRY_MS = 100;
const HELLO_MS = 2_000;
const ACK_MS = 5_000;
/** `stop` gets this long before the uninstaller sends SIGTERM. */
export const HOST_STOP_GRACE_MS = 10_000;
/** After SIGTERM, the uninstaller waits this long for the process to go. */
const TERM_WAIT_MS = 2_000;

export interface HostEntry {
  sessionId: string;
  /** The socket file, or on win32 the pipe name of the host's record. */
  address?: string;
  /** From `ready`; null when the host could not be reached. */
  pid: number | null;
  projectRoot: string | null;
  /** Why the host could not be read, or null when it answered `ready`. */
  unreachable: "busy" | "unauthenticated" | "timeout" | "error" | null;
}

type Probe =
  | {
      kind: "ready";
      ready: ReadyFrame;
      send: (frame: object) => void;
      close: () => void;
      next: () => Promise<HostToCoreFrame | null>;
    }
  | { kind: "stale" }
  | { kind: "unreachable"; why: NonNullable<HostEntry["unreachable"]> };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Session ids of the socket files in `hostsDir` (none when it is missing). */
export function hostSocketIds(hostsDir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(hostsDir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".sock"))
    .map((name) => name.slice(0, -".sock".length))
    .filter((id) => HostSessionId.safeParse(id).success)
    .sort();
}

/** Where the hosts are found and which transport reaches them. */
export interface HostSource {
  ipc?: Ipc;
  /** win32: the core's `hub.db`, whose `host/*` rows of `provider_state` hold the addresses. */
  hubDb?: string;
  /** win32: whether a recorded host pid is alive; a record of a dead one is not a host (default: the OS). */
  isAlive?: (pid: number) => boolean;
}

/**
 * The `host/*` records of the Claude plugin in `hub.db`, read-only: session id to pipe name.
 * A missing file is no hosts; a file that cannot be read is an error, never "no hosts".
 */
export function recordedHostAddresses(
  hubDb: string,
): Array<{ sessionId: string; address: string; hostPid: number | null }> {
  if (!existsSync(hubDb)) return [];
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(hubDb, { readOnly: true });
  } catch (error) {
    throw new Error(`cannot read ${hubDb} to find the hub agents: ${(error as Error).message}`);
  }
  try {
    const rows = db
      .prepare(
        "SELECT key, value_json FROM provider_state WHERE provider = 'claude' AND key LIKE 'host/%'",
      )
      .all() as Array<{ key: string; value_json: string }>;
    const found: Array<{ sessionId: string; address: string; hostPid: number | null }> = [];
    for (const row of rows) {
      const sessionId = row.key.slice("host/".length);
      if (!HostSessionId.safeParse(sessionId).success) continue;
      let address: unknown;
      let hostPid: unknown;
      try {
        const value = JSON.parse(row.value_json) as { socketPath?: unknown; hostPid?: unknown };
        address = value.socketPath;
        hostPid = value.hostPid;
      } catch {
        continue;
      }
      if (typeof address === "string" && address.length > 0) {
        found.push({
          sessionId,
          address,
          hostPid: typeof hostPid === "number" && Number.isInteger(hostPid) ? hostPid : null,
        });
      }
    }
    return found.sort((a, b) => (a.sessionId < b.sessionId ? -1 : 1));
  } catch (error) {
    throw new Error(`cannot read ${hubDb} to find the hub agents: ${(error as Error).message}`);
  } finally {
    db.close();
  }
}

/** Every host's session id and address: the `*.sock` listing on POSIX, the records on pipes. */
export function hostAddresses(
  hostsDir: string,
  source: HostSource = {},
): Array<{ sessionId: string; address: string }> {
  const ipc = source.ipc ?? defaultIpc;
  if (ipc.pipes) {
    if (source.hubDb === undefined) return [];
    // A record of a dead host is no host (it would keep every uninstall from clearing the state dir).
    const alive = source.isAlive ?? ((pid: number) => createProcessLifecycle().isAlive(pid));
    return recordedHostAddresses(source.hubDb)
      .filter((record) => record.hostPid === null || alive(record.hostPid))
      .map(({ sessionId, address }) => ({ sessionId, address }));
  }
  return hostSocketIds(hostsDir).map((sessionId) => ({
    sessionId,
    address: join(hostsDir, hostSocketName(sessionId)),
  }));
}

/** The host token, or null when the file is missing or empty. */
export function readHostToken(path: string): string | null {
  try {
    const token = readFileSync(path, "utf8").trim();
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

/** One connection: `hello` → `ready`, or why not. Keeps the connection open on `ready`. */
function probeOnce(socketPath: string, token: string, ipc: Ipc): Promise<Probe> {
  return new Promise((resolve) => {
    const frames: HostToCoreFrame[] = [];
    const waiters: Array<(frame: HostToCoreFrame | null) => void> = [];
    let settled = false;
    let closed = false;
    const finish = (probe: Probe) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (probe.kind !== "ready") socket.destroy();
      resolve(probe);
    };
    const timer = setTimeout(() => finish({ kind: "unreachable", why: "timeout" }), HELLO_MS);
    const splitter = new LineSplitter(
      (line) => {
        let parsed: ReturnType<typeof HostToCoreFrame.safeParse>;
        try {
          parsed = HostToCoreFrame.safeParse(JSON.parse(line));
        } catch {
          return;
        }
        if (!parsed.success) return;
        const frame = parsed.data;
        if (!settled) {
          if (frame.t === "error") {
            finish({
              kind: "unreachable",
              why:
                frame.code === "busy"
                  ? "busy"
                  : frame.code === "unauthenticated"
                    ? "unauthenticated"
                    : "error",
            });
          } else if (frame.t === "ready") {
            finish({
              kind: "ready",
              ready: frame,
              send: (out) => socket.write(encodeFrame(out as never)),
              close: () => socket.destroy(),
              next: () => {
                const queued = frames.shift();
                if (queued) return Promise.resolve(queued);
                if (closed) return Promise.resolve(null);
                return new Promise((done) => waiters.push(done));
              },
            });
          }
          return;
        }
        const waiter = waiters.shift();
        if (waiter) waiter(frame);
        else frames.push(frame);
      },
      () => {},
    );
    // Pipes: `onReady` comes after the token handshake; POSIX: on `connect`.
    const socket: Socket = ipc.connect(socketPath, token, () => {
      socket.on("data", (data: Buffer) => splitter.push(data));
      socket.write(
        encodeFrame({ t: "hello", v: HOST_PROTOCOL_VERSION, token, coreEpoch: "uninstall" }),
      );
    });
    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") finish({ kind: "stale" });
      else if (error.code === "EPEERAUTH") finish({ kind: "unreachable", why: "unauthenticated" });
      else finish({ kind: "unreachable", why: "error" });
    });
    socket.on("close", () => {
      closed = true;
      for (const waiter of waiters.splice(0)) waiter(null);
      finish({ kind: "unreachable", why: "error" });
    });
  });
}

/** `probeOnce`, retrying `busy` every 100 ms within `busyWindowMs`. */
async function probe(
  socketPath: string,
  token: string,
  busyWindowMs: number,
  ipc: Ipc,
): Promise<Probe> {
  const deadline = Date.now() + busyWindowMs;
  for (;;) {
    const result = await probeOnce(socketPath, token, ipc);
    if (result.kind !== "unreachable" || result.why !== "busy") return result;
    if (Date.now() + BUSY_RETRY_MS > deadline) return result;
    await sleep(BUSY_RETRY_MS);
  }
}

/**
 * The live hosts under `hostsDir` (stale sockets left out). Without a token every socket that
 * accepts a connection counts as `unauthenticated`.
 */
export async function listHosts(
  hostsDir: string,
  tokenPath: string,
  busyWindowMs = HOST_BUSY_WINDOW_MS,
  source: HostSource = {},
): Promise<HostEntry[]> {
  const token = readHostToken(tokenPath) ?? "";
  const ipc = source.ipc ?? defaultIpc;
  const found = await Promise.all(
    hostAddresses(hostsDir, source).map(
      async ({ sessionId, address }): Promise<HostEntry | null> => {
        const result = await probe(address, token, busyWindowMs, ipc);
        if (result.kind === "stale") return null;
        if (result.kind === "unreachable") {
          return { sessionId, address, pid: null, projectRoot: null, unreachable: result.why };
        }
        result.close();
        return {
          sessionId,
          address,
          pid: result.ready.pid,
          projectRoot: result.ready.projectRoot,
          unreachable: null,
        };
      },
    ),
  );
  return found.filter((entry): entry is HostEntry => entry !== null);
}

async function waitGone(
  pid: number,
  ms: number,
  alive: (pid: number) => boolean,
): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (alive(pid)) {
    if (Date.now() >= deadline) return false;
    await sleep(100);
  }
  return true;
}

export type StopOutcome = "stopped" | "terminated" | "still_running" | "unreachable";

/**
 * Stops one host: `stop {interrupt: true}` over its socket, SIGTERM to its pid after
 * `graceMs` if it is still alive.
 */
export async function stopHost(
  hostsDir: string,
  tokenPath: string,
  entry: HostEntry,
  graceMs = HOST_STOP_GRACE_MS,
  lifecycle: ProcessLifecycle = createProcessLifecycle(),
  platform: string = process.platform,
  ipc: Ipc = defaultIpc,
): Promise<StopOutcome> {
  const token = readHostToken(tokenPath) ?? "";
  const result = await probe(
    entry.address ?? join(hostsDir, hostSocketName(entry.sessionId)),
    token,
    HOST_BUSY_WINDOW_MS,
    ipc,
  );
  if (result.kind === "stale") return "stopped";
  if (result.kind === "unreachable") return "unreachable";
  const pid = result.ready.pid;
  // Whose process is on this pid, read right after `ready`: a host that ends and a pid that is
  // reused during the grace must never get a signal.
  const startTime = await lifecycle.startTimeOf(pid);
  result.send({ t: "stop", id: "uninstall_stop", interrupt: true });
  // The grace runs from the `stop`: the ack wait comes out of it.
  const graceDeadline = Date.now() + graceMs;
  const ackDeadline = Math.min(Date.now() + ACK_MS, graceDeadline);
  for (;;) {
    const left = ackDeadline - Date.now();
    if (left <= 0) break;
    const frame = await Promise.race([result.next(), sleep(left).then(() => null)]);
    if (frame === null || (frame.t === "ack" && frame.id === "uninstall_stop")) break;
  }
  const alive = (p: number) => lifecycle.isAlive(p);
  if (await waitGone(pid, Math.max(0, graceDeadline - Date.now()), alive)) {
    result.close();
    return "stopped";
  }
  result.close();
  const identity = await lifecycle.identify({ pid, startTime });
  if (identity === "gone" || identity === "other") return "stopped";
  // `unknown`: cannot tell whose process this is, so none is signalled.
  if (identity === "unknown") return "still_running";
  if (platform === "win32") {
    // No SIGTERM there: the whole tree goes at once; whether it went is checked below.
    await lifecycle.killTree(pid, "SIGKILL");
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return "stopped";
    }
  }
  return (await waitGone(pid, TERM_WAIT_MS, alive)) ? "terminated" : "still_running";
}

// --- the setup module's part --------------------------------------------------------------

const STOP_WORDS: Record<StopOutcome, string> = {
  stopped: "stopped",
  terminated: "terminated (SIGTERM after the stop timed out)",
  still_running: "still running after SIGTERM",
  unreachable: "unreachable: not stopped",
};

/** One host as printed: session id, pid and project root (or why it could not be read). */
function hostLine(host: HostEntry): string {
  if (host.unreachable === null) return `${host.sessionId} pid ${host.pid} ${host.projectRoot}`;
  if (host.unreachable === "busy") {
    return `${host.sessionId} (busy: another connection holds it)`;
  }
  return `${host.sessionId} (unreachable: ${host.unreachable})`;
}

function places(ctx: SetupContext) {
  const ipc = (ctx.ipc as Ipc | undefined) ?? defaultIpc;
  return {
    ipc,
    hostsDir: join(ctx.stateDir, "hosts"),
    tokenPath: join(ctx.stateDir, "host.token"),
    // win32 hosts are found by their records in `hub.db`, not by socket files.
    source: { ipc, hubDb: join(ctx.stateDir, "hub.db") } satisfies HostSource,
    // What running hosts need in the state dir; on pipes their names live in `hub.db`.
    keep: ["hosts/", "host.token", "logs/", ...(ipc.pipes ? ["hub.db*"] : [])],
  };
}

export async function claudeRunningAgents(
  ctx: SetupContext,
  options: { hubRuns: boolean },
): Promise<RunningAgents> {
  const at = places(ctx);
  // No busy retry while the core runs: it holds every host's one connection.
  const hosts = await listHosts(
    at.hostsDir,
    at.tokenPath,
    options.hubRuns ? 0 : HOST_BUSY_WINDOW_MS,
    at.source,
  );
  return { agents: hosts.map(hostLine), keep: at.keep };
}

export async function claudeStopAgents(ctx: SetupContext): Promise<StoppedAgents> {
  const at = places(ctx);
  const hosts = await listHosts(at.hostsDir, at.tokenPath, HOST_BUSY_WINDOW_MS, at.source);
  const agents = await Promise.all(
    hosts.map(async (host) => {
      const outcome: StopOutcome =
        host.unreachable === null
          ? await stopHost(
              at.hostsDir,
              at.tokenPath,
              host,
              ctx.agentStopGraceMs,
              undefined,
              undefined,
              at.ipc,
            )
          : "unreachable";
      return {
        line: hostLine(host),
        outcome: STOP_WORDS[outcome],
        running: outcome === "still_running" || outcome === "unreachable",
      };
    }),
  );
  return { agents, keep: at.keep };
}
