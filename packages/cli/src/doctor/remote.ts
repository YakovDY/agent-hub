/**
 * Doctor's remote section (E06 story 6.5, AD-78): read-only checks that the Tailscale tunnel
 * stays private. The hub runs only the four allowlisted commands below through `remoteExec`,
 * which refuses any other argv before spawning. `tailscale status --json` stays in memory:
 * only `Self.DNSName`, `Self.HostName` and `BackendState` are read. Unknown output shapes
 * report `drift:` (the check fails). Never printed: project names, peer data, tokens.
 */
import { execFile } from "node:child_process";
import type { OsKind } from "@agent-hub/platform/os";
import {
  findTailscale as findTailscaleCli,
  isWindowsHostCli,
  LINUX_OPERATOR_HINT,
  tailscaleEnv,
} from "@agent-hub/platform/tailscale";
import { hostPlatform, type InstallContext } from "../install/context.ts";
import { skipped, TITLES } from "./checks.ts";
import {
  type ConnectIo,
  connectProbe,
  type Listener,
  type ListenerRead,
  type ProcIo,
  parseNetstat,
  readProcListeners,
  realConnectIo,
  realProcIo,
} from "./listeners.ts";
import { type Check, checkFrom } from "./report.ts";

export type RemoteRole = "tailscale" | "lsof" | "netstat";

/** The only argvs the hub runs for the remote section (lsof's `-p` takes a numeric pid). */
export const REMOTE_ALLOWED: ReadonlyArray<{
  role: RemoteRole;
  args: readonly string[];
}> = [
  { role: "tailscale", args: ["status", "--json"] },
  { role: "tailscale", args: ["serve", "status", "--json"] },
  { role: "tailscale", args: ["funnel", "status"] },
  { role: "netstat", args: ["-ano"] },
];

const LSOF_ARGS = ["-nP", "-iTCP", "-sTCP:LISTEN", "-a", "-p"] as const;

export function isAllowedRemoteArgv(role: RemoteRole, args: readonly string[]): boolean {
  if (role === "lsof") {
    return (
      args.length === LSOF_ARGS.length + 1 &&
      LSOF_ARGS.every((arg, i) => args[i] === arg) &&
      /^[1-9][0-9]{0,9}$/.test(args[LSOF_ARGS.length] ?? "")
    );
  }
  return REMOTE_ALLOWED.some(
    (entry) =>
      entry.role === role &&
      entry.args.length === args.length &&
      entry.args.every((arg, i) => args[i] === arg),
  );
}

export interface ExecResult {
  /** Exit code; -1 when the program could not run or timed out. */
  code: number;
  stdout: string;
  /** Ended at the time limit or killed: `code` -1 says nothing about the program's state. */
  timedOut?: boolean;
}

export type RemoteExec = (role: RemoteRole, args: readonly string[]) => Promise<ExecResult>;

const EXEC_TIMEOUT_MS = 5000;
const EXEC_MAX_BUFFER = 4 * 1024 * 1024;

/** Runs one allowlisted argv; throws before spawning when `[role, ...args]` is not allowed. */
export function remoteExec(
  role: RemoteRole,
  bin: string,
  args: readonly string[],
): Promise<ExecResult> {
  if (!isAllowedRemoteArgv(role, args)) {
    return Promise.reject(new Error(`remote doctor refuses to run ${role} with that argv`));
  }
  return new Promise((done) => {
    try {
      execFile(
        bin,
        [...args],
        {
          timeout: EXEC_TIMEOUT_MS,
          maxBuffer: EXEC_MAX_BUFFER,
          windowsHide: true,
          shell: false,
          ...(role === "tailscale" ? { env: tailscaleEnv() } : {}),
        },
        (error, stdout) => {
          if (!error) {
            done({ code: 0, stdout: String(stdout) });
            return;
          }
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
    } catch {
      // A synchronous spawn error (EINVAL for a .cmd, a bad path) is a program that could not run.
      done({ code: -1, stdout: "" });
    }
  });
}

/**
 * The Tailscale CLI for this OS (`@agent-hub/platform/tailscale`): macOS PATH then the
 * Standalone app; Linux PATH and the package folders (WSL: also the Windows host's
 * `tailscale.exe`); Windows PATH with PATHEXT, then `%ProgramFiles%\\Tailscale`.
 */
export function findTailscale(ctx: InstallContext): string | null {
  return findTailscaleCli({
    platform: hostPlatform(ctx),
    env: ctx.env,
    appPath: ctx.tailscaleAppPath,
    ...(ctx.tailscaleFinder ?? {}),
  });
}

// ---- parsers -----------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type TailscaleStatus =
  | { ok: true; backendState: string; dnsName: string | null; hostName: string | null }
  | { ok: false; drift: string };

/** Reads only `BackendState`, `Self.DNSName` (trailing dot cut) and `Self.HostName`. */
export function parseTailscaleStatus(text: string): TailscaleStatus {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, drift: "drift: tailscale status --json is not JSON" };
  }
  if (!isRecord(json) || typeof json.BackendState !== "string") {
    return { ok: false, drift: "drift: tailscale status --json has no BackendState" };
  }
  const self = json.Self;
  const dns = isRecord(self) && typeof self.DNSName === "string" ? self.DNSName : null;
  const host = isRecord(self) && typeof self.HostName === "string" ? self.HostName : null;
  return {
    ok: true,
    backendState: json.BackendState,
    dnsName: dns === null || dns.length === 0 ? null : dns.replace(/\.$/, ""),
    hostName: host === null || host.length === 0 ? null : host,
  };
}

