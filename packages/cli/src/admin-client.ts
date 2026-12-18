import { request } from "node:http";
import { join } from "node:path";
import { ipc as defaultIpc, type Ipc } from "@agent-hub/platform/ipc";
import { identify, startTimeOf } from "@agent-hub/platform/lifecycle";
import { stateDir } from "@agent-hub/platform/paths";

/** `$AGENT_HUB_HOME`, default `~/.agent-hub` (same rule as the core's settings). */
export function agentHubHome(env: NodeJS.ProcessEnv = process.env): string {
  return stateDir({ env });
}

export function adminSocketPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(agentHubHome(env), "admin.sock");
}

/** The core is not running (no socket, a stale socket) or did not answer in time. */
export class CoreUnreachableError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`agent-hub core is not reachable (${code})`);
    this.name = "CoreUnreachableError";
    this.code = code;
  }
}

/** The core answered, but not with 2xx JSON. */
export class AdminResponseError extends Error {
  readonly status: number;
  /** The core's error code (`{error: {code}}`) when the answer carried one. */
  readonly code: string | undefined;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "AdminResponseError";
    this.status = status;
    this.code = code;
  }
}

/** What `status` and `pair` print for an unreachable core; `EPEERAUTH` is not "not running". */
export function unreachableText(command: string, error: CoreUnreachableError): string {
  if (error.code === "EPEERAUTH") {
    return `agent-hub ${command}: the core's pipe could not be verified (wrong or unreadable endpoint, or something else holds it).\n`;
  }
  return `agent-hub ${command}: the core is not running.\n`;
}

function errorCodeOf(body: unknown): string | undefined {
  const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
  return typeof code === "string" ? code : undefined;
}

/** `EPEERAUTH` (win32): the pipe's peer or the endpoint file failed the token check. */
const UNREACHABLE = new Set([
  "ENOENT",
  "ECONNREFUSED",
  "ENOTSOCK",
  "EACCES",
  "ECONNRESET",
  "EPEERAUTH",
]);

/**
 * One HTTP request over the local admin socket (AD-29; never TCP). Resolves the parsed JSON
 * body of a 2xx answer.
 */
export function adminRequest(
  method: "GET" | "POST",
  path: string,
  options: { socketPath?: string; timeoutMs?: number; body?: unknown; ipc?: Ipc } = {},
): Promise<unknown> {
  const socketPath = options.socketPath ?? adminSocketPath();
  const payload = options.body === undefined ? null : JSON.stringify(options.body);
  // POSIX: the Unix socket; win32: the admin pipe named by `admin.endpoint`, after the handshake.
  const transport = (options.ipc ?? defaultIpc).httpOptions(socketPath, options.timeoutMs ?? 5000);
  return new Promise((resolvePromise, reject) => {
    const req = request(
      {
        ...transport,
        method,
        path,
        headers: {
          accept: "application/json",
          ...(payload === null
            ? {}
            : {
                "content-type": "application/json",
                "content-length": String(Buffer.byteLength(payload)),
              }),
        },
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
        });
        response.on("end", () => {
          const status = response.statusCode ?? 0;
          let body: unknown;
          try {
            body = JSON.parse(text);
          } catch {
            reject(new AdminResponseError(status, `core answered ${status} without JSON`));
            return;
          }
          if (status < 200 || status >= 300) {
            reject(new AdminResponseError(status, `core answered ${status}`, errorCodeOf(body)));
            return;
          }
          resolvePromise(body);
        });
      },
    );
    req.setTimeout(options.timeoutMs ?? 5000, () => {
      req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));
    });
    req.on("error", (error: NodeJS.ErrnoException) => {
      const code = error.code ?? "unknown";
      reject(
        UNREACHABLE.has(code) || code === "ETIMEDOUT" ? new CoreUnreachableError(code) : error,
      );
    });
    req.end(payload ?? undefined);
  });
}

/**
 * Nothing listens there; any other failure may come from a core that is alive (so a malformed
 * endpoint file or a peer that failed the handshake, `EPEERAUTH`, is never "not running").
 */
const NOT_LISTENING = new Set(["ENOENT", "ECONNREFUSED", "ENOTSOCK"]);

export type ShutdownOutcome = "stopped" | "not_running" | "unsupported" | "timeout";

export interface RequestShutdownOptions {
  socketPath?: string;
  ipc?: Ipc;
  /** How long to wait for the core to be gone after the request (default 15 s). */
  timeoutMs?: number;
  /** Test seams. */
  identify?: typeof identify;
  startTimeOf?: typeof startTimeOf;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * Asks the running core to stop (`POST /admin/v1/shutdown`) and waits until that core's
 * process is gone. The core's pid and start time are read first (status, then the OS), so a
 * reused pid is never taken for it. Never signals. `not_running`: nothing listens on the
 * socket; `unsupported`: an older build (404); `timeout`: still running after `timeoutMs`.
 * Throws when a core is there but does not answer, or still boots (`AdminResponseError` 503).
 */
export async function requestShutdown(
  options: RequestShutdownOptions = {},
): Promise<ShutdownOutcome> {
  const socketPath = options.socketPath ?? adminSocketPath();
  const ipc = options.ipc;
  const identifyPid = options.identify ?? identify;
  const readStart = options.startTimeOf ?? startTimeOf;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  let pid: number;
  try {
    const status = (await adminRequest("GET", "/admin/v1/status", {
      socketPath,
      ...(ipc ? { ipc } : {}),
    })) as {
      pid?: unknown;
    };
    if (typeof status.pid !== "number" || !Number.isInteger(status.pid) || status.pid <= 0) {
      return "unsupported";
    }
    pid = status.pid;
  } catch (error) {
    if (error instanceof CoreUnreachableError && NOT_LISTENING.has(error.code)) {
      return "not_running";
    }
    throw error;
  }
  const startTime = await readStart(pid);
  try {
    await adminRequest("POST", "/admin/v1/shutdown", { socketPath, ...(ipc ? { ipc } : {}) });
  } catch (error) {
    if (error instanceof AdminResponseError && error.status === 404) return "unsupported";
    // It answered a moment ago, so it is stopping already: wait for it like after a 202.
    if (!(error instanceof CoreUnreachableError)) throw error;
  }
  const deadline = now() + (options.timeoutMs ?? 15_000);
  for (;;) {
    const identity = await identifyPid({ pid, startTime });
    // `other`: the pid was reused, so the core is gone. `unknown`: cannot tell, keep waiting.
    if (identity === "gone" || identity === "other") return "stopped";
    if (now() >= deadline) return "timeout";
    await sleep(100);
  }
}
