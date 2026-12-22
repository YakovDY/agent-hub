/**
 * FB-99: the hub's own address for other computers, turned on and off from the hub. It serves
 * the API port on a free HTTPS port of this computer's Tailscale name (`tailscale serve`, inside
 * the tailnet only), writes it as `remoteOrigin` into `config.json` and applies it without a
 * restart. Never Funnel, never `serve reset`, and only a port the hub took is ever turned off.
 * Only the argvs `allowedServeArgs` accepts are run; nothing of their output is logged.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { RemoteAccess, RemoteAccessProblem } from "@agent-hub/contract";
import {
  findTailscale,
  isWindowsHostCli,
  LINUX_OPERATOR_HINT,
  tailscaleEnv,
} from "@agent-hub/platform/tailscale";
import type { Logger } from "./log.ts";

export const REMOTE_PORT_FIRST = 47843;
export const REMOTE_PORT_LAST = 47852;
const READ_TIMEOUT_MS = 5_000;
/** `serve` waits for ever when the tailnet has not enabled it; it prints the link first. */
const SERVE_TIMEOUT_MS = 15_000;
const ADMIN_DNS_URL = "https://login.tailscale.com/admin/dns";

export interface ServeExecResult {
  /** -1: it did not run to an exit (not found, killed by the time limit). */
  code: number;
  stdout: string;
  stderr: string;
}

export type ServeExec = (args: readonly string[]) => Promise<ServeExecResult>;

export const serveArgs = {
  status: (): string[] => ["status", "--json"],
  serveStatus: (): string[] => ["serve", "status", "--json"],
  on: (port: number, apiPort: number): string[] => [
    "serve",
    "--bg",
    `--https=${port}`,
    `http://127.0.0.1:${apiPort}`,
  ],
  off: (port: number): string[] => ["serve", `--https=${port}`, "off"],
};

function same(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** Whether these arguments are exactly one of the four the hub may run. */
export function allowedServeArgs(args: readonly string[]): boolean {
  if (same(args, serveArgs.status()) || same(args, serveArgs.serveStatus())) return true;
  const port = Number(
    /^--https=([0-9]{1,5})$/.exec(args.at(args[1] === "--bg" ? 2 : 1) ?? "")?.[1],
  );
  if (!Number.isInteger(port) || port < REMOTE_PORT_FIRST || port > REMOTE_PORT_LAST) return false;
  if (same(args, serveArgs.off(port))) return true;
  const api = Number(/^http:\/\/127\.0\.0\.1:([0-9]{1,5})$/.exec(args[3] ?? "")?.[1]);
  return api > 0 && api <= 65535 && same(args, serveArgs.on(port, api));
}

/** The real exec of a found CLI: allowlisted, time-limited, never through a shell. */
export function serveExecFor(bin: string): ServeExec {
  return (args) =>
    new Promise((done) => {
      if (!allowedServeArgs(args)) {
        done({ code: -1, stdout: "", stderr: "" });
        return;
      }
      execFile(
        bin,
        [...args],
        {
          timeout: args[0] === "serve" && args[1] !== "status" ? SERVE_TIMEOUT_MS : READ_TIMEOUT_MS,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          env: tailscaleEnv(),
        },
        (error, stdout, stderr) => {
          const failure = error as (NodeJS.ErrnoException & { killed?: boolean }) | null;
          const code = !failure
            ? 0
            : typeof failure.code === "number" && !failure.killed
              ? failure.code
              : -1;
          done({ code, stdout: String(stdout), stderr: String(stderr) });
        },
      );
    });
}

/** What the hub remembers of the port it took (the `meta` table). */
export interface TakenPort {
  port: number;
  apiPort: number;
  origin: string;
}

export interface RemoteAccessOptions {
  /** The origin the core runs with now. */
  origin: () => string | null;
  /** Applies a new origin to the running core. */
  setOrigin: (origin: string | null) => void;
  apiPort: () => number;
  configPath: string;
  taken: { load(): TakenPort | null; save(taken: TakenPort | null): void };
  log: Logger;
  /** Tests inject the CLI: null when there is none. */
  cli?: () => { exec: ServeExec; windows: boolean } | null;
  platform?: string;
}

export type RemoteAccessResult =
  | { ok: true; remote: RemoteAccess }
  | { ok: false; problem: RemoteAccessProblem };

class Problem extends Error {
  readonly problem: RemoteAccessProblem;
  constructor(reason: string, fix: string | null = null) {
    super(reason);
    this.problem = { reason, fix };
  }
}

type Json = Record<string, unknown>;

function record(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};
}

