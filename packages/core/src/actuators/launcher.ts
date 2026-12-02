/**
 * The launcher (AD-41): starts one detached session host at a registered project's root with
 * the user's first prompt. Accepted only after the host said `ready`, acked the first message
 * and the first turn started, within `launchTimeoutMs`; otherwise `launch_failed {stage}` with
 * the host's process group killed and its socket removed.
 *
 * Stages: `spawn` (no usable `claude`, a socket path over 103 bytes, the host could not be
 * spawned), `init` (the host or its CLI ended, or refused, before the first turn started),
 * `timeout` (no `ready` or no turn in time).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants, lstatSync, rmSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ErrorCodes, type PermissionMode } from "@agent-hub/contract";
import { HOST_HELLO_TIMEOUT_MS, type HostSpec, hostSocketName } from "@agent-hub/contract/host";
import { ulid } from "ulid";
import {
  type HostLink,
  type HostLinks,
  LinkError,
  type LinkFrame,
} from "../adapters/host-link/link.ts";
import type { Roster } from "../domain/roster.ts";
import { type HostSignal, stampOf, systemClock } from "../domain/signals.ts";
import type { Logger } from "../log.ts";
import type { Db } from "../store/db.ts";
import { endHost, insertHost } from "../store/hosts.ts";
import { getProject } from "../store/projects.ts";

/** macOS `sun_path` holds 104 bytes including the terminating NUL. */
export const SOCKET_PATH_MAX_BYTES = 103;
const CONNECT_RETRY_MS = 100;
const KILL_GRACE_MS = 2_000;

/** The session host this checkout runs: its source in dev (`.ts` core), else the build. */
export function defaultHostEntry(): string {
  const fromSource = import.meta.url.endsWith(".ts");
  return fileURLToPath(
    new URL(
      fromSource ? "../../../session-host/src/main.ts" : "../../../session-host/dist/main.js",
      import.meta.url,
    ),
  );
}

/** Node flags for an entry: TypeScript sources resolve workspace packages to their sources. */
export function hostExecArgv(entry: string): string[] {
  return entry.endsWith(".ts") ? ["--conditions=development"] : [];
}

/**
 * The host's environment (AD-39; Architect decision, E02 story 2): the core's env minus every
 * `CLAUDE_*` variable, `CLAUDECODE` and every `AGENT_HUB_*` variable, `PWD` = the root.
 */
export function cleanHostEnv(env: NodeJS.ProcessEnv, projectRoot: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith("CLAUDE_") || key === "CLAUDECODE" || key.startsWith("AGENT_HUB_")) {
      continue;
    }
    out[key] = value;
  }
  out.PWD = projectRoot;
  return out;
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return lstatSync(path).isFile() || lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** `claudeBin` is absolute and executable, or a bare name found on `PATH`. */
export function claudeBinUsable(claudeBin: string, path = process.env.PATH ?? ""): boolean {
  if (claudeBin.includes("/")) return isAbsolute(claudeBin) && executable(claudeBin);
  return path
    .split(delimiter)
    .filter((dir) => dir.length > 0)
    .some((dir) => executable(join(dir, claudeBin)));
}

/**
 * The spec a launch hands its host on stdin. `devMcpServers` (config) is copied only for a dev
 * core (`coreDev`), so a production core never hands MCP servers to its hosts (E02 story 6).
 */
export function launchSpecOf(args: {
  sessionId: string;
  projectRoot: string;
  input: Pick<LaunchInput, "permissionMode" | "model">;
  title: string | null;
  config: Pick<LauncherOptions["config"], "claudeBin" | "hostIdleStopMin" | "devMcpServers">;
  paths: LauncherOptions["paths"];
  coreDev: boolean;
}): HostSpec {
  const { sessionId, projectRoot, input, title, config, paths, coreDev } = args;
  return {
    v: 1,
    sessionId,
    mode: "launch",
    projectRoot,
    cwd: projectRoot,
    claudeBin: config.claudeBin,
    hostsDir: paths.hosts,
    tokenPath: paths.hostToken,
    idleStopMin: config.hostIdleStopMin,
    logDir: paths.logs,
    coreDev,
    ...(coreDev && config.devMcpServers ? { devMcpServers: config.devMcpServers } : {}),
    ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(title ? { title } : {}),
  };
}

export interface LaunchInput {
  projectId: string;
  prompt: string;
  title?: string | undefined;
  permissionMode?: PermissionMode | undefined;
  model?: string | undefined;
}

export type LaunchOutcome =
  | { ok: true; sessionId: string }
  | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

export interface LauncherOptions {
  db: Db;
  roster: Roster;
  links: HostLinks;
  log: Logger;
  config: {
    claudeBin: string;
    maxHosts: number;
    launchTimeoutMs: number;
    allowBypassLaunch: boolean;
    hostIdleStopMin: number;
    sessionHostEntry?: string | undefined;
    /** Dev only: copied into the host spec when `coreDev` (config `devMcpServers`). */
    devMcpServers?: Record<string, unknown> | undefined;
  };
  paths: { hosts: string; hostToken: string; logs: string };
  /** The core runs with `AGENT_HUB_DEV=1`. */
  coreDev: boolean;
  /** Applies a host signal (HL4 for a launch that failed after `ready`). */
  onSignal: (signal: HostSignal) => void;
  env?: NodeJS.ProcessEnv;
}

