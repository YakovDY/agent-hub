/**
 * FB-65: is the hub's remote origin reachable through Tailscale? A read-only check the core
 * runs on boot and every minute: `tailscale status --json` (BackendState Running) and
 * `tailscale serve status --json` (the entry for `remoteOrigin` maps `/` to the API port, no
 * Funnel). It never fixes anything: the result carries the command that would. Only the two
 * allowlisted argvs below are ever run; nothing from either output is logged or published
 * except the verdict. A call that reached its time limit (a loaded computer) tells nothing: the
 * last verdict stays and the check looks again soon (FB-112).
 */
import { execFile } from "node:child_process";
import type { RemoteHealth } from "@agent-hub/contract";
import {
  findTailscale,
  isWindowsHostCli,
  type TailscaleDeps,
  tailscaleEnv,
} from "@agent-hub/platform/tailscale";

const EXEC_TIMEOUT_MS = 5000;
export const REMOTE_CHECK_INTERVAL_MS = 60_000;
/** After a call with no answer: the pause before the next look. */
export const REMOTE_RETRY_MS = 15_000;
/** This many checks in a row with no answer make the verdict `unreadable`. */
const UNANSWERED_LIMIT = 3;

/** `timedOut`: ended at the time limit or killed, so `code` -1 says nothing about Tailscale. */
export type TailscaleExec = (
  args: readonly string[],
) => Promise<{ code: number; stdout: string; timedOut?: boolean }>;

/**
 * The Tailscale CLI, looked up per OS (`@agent-hub/platform/tailscale`): on macOS PATH first,
 * then the Standalone app's binary, as before. The core never skipped a relative PATH entry.
 */
export function findTailscaleBin(
  pathEnv: string | undefined,
  deps: TailscaleDeps = {},
): string | null {
  // One PATH key (win32 spells it `Path`), so the injected value is the one that is read.
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) if (key.toLowerCase() === "path") delete env[key];
  env.PATH = pathEnv ?? "";
  return findTailscale({ env, absoluteOnly: false, ...deps });
}

const ALLOWED = [
  ["status", "--json"],
  ["serve", "status", "--json"],
];