function parse(text: string): Json | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Json)
      : null;
  } catch {
    return null;
  }
}

interface ServeState {
  /** Ports anything is served on (background and foreground). */
  used: Set<number>;
  funnel: Set<number>;
  /** What `/` of a port proxies to, as the loopback port; absent: something else. */
  proxies: Map<number, number>;
}

function portOf(hostPort: string): number {
  return Number(hostPort.slice(hostPort.lastIndexOf(":") + 1));
}

export function readServeState(config: Json): ServeState {
  const state: ServeState = { used: new Set(), funnel: new Set(), proxies: new Map() };
  for (const part of [config, ...Object.values(record(config.Foreground)).map(record)]) {
    for (const port of Object.keys(record(part.TCP))) state.used.add(Number(port));
    for (const [hostPort, site] of Object.entries(record(part.Web))) {
      const port = portOf(hostPort);
      state.used.add(port);
      const proxy = record(record(record(site).Handlers)["/"]).Proxy;
      const target = /^http:\/\/(?:127\.0\.0\.1|localhost):([0-9]{1,5})\/?$/.exec(String(proxy));
      if (target) state.proxies.set(port, Number(target[1]));
    }
    for (const [hostPort, on] of Object.entries(record(part.AllowFunnel))) {
      if (on === true) state.funnel.add(portOf(hostPort));
    }
  }
  return state;
}

