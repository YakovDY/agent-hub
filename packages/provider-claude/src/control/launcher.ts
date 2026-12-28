/**
 * The launcher (AD-41): starts one detached session host at a registered project's root with
 * the user's first prompt. Accepted only after the host said `ready`, acked the first message
 * and the first turn started, within `launchTimeoutMs`; otherwise `launch_failed {stage}` with
 * the host's process group killed and its socket removed.
 *
 * Stages: `spawn` (no usable `claude`, a socket path over 103 bytes, the host could not be
 * spawned), `init` (the host or its CLI ended, or refused, before the first turn started),
 * `timeout` (no `ready` or no turn in time).
 *
 * Continue (AD-42, E02 story 4) runs the same path in `mode: continue` (SDK `resume`) in the
 * session's recorded working directory, after a holder guard whose final check and the
 * in-flight reservation are one synchronous step: nothing live, no registry entry, no live
 * host socket, no launch or continue in flight.
 */
import type { ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { accessSync, constants, lstatSync } from "node:fs";
import { delimiter, isAbsolute, join, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { type EffortLevel, ErrorCodes, type PermissionMode } from "@agent-hub/contract";
import { ProviderError, type SessionPlace } from "@agent-hub/contract/provider/v2";
import {
  type ContinueInput,
  type LaunchAnswer,
  type LaunchInput,
  type LaunchOutcome,
  SAFE_MODEL,
} from "@agent-hub/core/internal/api/steer-ports";
import {
  AttachmentDelivery,
  type PreparedAttachments,
  uploadRefusal,
} from "@agent-hub/core/internal/domain/attachments";
import { isUnder } from "@agent-hub/core/internal/domain/membership";
import type { AnswerLedger, PendingAnswer } from "@agent-hub/core/internal/domain/metrics/answers";
import { UploadError, type UploadService } from "@agent-hub/core/internal/domain/uploads";
import type { Db } from "@agent-hub/core/internal/store/db";
import { getProject, localRoot } from "@agent-hub/core/internal/store/projects";
import { stampOf, systemClock } from "@agent-hub/platform/clock";
import { ipc as defaultIpc, type Ipc } from "@agent-hub/platform/ipc";
import { realPathOf } from "@agent-hub/platform/layout";
import { createProcessLifecycle, type ProcessLifecycle } from "@agent-hub/platform/lifecycle";
import type { Logger } from "@agent-hub/platform/log";
import { createPaths, type Paths } from "@agent-hub/platform/paths";
import {
  HOST_HELLO_TIMEOUT_MS,
  type HostSpec,
  hostSocketName,
  hostTakesUploads,
} from "@agent-hub/session-host/protocol";
import { ulid } from "ulid";
import { type HostLink, type HostLinks, LinkError, type LinkFrame } from "../host-link/link.ts";
import { PROBE_TIMEOUT_MS, probeHostSocket, type SocketProbe } from "../host-link/probe.ts";
import type { HostStore } from "../host-store.ts";
import type { ClaudeSessions } from "../sessions.ts";
import type { HostSignal } from "../signals.ts";
import { peerMessagesSpec } from "./peer-messages.ts";
import type { TakeOverOutcome } from "./take-over.ts";

/** macOS `sun_path` holds 104 bytes including the terminating NUL. */
export const SOCKET_PATH_MAX_BYTES = 103;
const CONNECT_RETRY_MS = 100;
const KILL_GRACE_MS = 2_000;
/** The continue guard waits this long at most for a registry rescan, then uses the last signal. */
export const CONTINUE_RESCAN_MS = 1_000;
/** `run` failed because another host answered on the session's socket (it holds it). */
const SOCKET_HELD = "socket_held";
/** A session id the continue guard accepts (anything else is `session_not_found`). */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The session host this checkout or bundle runs: its source in dev (`.ts` core), else the
 * build. A real path of the version folder (FB-98 D1), so an update that moves `current` never
 * changes what a running host is made of.
 */
export function defaultHostEntry(): string {
  const fromSource = import.meta.url.endsWith(".ts");
  return realPathOf(
    fileURLToPath(
      new URL(
        fromSource ? "../../../session-host/src/main.ts" : "../../../session-host/dist/main.js",
        import.meta.url,
      ),
    ),
  );
}

/** Node flags for an entry: TypeScript sources resolve workspace packages to their sources. */
export function hostExecArgv(entry: string): string[] {
  return entry.endsWith(".ts") ? ["--conditions=development"] : [];
}

/**
 * The host's environment (AD-39; Architect decision, E02 story 2): the core's env minus every
 * `CLAUDE_*` variable but `CLAUDE_CONFIG_DIR` (FB-95: the user's choice of profile, which the
 * core's own transcript reading follows too), `CLAUDECODE` and every `AGENT_HUB_*` variable,
 * `PWD` = the host's working directory (the project root for a launch, the session's recorded
 * cwd for a continue).
 */
export function cleanHostEnv(
  env: NodeJS.ProcessEnv,
  cwd: string,
  platform: string = process.platform,
): NodeJS.ProcessEnv {
  // Windows matches environment names case-insensitively (`Claude_...`, `Pwd`).
  const win = platform === "win32";
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    const name = win ? key.toUpperCase() : key;
    if (
      name === "CLAUDE_CONFIG_DIR" &&
      value !== undefined &&
      (win ? win32 : posix).isAbsolute(value)
    ) {
      out[key] = value;
      continue;
    }
    if (name.startsWith("CLAUDE_") || name === "CLAUDECODE" || name.startsWith("AGENT_HUB_")) {
      continue;
    }
    if (win && name === "PWD") continue;
    out[key] = value;
  }
  out.PWD = cwd;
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
 * The program to run for `claudeBin`, or null when there is none. POSIX: `claudeBin` itself
 * when `claudeBinUsable`. win32: a bare name or path is looked up with `PATHEXT`, and an npm
 * `claude.cmd` shim is unwrapped to the `claude.exe` it runs (a `.cmd` cannot be spawned
 * without a shell), so the host spec and the poller get a real exe.
 */
export function resolveClaudeExe(
  claudeBin: string,
  options: { platform?: string; env?: NodeJS.ProcessEnv; paths?: Paths } = {},
): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (platform !== "win32") return claudeBinUsable(claudeBin, env.PATH ?? "") ? claudeBin : null;
  const paths = options.paths ?? createPaths({ platform, env });
  return paths.resolveProgram(claudeBin);
}

/** What the poller and the setup checks run: the resolved exe on win32, `claudeBin` elsewhere. */
export function claudeExe(
  claudeBin: string,
  options: { platform?: string; env?: NodeJS.ProcessEnv; paths?: Paths } = {},
): string {
  if ((options.platform ?? process.platform) !== "win32") return claudeBin;
  return resolveClaudeExe(claudeBin, options) ?? claudeBin;
}

/**
 * The spec a launch hands its host on stdin. `devMcpServers` (config) is copied only for a dev
 * core (`coreDev`), so a production core never hands MCP servers to its hosts (E02 story 6).
 */
export function launchSpecOf(args: {
  sessionId: string;
  projectRoot: string;
  input: Pick<LaunchInput, "permissionMode" | "model" | "effort">;
  title: string | null;
  config: Pick<
    LauncherOptions["config"],
    "claudeBin" | "hostIdleStopMin" | "devMcpServers" | "promptSuggestions" | "peerMessageProjects"
  >;
  paths: LauncherOptions["paths"];
  coreDev: boolean;
  swttchHolder?: { registryDir: string } | null;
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
    ...(args.swttchHolder ? { swttchHolder: args.swttchHolder } : {}),
    ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    ...(title ? { title } : {}),
    ...(config.promptSuggestions ? { promptSuggestions: true } : {}),
    ...peerMessagesSpec(projectRoot, config.peerMessageProjects),
  };
}

export {
  type ContinueInput,
  type LaunchAnswer,
  type LaunchInput,
  type LaunchOutcome,
  SAFE_MODEL,
} from "@agent-hub/core/internal/api/steer-ports";

/**
 * What the continue guard reads besides the roster (set once at boot, after these exist):
 * where a session lives, the uncached transcript list of one directory, and a registry rescan.
 */
export interface ContinueSources {
  /**
   * The session's project and SDK `dir` (its recorded cwd): a roster session of a registered
   * project, else `at` (FB-94: where the hub found it), else the plugin's own list. Fails with
   * `session_not_found` when no registered project knows it, anything else when it cannot be read.
   */
  locate(sessionId: string, at?: SessionPlace): Promise<{ projectId: string; dir: string }>;
  /** Claude Code's session list of exactly `dir`, uncached (the transcript check). */
  listSessions(dir: string): Promise<ReadonlyArray<{ sessionId: string }>>;
  /** A best-effort Swttch registry rescan (its signal updates the roster). */
  rescanRegistry?: () => Promise<unknown>;
}

/** How `run` starts a host: a new session at the root, or a resumed one in its cwd. */
interface RunPlan {
  mode: "launch" | "continue";
  projectRoot: string;
  cwd: string;
  firstMessage: string;
  permissionMode?: PermissionMode | undefined;
  model?: string | undefined;
  effort?: EffortLevel | undefined;
  title: string | null;
  /** FB-62: upload ids of the first message (composed into `firstMessage` by `prepareUploads`). */
  attachments?: readonly string[] | undefined;
  /** FB-62: the checked and bound uploads, set by `prepareUploads`. */
  prepared?: PreparedAttachments;
  /** FB-62: the session's own uploads folder, passed to the host as `additionalDirectories`. */
  additionalDirectories?: string[];
  /** The host acked the first message: its uploads are delivered and marked sent. */
  delivered?: boolean;
  /** The first message's id, set by `run`. */
  messageId?: string;
  /** The answer ledger entry of the first message (AD-46), set by `run` before it is sent. */
  pending?: PendingAnswer;
  /** The first message's ack uuid, set by `run`. */
  firstUuid?: string | null;
}

export interface LauncherOptions {
  db: Db;
  /** The hosts this plugin started and that have not ended (plugin storage, P4b-3). */
  hosts: HostStore;
  roster: ClaudeSessions;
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
    /** FB-115: the host asks the SDK for prompt suggestions. */
    promptSuggestions?: boolean | undefined;
    /** FB-119: folders whose hosted sessions accept messages from other local sessions. */
    peerMessageProjects?: readonly string[] | undefined;
  };
  paths: { hosts: string; hostToken: string; logs: string };
  /** The core runs with `AGENT_HUB_DEV=1`. */
  coreDev: boolean;
  /** FB-62: the upload store; absent = no uploads folder is passed and attachments are refused. */
  uploads?: UploadService;
  /**
   * FB-72: the stored effort of a session is re-applied on every host start (Claude Code does not
   * keep it across a resume); a launch's own effort is stored.
   */
  settings?: {
    effortForStart(
      sessionId: string,
      explicit: EffortLevel | undefined,
      deviceId?: string | null,
    ): EffortLevel | undefined;
    launched(sessionId: string, effort: EffortLevel | undefined): void;
  };
  /** FB-7: the holder gate, read at each spawn (null: the host does not announce itself). */
  swttchHolder?: () => { registryDir: string } | null;
  /** FB-7 part 2: the take-over phase of `continue` with `takeOver` (absent: not offered). */
  takeOver?: {
    run(sessionId: string): Promise<TakeOverOutcome>;
    inProgress(sessionId: string): boolean;
  };
  /** Applies a host signal (HL4 for a launch that failed after `ready`). */
  onSignal: (signal: HostSignal) => void;
  /** Records the first message as a hub launch or continue (AD-46). */
  answers?: AnswerLedger;
  env?: NodeJS.ProcessEnv;
  /** Process lifecycle (tests inject a fake); default: this OS's. */
  lifecycle?: ProcessLifecycle;
  /** The OS the launch runs on (default: this one). */
  platform?: string;
  /**
   * FB-82 X8: the endpoints (default: the process's own). On pipes (win32) the host gets a random
   * pipe name in its spec and its record is put before the spec is written.
   */
  ipc?: Ipc;
}