export interface ServeFindings {
  /** `https://<dnsName>[:port]` (path `/`) on the expected HTTPS port proxies to loopback `apiPort`. */
  apiMapped: boolean;
  /** Every HTTPS port of `<dnsName>` whose `/` handler proxies to loopback `apiPort`, ascending. */
  apiHttpsPorts: number[];
  /** Any `Proxy` or `TCPForward` (also under `Foreground`) targets `hookPort`. */
  hookTargeted: boolean;
  /** `AllowFunnel` holds a true entry. */
  funnelAllowed: boolean;
}

export type ServeParse = { ok: true; findings: ServeFindings } | { ok: false; drift: string };

/** The port of `http(s)://host:port[/…]` or `host:port`, with its host; null when unparseable. */
function targetOf(text: string): { host: string; port: number } | null {
  const match = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(\[[^\]]+\]|[^/:\s]+):(\d{1,5})(?:\/.*)?$/i.exec(text);
  if (!match?.[1] || !match[2]) return null;
  return { host: match[1].toLowerCase(), port: Number(match[2]) };
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function parseServeStatus(
  json: unknown,
  opts: {
    apiPort: number;
    hookPort: number;
    dnsName: string | null;
    /** The HTTPS port the API must be mapped on (default 443); "any" accepts every port. */
    httpsPort?: number | "any";
  },
): ServeParse {
  const expected = opts.httpsPort ?? 443;
  if (!isRecord(json)) return { ok: false, drift: "drift: serve status is not an object" };
  const findings: ServeFindings = {
    apiMapped: false,
    apiHttpsPorts: [],
    hookTargeted: false,
    funnelAllowed: false,
  };
  const configs: Record<string, unknown>[] = [json];
  if (json.Foreground !== undefined) {
    if (!isRecord(json.Foreground)) {
      return { ok: false, drift: "drift: serve status Foreground is not an object" };
    }
    for (const value of Object.values(json.Foreground)) {
      if (!isRecord(value)) {
        return { ok: false, drift: "drift: a serve status Foreground entry is not an object" };
      }
      configs.push(value);
    }
  }
  for (const config of configs) {
    if (config.TCP !== undefined) {
      if (!isRecord(config.TCP))
        return { ok: false, drift: "drift: serve status TCP is not an object" };
      for (const entry of Object.values(config.TCP)) {
        const forward = isRecord(entry) ? entry.TCPForward : undefined;
        if (typeof forward === "string" && targetOf(forward)?.port === opts.hookPort) {
          findings.hookTargeted = true;
        }
      }
    }
    if (config.Web !== undefined) {
      if (!isRecord(config.Web))
        return { ok: false, drift: "drift: serve status Web is not an object" };
      for (const [hostport, site] of Object.entries(config.Web)) {
        const handlers = isRecord(site) ? site.Handlers : undefined;
        if (!isRecord(handlers)) {
          return { ok: false, drift: "drift: a serve status Web entry has no Handlers object" };
        }
        for (const [path, handler] of Object.entries(handlers)) {
          const proxy = isRecord(handler) ? handler.Proxy : undefined;
          if (typeof proxy !== "string") continue;
          const target = targetOf(proxy);
          if (target === null) continue;
          if (target.port === opts.hookPort) findings.hookTargeted = true;
          const site = targetOf(hostport);
          if (
            target.port === opts.apiPort &&
            LOOPBACK_HOSTS.has(target.host) &&
            opts.dnsName !== null &&
            site !== null &&
            site.host === opts.dnsName.toLowerCase() &&
            path === "/"
          ) {
            if (!findings.apiHttpsPorts.includes(site.port)) findings.apiHttpsPorts.push(site.port);
            if (expected === "any" || site.port === expected) findings.apiMapped = true;
          }
        }
      }
    }
    if (config.AllowFunnel !== undefined) {
      if (!isRecord(config.AllowFunnel)) {
        return { ok: false, drift: "drift: serve status AllowFunnel is not an object" };
      }
      if (Object.values(config.AllowFunnel).some((value) => value === true)) {
        findings.funnelAllowed = true;
      }
    }
  }
  findings.apiHttpsPorts.sort((a, b) => a - b);
  return { ok: true, findings };
}

