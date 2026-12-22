import { join, resolve } from "node:path";
import { envValue, expandHome as platformExpandHome } from "@agent-hub/platform/paths";

/** Process-level settings from the environment (never from `config.json`). */
export interface Settings {
  /** State dir: `AGENT_HUB_HOME`, default `~/.agent-hub`. */
  home: string;
  /** Added to both configured ports: `AGENT_HUB_PORT_OFFSET`, default 0. */
  portOffset: number;
  /** `AGENT_HUB_DEV=1`: dev-only behaviour (e.g. debug routes in later stories). */
  dev: boolean;
  /**
   * `AGENT_HUB_THROWAWAY=1`: the hub of `agent-hub interface try` (FB-106). It never touches the
   * computer's install or Tailscale, and it can be told to lose answers.
   */
  throwaway: boolean;
  /**
   * Dev record mode: `AGENT_HUB_HOOK_RECORD_DIR` (absolute), honoured only with
   * `AGENT_HUB_DEV=1`; null otherwise.
   */
  hookRecordDir: string | null;
}

export class SettingsError extends Error {
  readonly key: string;
  constructor(key: string, message: string) {
    super(message);
    this.name = "SettingsError";
    this.key = key;
  }
}

export interface HomePaths {
  home: string;
  config: string;
  lock: string;
  hookUrl: string;
  /** `Authorization: Bearer <token>` header line for the shim (0600, AD-27). */
  hookToken: string;
  /** The hub's VAPID key pair for Web Push (0600, AD-75). */
  vapid: string;
  /** Local admin socket for the CLI (AD-29): HTTP over a Unix socket, mode 0600. */
  adminSock: string;
  db: string;
  logs: string;
  backup: string;
  /** Session-host sockets `<sessionId>.sock` (dir 0700, AD-39). */
  hosts: string;
  /** Uploaded files, 12 h (FB-62; dir 0700, `<sessionId>/` and `staged/` below it). */
  uploads: string;
  /** Token a core presents in its `hello` to a session host (0600, AD-44). */
  hostToken: string;
  /** FB-83: one file per machine (another hub), each with a device key (dir 0700). */
  machines: string;
}

export function expandHome(path: string): string {
  return platformExpandHome(path);
}

export function readSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const rawHome = envValue(env, "AGENT_HUB_HOME");
  const home = resolve(expandHome(rawHome && rawHome.length > 0 ? rawHome : "~/.agent-hub"));

  const rawOffset = env.AGENT_HUB_PORT_OFFSET;
  let portOffset = 0;
  if (rawOffset !== undefined && rawOffset !== "") {
    if (!/^\d+$/.test(rawOffset) || Number(rawOffset) > 65535) {
      throw new SettingsError("AGENT_HUB_PORT_OFFSET", "must be an integer from 0 to 65535");
    }
    portOffset = Number(rawOffset);
  }

  const dev = env.AGENT_HUB_DEV === "1";
  const rawRecord = env.AGENT_HUB_HOOK_RECORD_DIR;
  const hookRecordDir =
    dev && rawRecord !== undefined && rawRecord !== "" ? resolve(expandHome(rawRecord)) : null;

  return { home, portOffset, dev, throwaway: env.AGENT_HUB_THROWAWAY === "1", hookRecordDir };
}

export function homePaths(home: string): HomePaths {
  return {
    home,
    config: join(home, "config.json"),
    lock: join(home, "core.lock"),
    hookUrl: join(home, "hook.url"),
    hookToken: join(home, "hook.token"),
    vapid: join(home, "vapid.json"),
    adminSock: join(home, "admin.sock"),
    db: join(home, "hub.db"),
    logs: join(home, "logs"),
    backup: join(home, "backup"),
    hosts: join(home, "hosts"),
    uploads: join(home, "uploads"),
    hostToken: join(home, "host.token"),
    machines: join(home, "machines"),
  };
}
