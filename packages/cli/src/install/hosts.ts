/**
 * Live session hosts for `agent-hub uninstall` (E02 AD-47, story 3): finds the hosts under
 * `<stateDir>/hosts/`, reads each one's `ready` (connect + `hello` with `host.token`; `busy`
 * is retried up to 3 s, e.g. while a core still holds the link) and, with `--stop-hosts`,
 * stops it: `stop {interrupt: true}`, then SIGTERM to its pid after 10 s if still alive.
 * Stale sockets (refused, absent) are ignored. Nothing is sent but `hello` and `stop`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import {
  encodeFrame,
  HOST_PROTOCOL_VERSION,
  HostSessionId,
  HostToCoreFrame,
  hostSocketName,
  LineSplitter,
  type ReadyFrame,
} from "@agent-hub/contract/host";
import { createProcessLifecycle, type ProcessLifecycle } from "@agent-hub/platform/lifecycle";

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
function probeOnce(socketPath: string, token: string): Promise<Probe> {
  return new Promise((resolve) => {
    const socket = connect({ path: socketPath });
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
    socket.on("data", (data: Buffer) => splitter.push(data));
    socket.once("connect", () => {
      socket.write(
        encodeFrame({ t: "hello", v: HOST_PROTOCOL_VERSION, token, coreEpoch: "uninstall" }),
      );
    });
    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") finish({ kind: "stale" });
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
async function probe(socketPath: string, token: string, busyWindowMs: number): Promise<Probe> {
  const deadline = Date.now() + busyWindowMs;
  for (;;) {
    const result = await probeOnce(socketPath, token);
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
): Promise<HostEntry[]> {
  const token = readHostToken(tokenPath) ?? "";
  const found = await Promise.all(
    hostSocketIds(hostsDir).map(async (sessionId): Promise<HostEntry | null> => {
      const result = await probe(join(hostsDir, hostSocketName(sessionId)), token, busyWindowMs);
      if (result.kind === "stale") return null;
      if (result.kind === "unreachable") {
        return { sessionId, pid: null, projectRoot: null, unreachable: result.why };
      }
      result.close();
      return {
        sessionId,
        pid: result.ready.pid,
        projectRoot: result.ready.projectRoot,
        unreachable: null,
      };
    }),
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
): Promise<StopOutcome> {
  const token = readHostToken(tokenPath) ?? "";
  const result = await probe(
    join(hostsDir, hostSocketName(entry.sessionId)),
    token,
    HOST_BUSY_WINDOW_MS,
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
  // win32 has no SIGTERM: the whole tree goes at once.
  const signalled =
    platform === "win32"
      ? await lifecycle.killTree(pid, "SIGKILL")
      : (() => {
          try {
            process.kill(pid, "SIGTERM");
            return true;
          } catch {
            return false;
          }
        })();
  if (!signalled) return "stopped";
  return (await waitGone(pid, TERM_WAIT_MS, alive)) ? "terminated" : "still_running";
}