/** Sets or removes `remoteOrigin` in `config.json`, atomically, keeping every other key. */
export function writeRemoteOrigin(path: string, origin: string | null): void {
  let target = path;
  let mode = 0o600;
  let current: Json = {};
  try {
    target = realpathSync(path);
    mode = statSync(target).mode & 0o777;
    const parsed = parse(readFileSync(target, "utf8"));
    if (parsed === null) throw new Error("config.json does not hold a JSON object");
    current = parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (origin === null) return;
  }
  if (origin === null) delete current.remoteOrigin;
  else current.remoteOrigin = origin;
  const temp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(current, null, 2)}\n`, { mode, flag: "wx" });
    chmodSync(temp, mode);
    renameSync(temp, target);
  } finally {
    rmSync(temp, { force: true });
  }
}

export class RemoteAccessService {
  private readonly options: RemoteAccessOptions;
  /** One change at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: RemoteAccessOptions) {
    this.options = options;
  }

  current(): RemoteAccess {
    const origin = this.options.origin();
    return { origin, managed: origin !== null && this.options.taken.load()?.origin === origin };
  }

  enable(): Promise<RemoteAccessResult> {
    return this.run("remote_enable", () => this.turnOn());
  }

  disable(): Promise<RemoteAccessResult> {
    return this.run("remote_disable", () => this.turnOff());
  }

  private run(event: string, change: () => Promise<void>): Promise<RemoteAccessResult> {
    const next = this.queue.then(async (): Promise<RemoteAccessResult> => {
      try {
        await change();
        this.options.log.info(event, { ok: true });
        return { ok: true, remote: this.current() };
      } catch (error) {
        if (!(error instanceof Problem)) throw error;
        this.options.log.warn(event, { ok: false, reason: error.problem.reason });
        return { ok: false, problem: error.problem };
      }
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  private cli(): { exec: ServeExec; windows: boolean } {
    const found = this.options.cli
      ? this.options.cli()
      : (() => {
          const bin = findTailscale({ absoluteOnly: true });
          return bin === null ? null : { exec: serveExecFor(bin), windows: isWindowsHostCli(bin) };
        })();
    if (found === null) throw new Problem("cli_missing");
    return found;
  }

  private command(windows: boolean): string {
    return windows ? "tailscale.exe" : "tailscale";
  }

  private async serveState(exec: ServeExec, windows: boolean): Promise<ServeState> {
    const result = await exec(serveArgs.serveStatus());
    const config = result.code === 0 ? parse(result.stdout) : null;
    if (config === null) throw this.failure(result, windows);
    return readServeState(config);
  }

  /** Why a `serve` command failed, from what it printed. */
  private failure(result: ServeExecResult, windows: boolean): Problem {
    const text = `${result.stdout}\n${result.stderr}`;
    const link = /https:\/\/login\.tailscale\.com\/[A-Za-z0-9/?=&._%-]+/.exec(text)?.[0];
    if (link) return new Problem("https_disabled", link);
    const linux = (this.options.platform ?? process.platform) === "linux" && !windows;
    if (linux && /access denied|--operator|sudo/i.test(text)) {
      return new Problem("operator_required", LINUX_OPERATOR_HINT);
    }
    return new Problem("serve_failed");
  }

  /** The tailnet name of this computer, when Tailscale is up and can serve HTTPS. */
  private async tailnetName(exec: ServeExec, windows: boolean): Promise<string> {
    const up = `${this.command(windows)} up`;
    const result = await exec(serveArgs.status());
    const status = result.code === 0 ? parse(result.stdout) : null;
    if (status === null) throw new Problem("not_running", up);
    if (status.BackendState === "NeedsLogin") throw new Problem("not_signed_in", up);
    if (status.BackendState !== "Running") throw new Problem("not_running", up);
    const name = String(record(status.Self).DNSName ?? "")
      .replace(/\.$/, "")
      .toLowerCase();
    if (!name.endsWith(".ts.net")) throw new Problem("https_disabled", ADMIN_DNS_URL);
    const domains = status.CertDomains;
    if (!Array.isArray(domains) || domains.length === 0) {
      throw new Problem("https_disabled", ADMIN_DNS_URL);
    }
    return name;
  }

  private async turnOn(): Promise<void> {
    const { taken } = this.options;
    const origin = this.options.origin();
    const mine = taken.load();
    // An address the user set up is theirs: answered as it is.
    if (origin !== null && mine?.origin !== origin) return;

    const { exec, windows } = this.cli();
    const name = await this.tailnetName(exec, windows);
    const before = await this.serveState(exec, windows);
    const apiPort = this.options.apiPort();
    const ports = Array.from(
      { length: REMOTE_PORT_LAST - REMOTE_PORT_FIRST + 1 },
      (_, index) => REMOTE_PORT_FIRST + index,
    );
    // A mapping of this hub that is already there is used; else the first free port.
    const mapped = ports.find((port) => before.proxies.get(port) === apiPort);
    const port = mapped ?? ports.find((candidate) => !before.used.has(candidate));
    if (port === undefined) throw new Problem("no_free_port");
    if (before.funnel.has(port)) {
      throw new Problem("funnel_on", `${this.command(windows)} funnel --https=${port} off`);
    }
    const next = `https://${name}:${port}`;
    // Taken by the hub: by this call, or by an earlier one that did not get to the end.
    const ours = mapped === undefined || mine?.port === port;
    if (ours) taken.save({ port, apiPort, origin: next });
    try {
      if (mapped === undefined) {
        const served = await exec(serveArgs.on(port, apiPort));
        if (served.code !== 0) throw this.failure(served, windows);
        const after = await this.serveState(exec, windows);
        if (after.proxies.get(port) !== apiPort || after.funnel.has(port)) {
          throw new Problem("serve_failed");
        }
      }
      try {
        writeRemoteOrigin(this.options.configPath, next);
      } catch {
        throw new Problem("config_failed");
      }
    } catch (error) {
      // Rolled back as far as it goes; the first failure is the one that is told.
      if (mapped === undefined) {
        await this.release(exec, port, apiPort, windows).catch(() => undefined);
      }
      if (ours) taken.save(mine);
      throw error;
    }
    this.options.setOrigin(next);
  }

  /** Turns the port off only while it still serves what the hub put there. */
  private async release(
    exec: ServeExec,
    port: number,
    apiPort: number,
    windows: boolean,
  ): Promise<void> {
    const state = await this.serveState(exec, windows);
    if (state.proxies.get(port) !== apiPort) return;
    const result = await exec(serveArgs.off(port));
    if (result.code !== 0) throw this.failure(result, windows);
  }

  private async turnOff(): Promise<void> {
    const { taken } = this.options;
    const origin = this.options.origin();
    const mine = taken.load();
    // No origin but a port of ours: a crash before the origin was written left it behind.
    if (origin === null && mine === null) return;
    if (mine === null || (origin !== null && mine.origin !== origin)) {
      throw new Problem("not_managed");
    }
    const { exec, windows } = this.cli();
    await this.release(exec, mine.port, mine.apiPort, windows);
    try {
      writeRemoteOrigin(this.options.configPath, null);
    } catch {
      throw new Problem("config_failed");
    }
    taken.save(null);
    this.options.setOrigin(null);
  }
}
