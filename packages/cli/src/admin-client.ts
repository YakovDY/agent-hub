import { request } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** `$AGENT_HUB_HOME`, default `~/.agent-hub` (same rule as the core's settings). */
export function agentHubHome(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.AGENT_HUB_HOME;
  const path = raw && raw.length > 0 ? raw : "~/.agent-hub";
  if (path === "~") return homedir();
  return resolve(path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);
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

function errorCodeOf(body: unknown): string | undefined {
  const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
  return typeof code === "string" ? code : undefined;
}

const UNREACHABLE = new Set(["ENOENT", "ECONNREFUSED", "ENOTSOCK", "EACCES", "ECONNRESET"]);

/**
 * One HTTP request over the local admin socket (AD-29; never TCP). Resolves the parsed JSON
 * body of a 2xx answer.
 */
export function adminRequest(
  method: "GET" | "POST",
  path: string,
  options: { socketPath?: string; timeoutMs?: number; body?: unknown } = {},
): Promise<unknown> {
  const socketPath = options.socketPath ?? adminSocketPath();
  const payload = options.body === undefined ? null : JSON.stringify(options.body);
  return new Promise((resolvePromise, reject) => {
    const req = request(
      {
        socketPath,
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