type Stage = "spawn" | "init" | "timeout";

class LaunchFailure extends Error {
  readonly stage: Stage;
  constructor(stage: Stage, why: string) {
    super(why);
    this.stage = stage;
  }
}

function uploadRefused(error: UploadError): LaunchOutcome {
  const { status, code, message } = uploadRefusal(error);
  return { ok: false, status, code, message };
}

function takeOverBusy(): LaunchOutcome {
  return {
    ok: false,
    status: 409,
    code: ErrorCodes.channelBusy,
    message: "A take-over of this session is running.",
    details: { reason: "take_over_in_progress" },
  };
}

export class Launcher {
  private readonly options: LauncherOptions;
  /** Launches and continues running now, by session id. */
  private readonly inFlight = new Set<string>();
  private sources: ContinueSources | null = null;
  private readonly delivery: AttachmentDelivery | null;
  private readonly lifecycle: ProcessLifecycle;
  private readonly platform: string;
  private readonly ipc: Ipc;

  constructor(options: LauncherOptions) {
    this.options = options;
    this.ipc = options.ipc ?? defaultIpc;
    this.platform = options.platform ?? process.platform;
    this.lifecycle = options.lifecycle ?? createProcessLifecycle({ platform: this.platform });
    this.delivery = options.uploads ? new AttachmentDelivery(options.uploads) : null;
  }