/** "Funnel on" anywhere is on; "(tailnet only)" or "No serve config" is off; else drift. */
export function parseFunnelStatus(text: string): "on" | "off" | "drift" {
  if (/Funnel on/i.test(text)) return "on";
  if (/\(tailnet only\)|No serve config/i.test(text)) return "off";
  return "drift";
}

export type { Listener };

export type LsofParse = { ok: true; listeners: Listener[] } | { ok: false; drift: string };

/** Rows of `lsof -nP -iTCP -sTCP:LISTEN`: the NAME column before ` (LISTEN)` is `addr:port`. */
export function parseLsofListen(text: string): LsofParse {
  const listeners: Listener[] = [];
  const lines = text.split("\n").filter((line) => line.trim().length > 0);
  for (const line of lines) {
    if (/^COMMAND\s/.test(line)) continue;
    const match = /(\S+):(\d{1,5}) \(LISTEN\)\s*$/.exec(line);
    if (!match?.[1] || !match[2]) {
      return { ok: false, drift: "drift: an lsof row has no addr:port (LISTEN) name" };
    }
    const addr = match[1];
    const loopback =
      addr.startsWith("127.") || addr.toLowerCase() === "localhost" || addr === "[::1]";
    listeners.push({ addr, port: Number(match[2]), loopback });
  }
  return { ok: true, listeners };
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

// ---- the checks --------------------------------------------------------------------------

export interface RemoteInput {
  /** The Tailscale CLI path, or null when not found. */
  tailscaleBin: string | null;
  exec: RemoteExec;
  apiPort: number;
  hookPort: number;
  /** The core's pid from `/admin/v1/status`; null when the core is not reachable. */
  corePid: number | null;
  /** The core's `[::1]` listener from `/admin/v1/status`; absent when it cannot tell. */
  apiIpv6?: "on" | "taken" | "unavailable";
  remoteOrigin: string | null;
  /** Registered project names from the census; empty when the core is down. Never printed. */
  projectNames: readonly string[];
  /** The OS the doctor runs on; picks how the core's listeners are read (default macOS). */
  platform?: OsKind;
  /** The doctor runs in a WSL distro, where the Tailscale of Windows is the one used. */
  wsl?: boolean;
  /** Linux: reads `/proc` (tests inject a table). */
  procIo?: ProcIo;
  /** The connect probe's network (tests inject addresses and answers). */
  connectIo?: ConnectIo;
}

const T = TITLES;

export async function remoteChecks(input: RemoteInput): Promise<Check[]> {
  const checks: Check[] = [];
  const tail = await tailscaleChecks(input);
  checks.push(...tail);
  checks.push(await listenCheck(input));
  return checks;
}

const TAILSCALE_IDS = [
  "remote.tailscale",
  "remote.serve",
  "remote.funnel",
  "remote.origin",
  "remote.name",
] as const;

/** Every remote check id, in report order. */
export const REMOTE_IDS = [...TAILSCALE_IDS, "remote.listen"] as const;

/** `:port` for a non-default HTTPS port; empty for 443 or none. */
function portSuffix(port: number | null): string {
  return port === null || port === 443 ? "" : `:${port}`;
}

function skipRest(why: string, from: number): Check[] {
  return TAILSCALE_IDS.slice(from).map((id) => skipped(id, why));
}

function isTailnetOrigin(origin: string | null): boolean {
  try {
    return origin !== null && new URL(origin).hostname.toLowerCase().endsWith(".ts.net");
  } catch {
    return false;
  }
}

/** FB-112: no answer in time is not a state of Tailscale. */
const SILENT = "Tailscale did not answer in time; try again";

async function tailscaleChecks(input: RemoteInput): Promise<Check[]> {
  const id = "remote.tailscale";
  if (input.tailscaleBin === null) {
    // FB-112: with a Tailscale address configured, a missing CLI is not "not set up".
    if (isTailnetOrigin(input.remoteOrigin)) {
      const detail = input.wsl
        ? "tailscale CLI not found: in WSL the hub uses the Tailscale of Windows, so none has to be installed in this distro; check that Windows has it and that Windows programs can be called from here"
        : "tailscale CLI not found, but remoteOrigin is set, so other devices cannot reach the hub";
      return [checkFrom(id, T[id], { warns: [detail] }), ...skipRest("tailscale CLI not found", 1)];
    }
    const why = "not set up (tailscale CLI not found)";
    return TAILSCALE_IDS.map((rid) => skipped(rid, why));
  }
  const originSet = input.remoteOrigin !== null;
  let originHost: string | null = null;
  try {
    originHost = input.remoteOrigin === null ? null : new URL(input.remoteOrigin).hostname;
  } catch {
    originHost = null;
  }
  // The HTTPS port the origin names: an origin without a port means 443; null when unset or unparseable.
  let originPort: number | null = null;
  try {
    if (input.remoteOrigin !== null) {
      const url = new URL(input.remoteOrigin);
      originPort = url.port === "" ? 443 : Number(url.port);
    }
  } catch {
    originPort = null;
  }
  const tsNetOrigin = originHost?.toLowerCase().endsWith(".ts.net") ?? false;
  const otherTunnel = originSet && !tsNetOrigin;
  // The command to print: `tailscale.exe` when only the Windows host's CLI is reachable (WSL).
  const cmd =
    input.tailscaleBin !== null && isWindowsHostCli(input.tailscaleBin)
      ? "tailscale.exe"
      : "tailscale";
  const operator = (input.platform ?? "darwin") === "linux" && cmd === "tailscale";
  const status = await input.exec("tailscale", ["status", "--json"]);
  if (status.timedOut) {
    return [checkFrom(id, T[id], { warns: [SILENT] }), ...skipRest("no answer in time", 1)];
  }
  let parsed: TailscaleStatus | null = null;
  if (status.code === 0) parsed = parseTailscaleStatus(status.stdout);
  if (parsed !== null && !parsed.ok) {
    return [
      checkFrom(id, T[id], { fails: [parsed.drift] }),
      ...skipRest("tailscale not readable", 1),
    ];
  }
  if (parsed === null || parsed.backendState !== "Running") {
    const detail = `installed but not running; fix: ${cmd} up`;
    return [
      checkFrom(id, T[id], originSet ? { fails: [detail] } : { warns: [detail] }),
      ...skipRest("tailscale is not running", 1),
    ];
  }
  const dnsName = parsed.dnsName;
  const checks: Check[] = [];
  if (dnsName === null) {
    checks.push(checkFrom(id, T[id], { fails: ["drift: tailscale status has no Self.DNSName"] }));
  } else {
    checks.push(checkFrom(id, T[id], { passes: ["running"] }));
  }

  // remote.serve and remote.funnel
  let funnelAllowed = false;
  let apiHttpsPorts: number[] | null = null;
  const serve = await input.exec("tailscale", ["serve", "status", "--json"]);
  if (serve.timedOut) {
    checks.push(checkFrom("remote.serve", T["remote.serve"], { warns: [SILENT] }));
  } else if (serve.code !== 0) {
    checks.push(
      checkFrom("remote.serve", T["remote.serve"], {
        fails: [
          `drift: tailscale serve status exited with code ${serve.code}` +
            (operator ? `; if access is denied, run once: ${LINUX_OPERATOR_HINT}` : ""),
        ],
      }),
    );
  } else {
    let json: unknown;
    let serveResult: ServeParse;
    try {
      json = JSON.parse(serve.stdout);
      serveResult = parseServeStatus(json, {
        apiPort: input.apiPort,
        hookPort: input.hookPort,
        dnsName,
        httpsPort: originSet && originPort !== null ? originPort : "any",
      });
    } catch {
      serveResult = { ok: false, drift: "drift: serve status is not JSON" };
    }
    if (!serveResult.ok) {
      checks.push(checkFrom("remote.serve", T["remote.serve"], { fails: [serveResult.drift] }));
    } else {
      funnelAllowed = serveResult.findings.funnelAllowed;
      apiHttpsPorts = serveResult.findings.apiHttpsPorts;
      const fails: string[] = [];
      const warns: string[] = [];
      if (serveResult.findings.hookTargeted) fails.push("a serve mapping targets the hook port");
      const wantPort = originSet && originPort !== null ? originPort : null;
      const missing =
        `no serve mapping of https://${dnsName ?? "<name>"}${portSuffix(wantPort)} to 127.0.0.1:${input.apiPort}` +
        `; fix: ${cmd} serve --bg --https=${wantPort ?? 47843} http://127.0.0.1:${input.apiPort}` +
        (operator ? ` (once, so serve runs without sudo: ${LINUX_OPERATOR_HINT})` : "");
      if (!serveResult.findings.apiMapped && !otherTunnel) {
        if (tsNetOrigin) fails.push(missing);
        else warns.push(`${missing} (remoteOrigin not set)`);
      }
      if (otherTunnel && fails.length === 0) {
        // Another tunnel carries the hub: the mapping is not Tailscale's to provide.
        checks.push(skipped("remote.serve", "remoteOrigin is another tunnel"));
      } else {
        checks.push(
          checkFrom("remote.serve", T["remote.serve"], {
            fails,
            warns,
            passes: [
              `https://${dnsName}${portSuffix(serveResult.findings.apiHttpsPorts[0] ?? null)} maps to 127.0.0.1:${input.apiPort}`,
            ],
          }),
        );
      }
    }
  }
  const funnel = await input.exec("tailscale", ["funnel", "status"]);
  const funnelState = funnel.code === 0 ? parseFunnelStatus(funnel.stdout) : "drift";
  const funnelFails: string[] = [];
  if (funnelState === "on" || funnelAllowed) funnelFails.push("Funnel is on: the hub is public");
  if (funnelState === "drift" && !funnel.timedOut) {
    funnelFails.push(
      funnel.code === 0
        ? "drift: tailscale funnel status output is not recognized"
        : `drift: tailscale funnel status exited with code ${funnel.code}`,
    );
  }
  checks.push(
    checkFrom("remote.funnel", T["remote.funnel"], {
      fails: funnelFails,
      warns: funnel.timedOut ? [SILENT] : [],
      passes: ["Funnel is off"],
    }),
  );

  // remote.origin
  if (dnsName === null) {
    checks.push(skipped("remote.origin", "no tailnet name"));
  } else if (otherTunnel) {
    checks.push(skipped("remote.origin", "remoteOrigin is another tunnel"));
  } else if (input.remoteOrigin === null) {
    // Hint with the port Serve maps (prefer 443, else the first found); nothing to name without one.
    const found = apiHttpsPorts?.includes(443) ? 443 : (apiHttpsPorts?.[0] ?? null);
    checks.push(
      checkFrom("remote.origin", T["remote.origin"], {
        warns: [`run agent-hub remote set-origin https://${dnsName}${portSuffix(found)}`],
      }),
    );
  } else {
    const fails: string[] = [];
    let url: URL | null = null;
    try {
      url = new URL(input.remoteOrigin);
    } catch {
      url = null;
    }
    if (url === null || url.protocol !== "https:" || url.hostname !== dnsName.toLowerCase()) {
      fails.push(`remoteOrigin differs from https://${dnsName}`);
    } else if (
      apiHttpsPorts !== null &&
      originPort !== null &&
      !apiHttpsPorts.includes(originPort)
    ) {
      fails.push(
        `remoteOrigin port ${originPort} is not a Serve HTTPS port that maps / to the API` +
          ` (found: ${apiHttpsPorts.length === 0 ? "none" : apiHttpsPorts.join(", ")})`,
      );
    }
    checks.push(
      checkFrom("remote.origin", T["remote.origin"], {
        fails,
        passes: [`remoteOrigin is ${input.remoteOrigin.replace(/\/+$/, "")}`],
      }),
    );
  }

  // remote.name: compared, never printing the project name
  const label = normalize((dnsName ?? "").split(".")[0] ?? "");
  const host = normalize(parsed.hostName ?? "");
  const hit = input.projectNames
    .map(normalize)
    .filter((name) => name.length >= 3)
    .some((name) => label.includes(name) || host.includes(name));
  checks.push(
    checkFrom("remote.name", T["remote.name"], {
      warns: hit
        ? ["the machine name contains a registered project name (public certificate logs)"]
        : [],
      passes: [
        input.projectNames.length === 0
          ? "no project names to compare (core not reachable or none registered)"
          : "no registered project name in the machine name",
      ],
    }),
  );
  return checks;
}

/** The verdict over a listener list, the same words whichever tool produced it. */
function listenVerdict(
  id: "remote.listen",
  listeners: readonly Listener[],
  input: RemoteInput,
): Check {
  if (listeners.length === 0) {
    return checkFrom(id, T[id], { warns: ["no listening sockets found for the core"] });
  }
  return checkFrom(id, T[id], {
    fails: listeners
      .filter((listener) => !listener.loopback)
      .map((listener) => `the core listens on ${listener.addr}:${listener.port}`),
    warns:
      input.apiIpv6 === "taken"
        ? [
            `another program listens on [::1]:${input.apiPort}, so http://localhost:${input.apiPort} may lead to it; stop it, then run agent-hub restart`,
          ]
        : [],
    passes: [
      `${listeners.length} listener(s), all on loopback` +
        (input.apiIpv6 === "unavailable" ? "; none on [::1] (no IPv6 here)" : ""),
    ],
  });
}

/**
 * macOS: `lsof` names every listener of the pid, so it stays (a connect probe could only test
 * the two known ports). Linux reads `/proc`; Windows reads `netstat -ano`. If that cannot be
 * read, the connect probe asks the API and hook ports on every non-loopback address and says it
 * is partial.
 */
async function listenCheck(input: RemoteInput): Promise<Check> {
  const id = "remote.listen";
  if (input.corePid === null) return skipped(id, "core not reachable");
  const os = input.platform ?? "darwin";
  if (os === "darwin") return lsofListenCheck(input, input.corePid);
  let read: ListenerRead;
  if (os === "linux") {
    read = await readProcListeners(input.corePid, input.procIo ?? realProcIo);
  } else {
    const result = await input.exec("netstat", ["-ano"]);
    read =
      result.code === 0
        ? parseNetstat(result.stdout, input.corePid)
        : {
            ok: false,
            why:
              result.code === -1
                ? "netstat could not run"
                : `netstat exited with code ${result.code}`,
          };
  }
  if (read.ok) return listenVerdict(id, read.listeners, input);
  const outcome = await connectProbe(
    [input.apiPort, input.hookPort],
    input.connectIo ?? realConnectIo,
  );
  if (outcome.open.length > 0) {
    return checkFrom(id, T[id], {
      fails: outcome.open.map((where) => `the core answers on ${where}`),
    });
  }
  if (outcome.probed === 0) {
    return checkFrom(id, T[id], {
      warns: [
        `the listener list cannot be read (${read.why}) and this machine has no other address to probe`,
      ],
    });
  }
  return checkFrom(id, T[id], {
    warns: [
      `the listener list cannot be read (${read.why}); partial proof only: on ${outcome.probed} non-loopback address(es) the API and hook ports gave ${outcome.refused} refused and ${outcome.unknown} unanswered probe(s)` +
        (outcome.unknown > 0 ? " (a firewall may hide a listener)" : ""),
    ],
  });
}

async function lsofListenCheck(input: RemoteInput, corePid: number): Promise<Check> {
  const id = "remote.listen";
  const result = await input.exec("lsof", [...LSOF_ARGS, String(corePid)]);
  if (result.code === -1) return skipped(id, "lsof could not run");
  if (result.code !== 0 && !(result.code === 1 && result.stdout.trim().length === 0)) {
    return checkFrom(id, T[id], { fails: [`drift: lsof exited with code ${result.code}`] });
  }
  const parsed = parseLsofListen(result.stdout);
  if (!parsed.ok) return checkFrom(id, T[id], { fails: [parsed.drift] });
  return listenVerdict(id, parsed.listeners, input);
}