type Stage = "spawn" | "init" | "timeout";

class LaunchFailure extends Error {
  readonly stage: Stage;
  constructor(stage: Stage, why: string) {
    super(why);
    this.stage = stage;
  }
}

export class Launcher {
  private readonly options: LauncherOptions;
  /** Launches running now, by session id. */
  private readonly inFlight = new Set<string>();

  constructor(options: LauncherOptions) {
    this.options = options;
  }

  /** A launch for `sessionId` runs now (the host watcher leaves its socket alone). */
  isLaunching(sessionId: string): boolean {
    return this.inFlight.has(sessionId);
  }

  /**
   * Hosts counted against `maxHosts`, each session once: hosts that hold a session (HL1 seen,
   * no HL4 yet; linked or not) plus launches in flight that are not holding one yet.
   */
  get hostCount(): number {
    const { roster } = this.options;
    let pending = 0;
    for (const sessionId of this.inFlight) if (!roster.hostView(sessionId)?.held) pending += 1;
    return roster.heldHostCount() + pending;
  }

  async launch(input: LaunchInput): Promise<LaunchOutcome> {
    const { db, config, log } = this.options;
    const project = getProject(db, input.projectId);
    if (!project) {
      return {
        ok: false,
        status: 404,
        code: ErrorCodes.projectNotFound,
        message: "Unknown project.",
      };
    }
    if (input.permissionMode === "bypassPermissions" && !config.allowBypassLaunch) {
      return {
        ok: false,
        status: 400,
        code: ErrorCodes.badRequest,
        message: "bypassPermissions launches are off (config allowBypassLaunch).",
      };
    }
    if (this.hostCount >= config.maxHosts) {
      return {
        ok: false,
        status: 409,
        code: ErrorCodes.hostLimitReached,
        message: `At most ${config.maxHosts} hub agents run at once.`,
        details: { maxHosts: config.maxHosts },
      };
    }
    const sessionId = randomUUID();
    const title = input.title?.trim() ? input.title.trim() : null;
    this.inFlight.add(sessionId);
    const started = Date.now();
    this.options.roster.expectHost(sessionId, { title, projectId: project.id });
    try {
      await this.run(sessionId, project.rootPath, input, title);
      log.info("launch_accepted", { sessionId, projectId: project.id, ms: Date.now() - started });
      return { ok: true, sessionId };
    } catch (error) {
      const stage = error instanceof LaunchFailure ? error.stage : "init";
      log.warn("launch_failed", {
        sessionId,
        projectId: project.id,
        stage,
        why: error instanceof LaunchFailure ? error.message : "internal",
        ms: Date.now() - started,
      });
      return {
        ok: false,
        status: 502,
        code: ErrorCodes.launchFailed,
        message: `The agent could not be started (${stage}).`,
        details: { stage },
      };
    } finally {
      this.inFlight.delete(sessionId);
      this.options.roster.forgetExpected(sessionId);
    }
  }