/** Runs one of the two allowlisted argvs with a timeout; async, so the event loop stays free. */
export function tailscaleExecFor(bin: string): TailscaleExec {
  return (args) =>
    new Promise((done) => {
      if (!ALLOWED.some((a) => a.length === args.length && a.every((x, i) => x === args[i]))) {
        done({ code: -1, stdout: "" });
        return;
      }
      execFile(
        bin,
        [...args],
        {
          timeout: EXEC_TIMEOUT_MS,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          env: tailscaleEnv(),
        },
        (error, stdout) => {
          if (!error) return done({ code: 0, stdout: String(stdout) });
          const failure = error as NodeJS.ErrnoException & { killed?: boolean };
          const killed = failure.killed === true || typeof error.signal === "string";
          const exited = typeof failure.code === "number" && !killed;
          done({
            code: exited ? Number(failure.code) : -1,
            stdout: exited ? String(stdout) : "",
            ...(killed ? { timedOut: true } : {}),
          });
        },
      );
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** `https://host[:port]` of the origin: lowercase host and HTTPS port (443 when absent). */
function originParts(origin: string): { host: string; port: number } | null {
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:") return null;
    return { host: url.hostname.toLowerCase(), port: url.port === "" ? 443 : Number(url.port) };
  } catch {
    return null;
  }
}

export interface RemoteInputs {
  remoteOrigin: string | null;
  apiPort: number;
  /** Null when the CLI was not found. */
  exec: TailscaleExec | null;
}

type Verdict = Omit<RemoteHealth, "checkedAt">;

const NOT_CONFIGURED: Verdict = { state: "notConfigured", reason: null, fix: null };
const down = (reason: NonNullable<RemoteHealth["reason"]>, fix: string | null): Verdict => ({
  state: "down",
  reason,
  fix,
});

/** The verdict, from the raw outputs. Exported for tests; `checkRemote` runs the commands. */
export function evaluateRemote(opts: {
  origin: { host: string; port: number };
  apiPort: number;
  statusOut: { code: number; stdout: string };
  serve: () => Promise<{ code: number; stdout: string }>;
}): Promise<Verdict> {
  return (async (): Promise<Verdict> => {
    const up = "tailscale up";
    if (opts.statusOut.code !== 0) return down("notRunning", up);
    const status = parseJson(opts.statusOut.stdout);
    if (!isRecord(status) || typeof status.BackendState !== "string") {
      return down("unreadable", "tailscale status");
    }
    if (status.BackendState !== "Running") return down("notRunning", up);
    const self = status.Self;
    const dns =
      isRecord(self) && typeof self.DNSName === "string" ? self.DNSName.replace(/\.$/, "") : "";
    const serve = await opts.serve();
    if (serve.code !== 0) return down("unreadable", "tailscale serve status");
    const config = parseJson(serve.stdout);
    if (!isRecord(config)) return down("unreadable", "tailscale serve status");
    const funnel = config.AllowFunnel;
    if (isRecord(funnel) && Object.values(funnel).some((value) => value === true)) {
      return down("funnelOn", `tailscale funnel --https=${opts.origin.port} off`);
    }
    const web = isRecord(config.Web) ? config.Web : {};
    const site = web[`${opts.origin.host}:${opts.origin.port}`];
    const handlers = isRecord(site) && isRecord(site.Handlers) ? site.Handlers : {};
    const root = handlers["/"];
    const proxy = isRecord(root) && typeof root.Proxy === "string" ? root.Proxy : "";
    let mapped = false;
    try {
      const target = new URL(proxy);
      mapped = LOOPBACK.has(target.hostname) && Number(target.port) === opts.apiPort;
    } catch {
      mapped = false;
    }
    if (!mapped || (dns !== "" && dns.toLowerCase() !== opts.origin.host)) {
      return down(
        "serveMissing",
        `tailscale serve --bg --https=${opts.origin.port} http://127.0.0.1:${opts.apiPort}`,
      );
    }
    return { state: "ok", reason: null, fix: null };
  })();
}

/** The command that gave no answer in time. */
export interface Unanswered {
  unanswered: "tailscale status" | "tailscale serve status";
}

export async function checkRemote(
  input: RemoteInputs,
  now: () => Date,
): Promise<RemoteHealth | Unanswered> {
  const checkedAt = now().toISOString() as RemoteHealth["checkedAt"];
  const origin = input.remoteOrigin === null ? null : originParts(input.remoteOrigin);
  // No origin, or another tunnel than Tailscale: nothing for this check to say.
  if (origin === null || !origin.host.endsWith(".ts.net")) return { ...NOT_CONFIGURED, checkedAt };
  if (input.exec === null) return { ...down("cliMissing", null), checkedAt };
  const exec = input.exec;
  const statusOut = await exec(["status", "--json"]);
  if (statusOut.timedOut) return { unanswered: "tailscale status" };
  let serveSilent = false;
  const verdict = await evaluateRemote({
    origin,
    apiPort: input.apiPort,
    statusOut,
    serve: async () => {
      const out = await exec(["serve", "status", "--json"]);
      serveSilent = out.timedOut === true;
      return out;
    },
  });
  if (serveSilent) return { unanswered: "tailscale serve status" };
  return { ...verdict, checkedAt };
}

export interface RemoteMonitorOptions {
  remoteOrigin: string | null;
  apiPort: () => number;
  pathEnv: string | undefined;
  /** Tests inject the exec; production builds it from the found binary. */
  exec?: TailscaleExec | null;
  /** Tests inject where the CLI is found (default: `findTailscaleBin`). */
  findBin?: (pathEnv: string | undefined) => string | null;
  intervalMs?: number;
  retryMs?: number;
  now?: () => Date;
  /** Called after each check whose verdict differs from the previous one (first check included). */
  onChange: (health: RemoteHealth) => void;
}

/**
 * Runs `checkRemote` on `start()` and every interval, sooner after a check with no answer; one
 * check at a time, never overlapping.
 */
export class RemoteMonitor {
  private timer: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private unanswered = 0;
  private stopped = false;
  private running = false;
  private last: RemoteHealth | null = null;

  private readonly options: RemoteMonitorOptions;

  constructor(options: RemoteMonitorOptions) {
    this.options = options;
  }

  get current(): RemoteHealth | null {
    return this.last;
  }

  start(): void {
    this.stopped = false;
    void this.tick();
    this.timer = setInterval(
      () => void this.tick(),
      this.options.intervalMs ?? REMOTE_CHECK_INTERVAL_MS,
    );
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.clearRetry();
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.clearRetry();
    try {
      const o = this.options;
      let exec = o.exec;
      let cli = "tailscale";
      if (exec === undefined) {
        const bin = (o.findBin ?? findTailscaleBin)(o.pathEnv);
        exec = bin === null ? null : tailscaleExecFor(bin);
        // WSL with only the Windows host's CLI: the command to print is `tailscale.exe`.
        if (bin !== null && isWindowsHostCli(bin)) cli = "tailscale.exe";
      }
      const now = o.now ?? (() => new Date());
      const answer = await checkRemote(
        { remoteOrigin: o.remoteOrigin, apiPort: o.apiPort(), exec },
        now,
      );
      let checked: RemoteHealth;
      if (!("unanswered" in answer)) {
        this.unanswered = 0;
        checked = answer;
      } else {
        this.unanswered += 1;
        if (this.unanswered < UNANSWERED_LIMIT) {
          this.lookAgainSoon();
          return;
        }
        checked = {
          ...down("unreadable", answer.unanswered),
          checkedAt: now().toISOString() as RemoteHealth["checkedAt"],
        };
      }
      const next =
        cli !== "tailscale" && checked.fix !== null
          ? { ...checked, fix: checked.fix.replace(/^tailscale\b/, cli) }
          : checked;
      const prev = this.last;
      this.last = next;
      if (
        prev === null ||
        prev.state !== next.state ||
        prev.reason !== next.reason ||
        prev.fix !== next.fix
      ) {
        o.onChange(next);
      }
    } catch {
      // A failed check keeps the last verdict; the next tick tries again.
    } finally {
      this.running = false;
    }
  }

  private lookAgainSoon(): void {
    if (this.stopped) return;
    this.retry = setTimeout(() => void this.tick(), this.options.retryMs ?? REMOTE_RETRY_MS);
    this.retry.unref();
  }

  private clearRetry(): void {
    if (this.retry !== null) clearTimeout(this.retry);
    this.retry = null;
  }
}