  /** Gives the continue guard its sources (boot: after history and the registry exist). */
  setContinueSources(sources: ContinueSources): void {
    this.sources = sources;
  }

  /** A launch or continue for `sessionId` runs now (the host watcher leaves its socket alone). */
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
    const { db } = this.options;
    const project = getProject(db, input.projectId);
    // FB-83 (AD-119): a machine's project has no folder here, so Claude is never started for it.
    const root = project ? localRoot(project) : null;
    if (!project || root === null) {
      return {
        ok: false,
        status: 404,
        code: ErrorCodes.projectNotFound,
        message: "Unknown project.",
      };
    }
    if (input.model !== undefined && !SAFE_MODEL.test(input.model)) {
      return {
        ok: false,
        status: 400,
        code: ErrorCodes.badRequest,
        message: "The model name has characters a model name never has.",
      };
    }
    const refused = this.admissionRefusal(input.permissionMode);
    if (refused) return refused;
    const sessionId = randomUUID();
    const title = input.title?.trim() ? input.title.trim() : null;
    this.inFlight.add(sessionId);
    return this.start(sessionId, project.id, {
      mode: "launch",
      projectRoot: root,
      cwd: root,
      firstMessage: input.prompt,
      attachments: input.attachments,
      permissionMode: input.permissionMode,
      model: input.model,
      effort: input.effort,
      title,
    });
  }

  /**
   * `sessions.continue` (AD-42): resumes a not-live session in a new host in its recorded cwd
   * with `text` as the first message. Async pre-checks first (where it lives, still under its
   * root, its transcript, a registry rescan, the host socket); then one synchronous step from
   * the final holder check to the in-flight reservation, so two continues (or a continue and a
   * launch or the host watcher) never start two hosts for one session.
   */
  async continue(input: ContinueInput): Promise<LaunchOutcome> {
    const { db } = this.options;
    const { sessionId } = input;
    if (input.model !== undefined && !SAFE_MODEL.test(input.model)) {
      return {
        ok: false,
        status: 400,
        code: ErrorCodes.badRequest,
        message: "The model name has characters a model name never has.",
      };
    }
    const notFound: LaunchOutcome = {
      ok: false,
      status: 404,
      code: ErrorCodes.sessionNotFound,
      message: "Unknown session.",
    };
    if (!SESSION_ID_PATTERN.test(sessionId)) return notFound;
    // FB-62: refuse bad uploads before anything irreversible (a take-over releases PhpStorm).
    if (input.attachments && input.attachments.length > 0) {
      if (!this.delivery) return uploadRefused(new UploadError("bad_request"));
      try {
        await this.delivery.precheck(sessionId, input.attachments);
      } catch (error) {
        if (error instanceof UploadError) return uploadRefused(error);
        throw error;
      }
    }
    // Fast path: a session the roster already shows held needs no SDK read.
    // A take-over of this session runs: no other continue may start a host meanwhile.
    if (this.options.takeOver?.inProgress(sessionId)) return takeOverBusy();
    let ownTakeOver = false;
    let early = this.holderRefusal(sessionId, "absent");
    if (early?.holder === "plugin" && input.takeOver === true) {
      // FB-7 part 2: release the plugin's hold first; the unchanged guard below still decides.
      const taken = this.options.takeOver
        ? await this.options.takeOver.run(sessionId)
        : ({
            ok: false,
            status: 422,
            code: ErrorCodes.unsupported,
            message: "The IDE plugin cannot hand this session over.",
            details: { reason: "release_not_offered" },
          } satisfies TakeOverOutcome);
      if (!taken.ok) return taken;
      ownTakeOver = true;
      early = this.holderRefusal(sessionId, "absent");
    }
    if (early) return this.refuse(sessionId, early);
    const sources = this.sources;
    const unavailable: LaunchOutcome = {
      ok: false,
      status: 404,
      code: ErrorCodes.transcriptUnavailable,
      message: "The session's transcript cannot be read.",
    };
    if (!sources) return unavailable;

    let located: { projectId: string; dir: string };
    try {
      located = await sources.locate(sessionId, input.at);
    } catch (error) {
      return error instanceof ProviderError && error.code === "session_not_found"
        ? notFound
        : unavailable;
    }
    const project = getProject(db, located.projectId);
    // The recorded cwd must still lie under its registered root (AD-42).
    const root = project ? localRoot(project) : null;
    if (!project || root === null || !isUnder(located.dir, root)) return notFound;
    try {
      const listed = await sources.listSessions(located.dir);
      if (!listed.some((entry) => entry.sessionId === sessionId)) return unavailable;
    } catch {
      return unavailable;
    }
    if (sources.rescanRegistry) await this.rescanBounded(sources.rescanRegistry);
    const probe = await this.probeSession(sessionId);

    // One step from here: no `await` until the session is reserved as in flight.
    // The take-over's own call is `ownTakeOver`: it ended its hold, so it passes.
    if (!ownTakeOver && this.options.takeOver?.inProgress(sessionId)) return takeOverBusy();
    const held = this.holderRefusal(sessionId, probe);
    if (held) return this.refuse(sessionId, held);
    const refused = this.admissionRefusal(input.permissionMode);
    if (refused) return refused;
    this.inFlight.add(sessionId);
    // FB-72: the effort is not kept by Claude Code across a resume: the hub's stored one (or this
    // call's choice, which is then stored and recorded as a switch) goes into the host's spec.
    let effort: EffortLevel | undefined;
    try {
      effort = this.options.settings?.effortForStart(sessionId, input.effort, input.deviceId);
    } catch (error) {
      this.options.log.warn("continue_effort_failed", {
        sessionId,
        name: error instanceof Error ? error.name : "unknown",
      });
      effort = input.effort;
    }
    return this.start(sessionId, project.id, {
      mode: "continue",
      projectRoot: root,
      cwd: located.dir,
      firstMessage: input.text,
      attachments: input.attachments,
      permissionMode: input.permissionMode,
      model: input.model,
      effort,
      title: null,
    });
  }

  /**
   * Is a hub host holding the session? POSIX: its socket file accepts connections. Pipes have no
   * file: the session's record says where the host listens, a record whose pid is dead is stale
   * without connecting, and a peer that proved the host token is live. Any other answer (no pipe
   * yet because the host is still starting, or one that did not answer in time) may be a host
   * that holds the session: unless the pid is known to be gone or another process, it is live
   * (two hosts must never run one session).
   */
  private async probeSession(sessionId: string): Promise<SocketProbe> {
    const { paths, hosts, links } = this.options;
    if (!this.ipc.pipes) {
      return probeHostSocket(join(paths.hosts, hostSocketName(sessionId)), undefined, this.ipc);
    }
    const record = hosts.get(sessionId);
    if (record === null) return "absent";
    if (!this.lifecycle.isAlive(record.hostPid)) return "stale";
    const probe = await this.ipc.probe(record.socketPath, links.options.token, PROBE_TIMEOUT_MS);
    if (probe === "live") return probe;
    const { hostPid: pid, startTime } = record;
    const identity = await this.lifecycle.identify({ pid, startTime });
    return identity === "gone" || identity === "other" ? "stale" : "live";
  }

  /**
   * The holder guard's synchronous part: `session_live` with the holder when the roster shows
   * the session live, the registry lists it (`plugin`), or a host holds or is starting for it
   * (`host`: in flight, linked, a held view, or its socket accepts connections).
   */
  private holderRefusal(
    sessionId: string,
    probe: "live" | "absent" | "stale",
  ): { holder: string } | null {
    const { roster, links } = this.options;
    const record = roster.entry(sessionId)?.record;
    if (record?.live) return { holder: record.holder };
    if (roster.registryListed(sessionId)) return { holder: "plugin" };
    if (
      this.inFlight.has(sessionId) ||
      links.get(sessionId) !== undefined ||
      roster.hostView(sessionId)?.held === true ||
      probe === "live"
    ) {
      return { holder: "host" };
    }
    return null;
  }

  private refuse(sessionId: string, held: { holder: string }): LaunchOutcome {
    this.options.log.info("continue_refused", {
      sessionId,
      code: ErrorCodes.sessionLive,
      holder: held.holder,
    });
    return {
      ok: false,
      status: 409,
      code: ErrorCodes.sessionLive,
      message: "Something live holds this session.",
      details: { holder: held.holder },
    };
  }

  /** `bypassPermissions` without `allowBypassLaunch` (400) or `maxHosts` reached (409). */
  private admissionRefusal(permissionMode: PermissionMode | undefined): LaunchOutcome | null {
    const { config } = this.options;
    if (permissionMode === "bypassPermissions" && !config.allowBypassLaunch) {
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
    return null;
  }

  /** A registry rescan, waited for at most `CONTINUE_RESCAN_MS`; a failure keeps the last signal. */
  private async rescanBounded(rescan: () => Promise<unknown>): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        rescan().catch(() => undefined),
        new Promise((resolve) => {
          timer = setTimeout(resolve, CONTINUE_RESCAN_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Starts the host for a session already reserved in `inFlight` and maps the result; the
   * reservation and the roster's expectation end with it.
   */
  private async start(sessionId: string, projectId: string, plan: RunPlan): Promise<LaunchOutcome> {
    const { log } = this.options;
    const kind = plan.mode === "launch" ? "launch" : "continue";
    const started = Date.now();
    this.options.roster.expectHost(sessionId, { title: plan.title, projectId });
    try {
      await this.prepareUploads(sessionId, plan);
      await this.run(sessionId, plan);
      log.info(`${kind}_accepted`, { sessionId, projectId, ms: Date.now() - started });
      const firstUuid = plan.firstUuid ?? null;
      const answer: LaunchAnswer | undefined = plan.pending
        ? { pending: plan.pending, kind, sdkUuid: firstUuid, projectId }
        : undefined;
      return { ok: true, sessionId, firstUuid, ...(answer ? { answer } : {}) };
    } catch (error) {
      // A launch that failed records nothing: the pending hash goes (AD-46).
      if (plan.pending) this.options.answers?.abort(plan.pending);
      // The new session never existed: its uploads are staged again, so a retry can bind them.
      if (plan.prepared && plan.mode === "launch" && !plan.delivered) {
        await this.delivery?.release(plan.prepared, sessionId);
      }
      if (error instanceof UploadError) {
        const { status, code, message } = uploadRefusal(error);
        log.info(`${kind}_refused`, { sessionId, code });
        return { ok: false, status, code, message };
      }
      // Another host answered on the socket and holds the session: it is live, not a failure.
      if (error instanceof LaunchFailure && error.message === SOCKET_HELD) {
        return this.refuse(sessionId, { holder: "host" });
      }
      const stage = error instanceof LaunchFailure ? error.stage : "init";
      log.warn(`${kind}_failed`, {
        sessionId,
        projectId,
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
      if (plan.prepared) this.delivery?.finish(plan.prepared);
      this.inFlight.delete(sessionId);
      this.options.roster.forgetExpected(sessionId);
    }
  }

  /**
   * FB-62: creates the session's own uploads folder (the host's `additionalDirectories`: never
   * the uploads root or the state dir) and, when the first message carries uploads, checks and
   * binds them and composes the text. An upload refusal is an `UploadError` the caller maps.
   */
  private async prepareUploads(sessionId: string, plan: RunPlan): Promise<void> {
    const { uploads, log } = this.options;
    if (!uploads) {
      if (plan.attachments && plan.attachments.length > 0) throw new UploadError("bad_request");
      return;
    }
    // A session id that is not a UUID (never one Claude Code made) has no uploads folder.
    try {
      plan.additionalDirectories = [await uploads.prepareSessionDir(sessionId)];
    } catch (error) {
      // Without attachments the folder is a convenience: launch without it (log the code only).
      if (plan.attachments && plan.attachments.length > 0) throw error;
      const code =
        error instanceof UploadError
          ? error.code
          : String((error as NodeJS.ErrnoException).code ?? "unknown");
      log.warn("uploads_dir_failed", { sessionId, code });
    }
    if (plan.attachments && plan.attachments.length > 0 && this.delivery) {
      plan.prepared = await this.delivery.prepare(sessionId, plan.attachments, plan.firstMessage);
      plan.firstMessage = plan.prepared.text;
    }
  }

  private async run(sessionId: string, plan: RunPlan): Promise<void> {
    const { config, paths, log } = this.options;
    const deadline = Date.now() + config.launchTimeoutMs;
    const pipes = this.ipc.pipes;
    // Pipes: a random name per launch (nobody can pre-create it); the length limit is for files.
    const socketPath = pipes
      ? this.ipc.newPipeName("host")
      : join(paths.hosts, hostSocketName(sessionId));
    if (!pipes && Buffer.byteLength(socketPath, "utf8") > SOCKET_PATH_MAX_BYTES) {
      throw new LaunchFailure("spawn", "socket_path_too_long");
    }
    const claudeBin = resolveClaudeExe(config.claudeBin, {
      platform: this.platform,
      env: this.options.env ?? process.env,
    });
    if (claudeBin === null) throw new LaunchFailure("spawn", "claude_bin_missing");

    // A continue passes no `title` and, unless the user picked one (FB-72), no `model` (the
    // transcript keeps the session's own, which survives a resume); the host
    // gives the SDK `resume` instead of `sessionId` for `mode: continue`.
    const holderGate = this.options.swttchHolder?.() ?? null;
    const spec: HostSpec = {
      v: 1,
      sessionId,
      mode: plan.mode,
      projectRoot: plan.projectRoot,
      cwd: plan.cwd,
      claudeBin,
      hostsDir: paths.hosts,
      tokenPath: paths.hostToken,
      idleStopMin: config.hostIdleStopMin,
      logDir: paths.logs,
      coreDev: this.options.coreDev,
      ...(this.options.coreDev && config.devMcpServers
        ? { devMcpServers: config.devMcpServers }
        : {}),
      ...(holderGate ? { swttchHolder: holderGate } : {}),
      ...(pipes ? { endpoint: socketPath } : {}),
      ...(plan.permissionMode ? { permissionMode: plan.permissionMode } : {}),
      ...(plan.model ? { model: plan.model } : {}),
      ...(plan.effort ? { effort: plan.effort } : {}),
      ...(plan.title ? { title: plan.title } : {}),
      ...(plan.additionalDirectories ? { additionalDirectories: plan.additionalDirectories } : {}),
      ...(config.promptSuggestions ? { promptSuggestions: true } : {}),
      ...peerMessagesSpec(plan.cwd, config.peerMessageProjects),
    };
    const entry = config.sessionHostEntry ?? defaultHostEntry();
    let child: ChildProcess;
    try {
      child = this.lifecycle.spawnDetached(
        realPathOf(process.execPath),
        [...hostExecArgv(entry), entry],
        {
          cwd: plan.cwd,
          stdio: ["pipe", "ignore", "ignore"],
          env: cleanHostEnv(this.options.env ?? process.env, plan.cwd, this.platform),
        },
      );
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
    // Pipes: the record replaces the socket file as the session's lock, so it exists before the
    // host can read its spec (a core that dies in between leaves a host that reads an empty spec
    // and exits).
    if (pipes && child.pid !== undefined) {
      try {
        this.options.hosts.put(sessionId, {
          hostPid: child.pid,
          claudePid: null,
          socketPath,
          origin: plan.mode,
          startedAt: Date.now(),
          startTime: null,
        });
      } catch (error) {
        child.stdin?.end();
        child.unref();
        log.error("host_record_failed", {
          sessionId,
          code: String((error as { code?: unknown }).code ?? "unknown"),
        });
        throw new LaunchFailure("spawn", "host_record_failed");
      }
    }
    child.stdin?.end(`${JSON.stringify(spec)}\n`);
    child.unref();
    log.info("host_spawned", { sessionId, hostPid: child.pid ?? null });
    // The host's start time is read while the link is being made, never waited for: a record
    // put before it is known is completed when it arrives.
    let startTime: string | null = null;
    const startTimeRead =
      child.pid === undefined
        ? Promise.resolve(null)
        : this.lifecycle.startTimeOf(child.pid).then((value) => {
            startTime = value;
            return value;
          });

    // Pipes: the record exists since spawn with no start time; complete it as soon as it is read.
    if (pipes && child.pid !== undefined) {
      const hostPid = child.pid;
      void startTimeRead.then((value) => {
        if (value === null) return;
        try {
          this.options.hosts.backfillStartTime(sessionId, hostPid, value);
        } catch {
          // the record may have ended
        }
      });
    }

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
      // Another host answered on this socket (it held the lock first; ours exits 75): never
      // take it for ours. `cleanup` leaves that host, its socket and its session alone.
      if (link.hostPid !== child.pid) throw new LaunchFailure("init", SOCKET_HELD);
      // HL1 was applied; without a roster session (the cwd left every registered root, e.g.
      // the project was removed meanwhile) nothing could show or steer it: give up now.
      if (!this.options.roster.entry(sessionId))
        throw new LaunchFailure("init", "no_roster_session");
      const readyAt = Date.now();
      try {
        this.options.hosts.put(sessionId, {
          hostPid: child.pid,
          claudePid: link.claudePid,
          socketPath,
          origin: plan.mode,
          startedAt: readyAt,
          startTime,
        });
        if (startTime === null) {
          const hostPid = child.pid;
          void startTimeRead.then((value) => {
            if (value === null) return;
            try {
              this.options.hosts.backfillStartTime(sessionId, hostPid, value);
            } catch {
              // the record may have ended
            }
          });
        }
      } catch (error) {
        log.error("host_record_failed", {
          sessionId,
          code: String((error as { code?: unknown }).code ?? "unknown"),
        });
      }

      // FB-72: a launch's own effort is kept for the session's later continues.
      if (plan.mode === "launch") this.options.settings?.launched(sessionId, plan.effort);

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
      // Registered before the send: the hook can beat the ack (AD-46).
      if (this.options.answers) {
        plan.pending = this.options.answers.begin(
          sessionId,
          createHash("sha256").update(plan.firstMessage, "utf8").digest("hex"),
        );
      }
      // The first message's ack is bounded by the launch deadline too.
      plan.messageId = `msg_${ulid()}`;
      const images = plan.prepared?.images ?? [];
      const result = await link.command(
        {
          t: "message",
          text: plan.firstMessage,
          msgId: plan.messageId,
          ...(images.length > 0 && hostTakesUploads(link.hostVersion) ? { images } : {}),
        },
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
      const ackedUuid = result.ack.detail?.uuid;
      plan.firstUuid = typeof ackedUuid === "string" ? ackedUuid : null;
      // Delivered: whatever happens next (no turn in time), the uploads must not be released.
      if (plan.prepared) {
        this.delivery?.markSent(plan.prepared, plan.messageId ?? "");
        plan.delivered = true;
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

  /**
   * Kills the host's process group (SIGTERM, SIGKILL after 2 s) and removes its socket, but
   * never another host's: the socket goes only when the linked host was our child or, with no
   * link, when nothing accepts connections on it any more. A link to another host (it held the
   * socket first) is closed without a signal: that host still holds its session.
   */
  private async cleanup(
    sessionId: string,
    socketPath: string,
    child: ChildProcess,
    exit: Promise<void>,
    link: HostLink | null,
  ): Promise<void> {
    const ours = link !== null && link.hostPid === child.pid;
    const foreign = link !== null && !ours;
    // A hidden console process ignores the polite `taskkill`: on win32 the host is asked to stop
    // on our own link before it closes (POSIX has SIGTERM).
    if ((this.platform === "win32" || this.ipc.pipes) && ours) {
      // The ack is awaited: closing the link at once could drop the frame.
      await link?.command({ t: "stop", interrupt: true }, KILL_GRACE_MS).catch(() => {});
    }
    // A link to another host stays open: HL1 made that host the session's holder, and the
    // roster and `links` must agree on it.
    if (!foreign) link?.close();
    const pid = child.pid;
    if (pid !== undefined) {
      const hasExited = () => child.exitCode !== null || child.signalCode !== null;
      const kill = (signal: NodeJS.Signals) =>
        this.lifecycle.killTree(pid, signal, { exited: hasExited });
      if (!hasExited()) {
        await kill("SIGTERM");
        const done = await Promise.race([
          exit.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), KILL_GRACE_MS)),
        ]);
        if (!done) await kill("SIGKILL");
      }
      // The CLI shares the group; make sure nothing of it outlives the host.
      await kill("SIGKILL");
    }
    // A pipe has no file to remove (it went with its host).
    if (!this.ipc.pipes) {
      const removable =
        ours || (!foreign && (await probeHostSocket(socketPath, undefined, this.ipc)) !== "live");
      // Only a socket file, never throws (never created, or already removed).
      if (removable) this.ipc.cleanup(socketPath);
    }
    if (ours) {
      const at = stampOf(systemClock);
      this.options.onSignal({
        kind: "host",
        sessionId,
        frame: { t: "link_lost", hostAlive: false },
        at,
      });
    }
    // Pipes: the record was put at spawn, so it goes with a failed launch whenever it names our
    // child, linked or not. A host that survived the kill keeps it: the record is the only way to
    // find it and what stops a second host for the session (the watcher ends it once it is gone).
    let recordOurs = ours;
    if (this.ipc.pipes) {
      const gone =
        child.exitCode !== null ||
        child.signalCode !== null ||
        pid === undefined ||
        !this.lifecycle.isAlive(pid);
      try {
        recordOurs = gone && (ours || this.options.hosts.get(sessionId)?.hostPid === pid);
      } catch {
        recordOurs = false;
      }
    }
    if (recordOurs) {
      try {
        if (this.options.hosts.end(sessionId)) {
          this.options.log.info("host_record_ended", { sessionId, reason: "launch_failed" });
        }
      } catch {
        // the record may not exist
      }
    }
  }
}