  private async run(
    sessionId: string,
    projectRoot: string,
    input: LaunchInput,
    title: string | null,
  ): Promise<void> {
    const { config, paths, log } = this.options;
    const deadline = Date.now() + config.launchTimeoutMs;
    const socketPath = join(paths.hosts, hostSocketName(sessionId));
    if (Buffer.byteLength(socketPath, "utf8") > SOCKET_PATH_MAX_BYTES) {
      throw new LaunchFailure("spawn", "socket_path_too_long");
    }
    if (!claudeBinUsable(config.claudeBin)) throw new LaunchFailure("spawn", "claude_bin_missing");

    const spec = launchSpecOf({
      sessionId,
      projectRoot,
      input,
      title,
      config,
      paths,
      coreDev: this.options.coreDev,
    });
    const entry = config.sessionHostEntry ?? defaultHostEntry();
    let child: ChildProcess;
    try {
      child = spawn(process.execPath, [...hostExecArgv(entry), entry], {
        cwd: projectRoot,
        detached: true,
        stdio: ["pipe", "ignore", "ignore"],
        env: cleanHostEnv(this.options.env ?? process.env, projectRoot),
      });
    } catch {
      throw new LaunchFailure("spawn", "spawn_threw");
    }
    let spawnError = false;
    let exited = false;
    const exit = new Promise<void>((resolve) => {
      child.once("exit", () => {
        exited = true;
        resolve();
      });
    });
    child.once("error", () => {
      spawnError = true;
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(`${JSON.stringify(spec)}\n`);
    child.unref();
    log.info("host_spawned", { sessionId, hostPid: child.pid ?? null });

    let link: HostLink | null = null;
    let unsubscribe: (() => void) | null = null;
    try {
      if (child.pid === undefined) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        throw new LaunchFailure("spawn", "no_pid");
      }
      link = await this.connect(sessionId, socketPath, child.pid, deadline, () => {
        if (spawnError) return "spawn";
        if (exited) return "init";
        return null;
      });
      // HL1 was applied; without a roster session (the cwd left every registered root, e.g.
      // the project was removed meanwhile) nothing could show or steer it: give up now.
      if (!this.options.roster.entry(sessionId))
        throw new LaunchFailure("init", "no_roster_session");
      const readyAt = Date.now();
      try {
        insertHost(this.options.db, {
          sessionId,
          hostPid: child.pid,
          claudePid: link.claudePid,
          socketPath,
          origin: "launch",
          startedAt: readyAt,
        });
      } catch (error) {
        log.error("host_row_failed", {
          sessionId,
          code: String((error as { code?: unknown }).code ?? "unknown"),
        });
      }

      // Watch frames before the first message, so a quick `turn started` is not missed.
      let turnStarted = false;
      let ended = false;
      const watcher = new Promise<void>((resolve) => {
        const check = (frame: LinkFrame | null) => {
          if (frame?.t === "turn" && frame.phase === "started") turnStarted = true;
          if (frame?.t === "exiting") ended = true;
          if (turnStarted || ended) resolve();
        };
        const established = link as HostLink;
        unsubscribe = established.onFrame(check);
        void exit.then(() => {
          ended = true;
          resolve();
        });
      });
      // The first message's ack is bounded by the launch deadline too.
      const result = await link.command(
        { t: "message", text: input.prompt, msgId: `msg_${ulid()}` },
        Math.max(1, Math.min(this.options.links.options.commandTimeoutMs, deadline - Date.now())),
      );
      if (result.kind === "failed") {
        throw new LaunchFailure(
          result.why === "timeout" ? "timeout" : "init",
          `first_message_${result.why}`,
        );
      }
      if (!result.ack.ok) {
        throw new LaunchFailure("init", `first_message_${result.ack.code ?? "refused"}`);
      }
      if (Date.now() >= deadline && !turnStarted) throw new LaunchFailure("timeout", "no_turn");
      const remaining = deadline - Date.now();
      if (!turnStarted && !ended) {
        await Promise.race([
          watcher,
          new Promise((resolve) => setTimeout(resolve, Math.max(0, remaining))),
        ]);
      }
      if (turnStarted && !link.closed) return;
      if (ended || link.closed) throw new LaunchFailure("init", "ended_before_turn");
      throw new LaunchFailure("timeout", "no_turn");
    } catch (error) {
      await this.cleanup(sessionId, socketPath, child, exit, link);
      throw error;
    } finally {
      (unsubscribe as (() => void) | null)?.();
    }
  }

  /** Connects with retries every 100 ms until the deadline. */
  private async connect(
    sessionId: string,
    socketPath: string,
    hostPid: number,
    deadline: number,
    gone: () => Stage | null,
  ): Promise<HostLink> {
    for (;;) {
      const stage = gone();
      if (stage !== null) throw new LaunchFailure(stage, "host_gone_before_ready");
      if (Date.now() >= deadline) throw new LaunchFailure("timeout", "no_ready");
      try {
        // The hello wait never runs past the launch deadline.
        const helloMs = Math.max(1, Math.min(HOST_HELLO_TIMEOUT_MS, deadline - Date.now()));
        return await this.options.links.connect(sessionId, socketPath, hostPid, helloMs);
      } catch (error) {
        if (!(error instanceof LinkError)) throw error;
        if (error.code === "unauthenticated" || error.code === "error") {
          throw new LaunchFailure("init", `link_${error.code}`);
        }
        await new Promise((resolve) => setTimeout(resolve, CONNECT_RETRY_MS));
      }
    }
  }

  /** Kills the host's process group (SIGTERM, SIGKILL after 2 s) and removes its socket. */
  private async cleanup(
    sessionId: string,
    socketPath: string,
    child: ChildProcess,
    exit: Promise<void>,
    link: HostLink | null,
  ): Promise<void> {
    link?.close();
    const pid = child.pid;
    if (pid !== undefined) {
      const kill = (signal: NodeJS.Signals) => {
        try {
          process.kill(-pid, signal);
        } catch {
          // the group is gone
        }
      };
      if (child.exitCode === null && child.signalCode === null) {
        kill("SIGTERM");
        const done = await Promise.race([
          exit.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), KILL_GRACE_MS)),
        ]);
        if (!done) kill("SIGKILL");
      }
      // The CLI shares the group; make sure nothing of it outlives the host.
      kill("SIGKILL");
    }
    try {
      if (lstatSync(socketPath).isSocket()) rmSync(socketPath);
    } catch {
      // never created, or already removed
    }
    if (link !== null) {
      const at = stampOf(systemClock);
      this.options.onSignal({
        kind: "host",
        sessionId,
        frame: { t: "link_lost", hostAlive: false },
        at,
      });
      try {
        endHost(this.options.db, sessionId, at.wall, "launch_failed");
      } catch {
        // the row may not exist
      }
    }
  }
}
