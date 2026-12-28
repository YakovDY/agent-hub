/**
 * One streaming Agent SDK `query()` and its state machine (AD-39, AD-44):
 * starting → idle (`initializationResult`) → working (`turn started`: while idle, an SDK
 * `system/init`, `assistant`, `user` or `stream_event` message) → waiting (a `canUseTool`
 * request is pending) → idle on `result`
 * (`turn ended` with its subtype). Permission requests stay pending without a timeout of their
 * own until `permission.answer`, an interrupt or a stop closes them.
 *
 * The host never depends on the core (AD-2): with no core connected it keeps the agent
 * running and its requests pending; `readyFrame()` replays them on the next connection.
 *
 * Idle stop (AD-39, E02 story 3): while idle with no pending request, a timer of
 * `idleStopMin` minutes (0 = never) runs; it restarts on every message and is cleared while a
 * turn runs or a request is pending. When it fires the host ends its input and exits
 * `idle_stop` (code 0). `terminate("signal")` (SIGTERM/SIGINT) takes the same stop path.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { SessionSuggestion } from "@agent-hub/contract";
import { createProcessLifecycle, type ProcessLifecycle } from "@agent-hub/platform/lifecycle";
import {
  type CanUseTool,
  type Options,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  query,
  type SDKMessage,
  type SDKUserMessage,
  type SpawnedProcess,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import { BackgroundTasks } from "./background.ts";
import { type ImageBlock, readImageBlock } from "./images.ts";
import type { HostLog } from "./log.ts";
import type {
  AckFrame,
  BackgroundTasksFrame,
  CommandsFrame,
  ContextFrame,
  EffortLevel,
  ExitReason,
  HostCommandFrame,
  HostSlashCommand,
  HostSpec,
  HostState,
  HostToCoreFrame,
  LastTurn,
  PermissionAnswerFrame,
  PermissionRequestFrame,
  PromptSuggestionFrame,
  ReadyFrame,
} from "./protocol/v1.ts";
import {
  HOST_PROTOCOL_VERSION,
  HOST_STOP_GRACE_MS,
  parseContextUsage,
  parseRateLimitInfo,
  parseSlashCommands,
  parseTerminalCommands,
  previewJson,
} from "./protocol/v1.ts";
import { sdkEnv } from "./spec.ts";

/**
 * 0.2.0: FB-62 uploads (`images`, `additionalDirectories`, `set_additional_directories`).
 * 0.3.0: FB-72 `set_model`, `set_effort` and `settings` frames.
 * 0.4.0: FB-49 P8 rate_limit frame (shipped without the context frame).
 * 0.5.0: FB-49 P11 `context` frame (window fill from `getContextUsage({detail: "summary"})`).
 * 0.7.0: FB-80 `background_tasks` frame.
 * 0.8.0: FB-115 `prompt_suggestion` frame (spec `promptSuggestions`).
 * 0.9.0: FB-119 spec `peerMessages`.
 */
export const HOST_VERSION = "0.9.0";
/** Closed request ids remembered for `already_closed` acks. */
const CLOSED_IDS_MAX = 256;
/** After SIGTERM, the CLI gets this long before the host gives up waiting. */
const KILL_GRACE_MS = 2_000;
/** `stop`: the CLI gets SIGTERM this long before the 10 s deadline … */
const STOP_TERM_RESERVE_MS = 2_500;
/** … and SIGKILL this long before it, leaving time to send `exiting` and close. */
const STOP_KILL_RESERVE_MS = 500;
/** P11: a `getContextUsage` call that takes longer is given up. */
const CONTEXT_CALL_TIMEOUT_MS = 5_000;
/** P11: during a turn the fill is read at most this often. */
const CONTEXT_MIN_INTERVAL_MS = 10_000;
/** The longest `setTimeout` delay Node honours. */
const MAX_TIMER_MS = 2_147_483_647;

const systemLifecycle = createProcessLifecycle();

/** The SDK input: user messages pushed by the core, closed by `stop`. */
export class InputQueue implements AsyncIterable<SDKUserMessage> {
  private readonly queue: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;

  push(message: SDKUserMessage): void {
    this.queue.push(message);
    this.wake?.();
  }

  close(): void {
    this.closed = true;
    this.wake?.();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    for (;;) {
      const next = this.queue.shift();
      if (next !== undefined) {
        yield next;
      } else if (this.closed) {
        return;
      } else {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
        this.wake = null;
      }
    }
  }
}

interface Pending {
  frame: PermissionRequestFrame;
  resolve: (result: PermissionResult) => void;
}

export interface SessionHostOptions {
  spec: HostSpec;
  log: HostLog;
  /** Sends a frame to the connected core (dropped when none is connected). */
  send: (frame: HostToCoreFrame) => void;
  /** Called once when the host must exit: after `exiting` was sent. */
  onFinish: (reason: ExitReason, code: number) => void;
  now?: () => number;
  /** The SDK's `query` (tests may wrap it). */
  queryFn?: typeof query;
  env?: Record<string, string | undefined>;
  /** Idle stop after this many ms (0 = never); overrides `spec.idleStopMin` (tests). */
  idleStopMs?: number;
  /** Called once when the SDK is initialized and the CLI's pid is known (FB-7 holder). */
  onReady?: (claudePid: number) => void;
  /** The OS the host runs on, and its process lifecycle (tests); default: this one's. */
  platform?: string;
  lifecycle?: ProcessLifecycle;
}

/** Why the host stops through `runStop`. */
type StopReason = Extract<ExitReason, "stop_command" | "idle_stop" | "signal" | "released">;

/** What Swttch's `activity` reports (FB-7). */
export interface HolderActivity {
  activity: "idle" | "running" | "awaiting";
  turnStartedAt: number | null;
  inputMode: string;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

const EFFORT_LEVELS: ReadonlySet<string> = new Set(["low", "medium", "high", "xhigh", "max"]);

/** FB-72: `value` as an effort level, else null. */
function effortOf(value: string | null): EffortLevel | null {
  return value !== null && EFFORT_LEVELS.has(value) ? (value as EffortLevel) : null;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

export class SessionHost {
  state: HostState = "starting";
  waitingFor: string | null = null;
  claudePid: number | null = null;
  lastTurn: LastTurn | null = null;
  readonly startedAt: number;

  private readonly options: SessionHostOptions;
  private readonly spec: HostSpec;
  private readonly log: HostLog;
  private readonly now: () => number;
  private readonly input = new InputQueue();
  private readonly pending = new Map<string, Pending>();
  private readonly closedIds = new Set<string>();
  private q: Query | null = null;
  private child: ChildProcess | null = null;
  private childExited = false;
  private stderrBytes = 0;
  private stopping = false;
  private finished = false;
  private consumer: Promise<void> | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private readonly idleStopMs: number;
  /** Turns ended since start (Swttch's `await_turn_end`). */
  private turnEndCount = 0;
  private turnEndWaiters = new Set<() => void>();
  private idleWaiters = new Set<() => void>();
  /** A message was pushed while idle and its turn has not shown yet (until the next result). */
  private pushedAt: number | null = null;
  private mode: string;
  /** FB-110: the permission mode in effect (spec, `init`/`status` messages, switches); null: not told yet. */
  private knownMode: string | null;
  /** FB-110: the mode the stream named since the last switch was asked. */
  private streamMode: string | null = null;
  /** FB-72: the model and effort the host last knew the SDK applies (spec, `settings`, switches). */
  private appliedModel: string | null;
  private appliedEffort: string | null;
  /** FB-62: folders the agent may read (spec at start, widened by `set_additional_directories`). */
  private readableDirs: string[];
  /** FB-62: the tail of the message delivery chain. */
  private sending: Promise<void> = Promise.resolve();
  /** FB-24: the session's command list (memory only; replaced on `commands_changed`). */
  private commandList: HostSlashCommand[] | null = null;
  private terminalOnly: string[] | null = null;
  /** FB-80: the background tasks the SDK stream names (memory only). */
  private readonly background = new BackgroundTasks();
  /** P11: the last context frame (replayed to a new connection). */
  private lastContext: ContextFrame | null = null;
  /** FB-115: the proposed next message (memory only; dropped by a message or a turn). */
  private lastSuggestion: PromptSuggestionFrame | null = null;
  /** P11: a turn started or ended in this process (the window settles with it). */
  private turnSeen = false;
  /** FB-95: the SDK's `error` code of the running turn's main-agent assistant messages. */
  private turnErrorKind: string | null = null;
  private contextBusy = false;
  private contextAgain = false;
  private contextCalledAt = Number.NEGATIVE_INFINITY;
  private readyCalled = false;
  private resolveDone: () => void = () => {};
  /** Settles when the host finished (after `exiting` was sent). */
  private readonly done = new Promise<void>((resolve) => {
    this.resolveDone = resolve;
  });

  constructor(options: SessionHostOptions) {
    this.options = options;
    this.spec = options.spec;
    this.log = options.log;
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
    this.idleStopMs = options.idleStopMs ?? options.spec.idleStopMin * 60_000;
    this.mode = options.spec.permissionMode ?? "default";
    this.knownMode = options.spec.permissionMode ?? null;
    this.appliedModel = options.spec.model ?? null;
    this.appliedEffort = options.spec.effort ?? null;
    this.readableDirs = [...(options.spec.additionalDirectories ?? [])];
  }

  /** Starts the query; the CLI is spawned at once. */
  start(): void {
    const { spec } = this;
    const sdkOptions: Options = {
      cwd: spec.cwd,
      sessionId: spec.mode === "launch" ? spec.sessionId : undefined,
      settingSources: ["user", "project", "local"],
      systemPrompt: { type: "preset", preset: "claude_code" },
      pathToClaudeCodeExecutable: spec.claudeBin,
      canUseTool: this.canUseTool,
      env: sdkEnv(this.options.env ?? process.env),
      spawnClaudeCodeProcess: (spawnOptions) => this.spawnCli(spawnOptions),
      stderr: (data) => {
        this.stderrBytes += data.length;
      },
    };
    if (spec.mode === "continue") sdkOptions.resume = spec.sessionId;
    if (spec.permissionMode !== undefined) sdkOptions.permissionMode = spec.permissionMode;
    // The SDK passes bypass to the CLI only with this explicit opt-in (the core allowed it:
    // config `allowBypassLaunch`).
    if (spec.permissionMode === "bypassPermissions")
      sdkOptions.allowDangerouslySkipPermissions = true;
    if (spec.model !== undefined) sdkOptions.model = spec.model;
    // FB-68: the SDK turns it into the CLI `--effort <level>` flag.
    if (spec.effort !== undefined) sdkOptions.effort = spec.effort;
    if (spec.title !== undefined && spec.mode === "launch") sdkOptions.title = spec.title;
    // FB-62: the session's own uploads folder, readable without a prompt (CLI `--add-dir`).
    if (this.readableDirs.length > 0) sdkOptions.additionalDirectories = [...this.readableDirs];
    if (spec.coreDev && spec.devMcpServers !== undefined) {
      sdkOptions.mcpServers = spec.devMcpServers as Options["mcpServers"];
    }
    if (spec.promptSuggestions === true) sdkOptions.promptSuggestions = true;
    // FB-119: the flag settings layer (CLI `--settings`) wins over the user's settings. Without
    // an explicit `settingsDelivery` the SDK warns that inline settings lack one.
    if (spec.peerMessages === true) {
      sdkOptions.settings = { crossSessionInbound: "accept" };
      sdkOptions.settingsDelivery = "argv";
    }
    const run = this.options.queryFn ?? query;
    const q = run({ prompt: this.input, options: sdkOptions });
    this.q = q;
    q.initializationResult().then(
      (init) => {
        this.setCommands((init as { commands?: unknown }).commands);
        void this.reportSettings();
        if (this.state === "starting" && !this.finished) {
          this.log.info("sdk_initialized", { claudePid: this.claudePid });
          this.setState("idle", null);
        }
        if (!this.readyCalled && !this.finished && this.claudePid !== null) {
          this.readyCalled = true;
          try {
            this.options.onReady?.(this.claudePid);
          } catch (error) {
            this.log.warn("on_ready_failed", { name: errorName(error) });
          }
        }
      },
      (error: unknown) => {
        this.log.warn("sdk_init_failed", { name: errorName(error) });
      },
    );
    this.consumer = this.consume(q);
  }

  /** The `ready` frame for a new core connection. */
  readyFrame(): ReadyFrame {
    const { spec } = this;
    return {
      t: "ready",
      v: HOST_PROTOCOL_VERSION,
      hostVersion: HOST_VERSION,
      sessionId: spec.sessionId,
      pid: process.pid,
      claudePid: this.claudePid,
      projectRoot: spec.projectRoot,
      cwd: spec.cwd,
      origin: spec.mode,
      startedAt: iso(this.startedAt),
      state: this.state,
      waitingFor: this.waitingFor,
      permissionMode: this.knownMode,
      bypassAllowed: spec.permissionMode === "bypassPermissions",
      model: this.appliedModel,
      effort: effortOf(this.appliedEffort),
      pending: [...this.pending.values()].map((entry) => entry.frame),
      lastTurn: this.lastTurn,
    };
  }

  /** FB-24: the current command list as a frame (replayed to a new connection), or null. */
  commandsFrame(): CommandsFrame | null {
    if (this.commandList === null) return null;
    return {
      t: "commands",
      commands: this.commandList,
      terminalOnly: this.terminalOnly,
      at: iso(this.now()),
    };
  }

  /** FB-80: the background tasks as a frame (replayed to a new connection), or null. */
  backgroundFrame(): BackgroundTasksFrame | null {
    return this.background.frame(iso(this.now()));
  }

  /** P11: the last context frame (replayed to a new connection), or null. */
  contextFrame(): ContextFrame | null {
    return this.lastContext;
  }

  /** FB-115: the proposed next message (replayed to a new connection), or null. */
  suggestionFrame(): PromptSuggestionFrame | null {
    return this.lastSuggestion;
  }

  /**
   * FB-115: keeps and sends the SDK's proposal while nothing has overtaken it (it arrives about a
   * second after the result). A too long one is dropped, not cut; only its length is logged.
   */
  private takeSuggestion(raw: unknown): void {
    if (this.state !== "idle" || this.pushedAt !== null || this.stopping || this.finished) return;
    const parsed = SessionSuggestion.shape.text.safeParse(raw);
    if (!parsed.success) return;
    const text = parsed.data;
    this.lastSuggestion = { t: "prompt_suggestion", text, at: iso(this.now()) };
    this.options.send(this.lastSuggestion);
    this.log.info("prompt_suggestion", { length: text.length });
  }

  /**
   * P11: asks the SDK for the context fill (summary detail, no model turn) and sends the numbers.
   * Never before the first turn (the window settles with it); one call in flight with one
   * trailing repeat; a call that fails, hangs (5 s) or is absent is only logged by error name.
   * `interval`: a mid-turn trigger, skipped inside the 10 s window and while a call runs.
   */
  private async reportContext(interval = false): Promise<void> {
    const q = this.q;
    if (q === null || !this.turnSeen || this.stopping || this.finished) return;
    if (typeof (q as { getContextUsage?: unknown }).getContextUsage !== "function") return;
    if (interval) {
      if (this.contextBusy || this.now() - this.contextCalledAt < CONTEXT_MIN_INTERVAL_MS) return;
    } else if (this.contextBusy) {
      this.contextAgain = true;
      return;
    }
    this.contextBusy = true;
    this.contextCalledAt = this.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      const raw = await Promise.race([
        q.getContextUsage({ detail: "summary" }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(Object.assign(new Error("timeout"), { name: "Timeout" })),
            CONTEXT_CALL_TIMEOUT_MS,
          );
        }),
      ]);
      const parsed = parseContextUsage(raw);
      if (parsed === null) {
        this.log.warn("context_malformed", {});
      } else if (!this.stopping && !this.finished) {
        const frame: ContextFrame = { t: "context", ...parsed, at: iso(this.now()) };
        this.lastContext = frame;
        this.options.send(frame);
      }
    } catch (error) {
      this.log.warn("context_failed", { name: errorName(error) });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      this.contextBusy = false;
    }
    if (this.contextAgain) {
      this.contextAgain = false;
      void this.reportContext();
    }
  }

  /** Takes a new full list (replaces the old one) and sends it; logs the count only. */
  private setCommands(raw: unknown): void {
    if (this.finished || !Array.isArray(raw)) return;
    this.commandList = parseSlashCommands(raw);
    this.log.info("commands_reported", { count: this.commandList.length });
    const frame = this.commandsFrame();
    if (frame !== null) this.options.send(frame);
  }

  /** Runs one core command; resolves with its ack. */
  async handle(frame: HostCommandFrame): Promise<AckFrame> {
    switch (frame.t) {
      case "message":
        return this.queueMessage(frame.id, frame.text, frame.images);
      case "interrupt":
        return this.interrupt(frame.id);
      case "permission.answer":
        return this.answer(frame);
      case "set_permission_mode":
        return this.setPermissionMode(frame.id, frame.mode);
      case "set_additional_directories":
        return this.setAdditionalDirectories(frame.id, frame.directories);
      case "set_model":
        return this.setModel(frame.id, frame.model);
      case "set_effort":
        return this.setEffort(frame.id, frame.level);
      case "stop":
        return this.stop(frame.id, frame.interrupt);
    }
  }

  // --- Swttch holder surface (FB-7) -------------------------------------------------------

  get turnEnds(): number {
    return this.turnEndCount;
  }

  /** Swttch's `activity`: starting counts as idle, a pushed message already as running. */
  holderActivity(): HolderActivity {
    const inputMode = this.mode;
    if (this.state === "waiting") {
      return { activity: "awaiting", turnStartedAt: this.turnStartMs(), inputMode };
    }
    if (this.state === "working") {
      return { activity: "running", turnStartedAt: this.turnStartMs(), inputMode };
    }
    if (this.pushedAt !== null) {
      return { activity: "running", turnStartedAt: this.pushedAt, inputMode };
    }
    return { activity: "idle", turnStartedAt: null, inputMode };
  }

  private turnStartMs(): number | null {
    const at = this.lastTurn?.startedAt;
    return at === undefined ? null : Date.parse(at);
  }

  /** Swttch's `send_message`: accepted only while idle with no turn about to start. */
  holderSend(text: string): "ok" | "busy" | "stopping" {
    if (this.stopping || this.finished || this.input.isClosed) return "stopping";
    if (this.state === "working" || this.state === "waiting" || this.pushedAt !== null) {
      return "busy";
    }
    const result = this.message(randomUUID(), text);
    return result.ok ? "ok" : "stopping";
  }

  /** Swttch's `interrupt`: the host's interrupt path; a no-op while idle. */
  async holderInterrupt(): Promise<void> {
    if (this.state !== "working" && this.state !== "waiting") return;
    await this.interrupt(randomUUID());
  }

  /** Waits at most `ms` for the turn-end count to exceed `after`. */
  awaitTurnEnd(after: number, ms: number): Promise<{ ended: boolean; turnEnds: number }> {
    if (this.turnEndCount > after || this.finished) {
      return Promise.resolve({ ended: this.turnEndCount > after, turnEnds: this.turnEndCount });
    }
    return new Promise((resolve) => {
      const finishWait = () => {
        clearTimeout(timer);
        this.turnEndWaiters.delete(check);
        resolve({ ended: this.turnEndCount > after, turnEnds: this.turnEndCount });
      };
      const check = () => {
        if (this.turnEndCount > after || this.finished) finishWait();
      };
      const timer = setTimeout(finishWait, ms);
      this.turnEndWaiters.add(check);
    });
  }

  /**
   * Swttch's `release` (a take-over): without `interrupt` waits for the turn to end, then
   * stops (`exiting` reason `released`); with it interrupts a running turn first. Resolves when
   * the host finished (CLI stopped, `exiting` sent), also when it was already stopping.
   */
  async release(interrupt: boolean): Promise<void> {
    if (!this.stopping && !this.finished) {
      if (!interrupt) await this.untilIdleOrDone();
      if (!this.stopping && !this.finished) void this.runStop(interrupt, "released");
    }
    await this.done;
  }

  private untilIdleOrDone(): Promise<void> {
    // A message pushed while idle counts as a running turn until its result.
    const settled = () =>
      ((this.state === "idle" || this.state === "starting") && this.pushedAt === null) ||
      this.stopping ||
      this.finished;
    if (settled()) return Promise.resolve();
    return new Promise((resolve) => {
      const check = () => {
        if (settled()) {
          this.idleWaiters.delete(check);
          resolve();
        }
      };
      this.idleWaiters.add(check);
    });
  }

  // --- commands -------------------------------------------------------------------------

  private message(id: string, text: string, images: readonly ImageBlock[] = []): AckFrame {
    if (this.stopping || this.finished || this.input.isClosed)
      return ack(id, false, "not_accepting");
    const uuid = randomUUID();
    this.input.push({
      type: "user",
      // The text block stays first and whole: Claude Code's `UserPromptSubmit.prompt` equals it
      // (spike FB-62 S0), so the hub-origin hash matches.
      message: {
        role: "user",
        content: images.length === 0 ? text : [{ type: "text", text }, ...images],
      },
      parent_tool_use_id: null,
      uuid,
    } as SDKUserMessage);
    this.lastSuggestion = null;
    if (this.state === "idle") this.pushedAt = this.now();
    this.log.info("message_pushed", { id });
    // A message restarts the idle period (the turn it starts clears it).
    this.armIdle();
    return ack(id, true, null, { uuid });
  }

  /**
   * FB-62: messages reach the SDK input in the order they arrived, even when an earlier one
   * still reads its image files (a text-only message must not overtake it).
   */
  private queueMessage(
    id: string,
    text: string,
    images: ReadonlyArray<{ path: string }> | undefined,
  ): Promise<AckFrame> {
    const run = this.sending.then(() =>
      images && images.length > 0
        ? this.messageWithImages(id, text, images)
        : this.message(id, text),
    );
    this.sending = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** FB-62: reads each image itself (checked, sniffed), then pushes `[text, image...]`. */
  private async messageWithImages(
    id: string,
    text: string,
    images: ReadonlyArray<{ path: string }>,
  ): Promise<AckFrame> {
    const blocks: ImageBlock[] = [];
    for (const image of images) {
      const block = await readImageBlock(image.path, this.readableDirs);
      if (block !== null) blocks.push(block);
    }
    this.log.info("message_images", { id, asked: images.length, sent: blocks.length });
    return this.message(id, text, blocks);
  }

  /** FB-62: `applyFlagSettings` with the folders added; they stay until the process ends. */
  private async setAdditionalDirectories(
    id: string,
    directories: readonly string[],
  ): Promise<AckFrame> {
    const q = this.q;
    if (q === null || this.stopping || this.finished) return ack(id, false, "not_accepting");
    if (directories.some((dir) => !isAbsolute(dir))) return ack(id, false, "bad_frame");
    const merged = [...new Set([...this.readableDirs, ...directories])];
    try {
      await q.applyFlagSettings({ permissions: { additionalDirectories: merged } });
      this.readableDirs = merged;
      this.log.info("additional_directories_set", { count: merged.length });
      return ack(id, true, null);
    } catch (error) {
      this.log.warn("additional_directories_failed", { id, name: errorName(error) });
      return ack(id, false, "sdk_error");
    }
  }

  /**
   * FB-72: reads what the SDK applies now (`getSettings().applied`, an undocumented control the
   * SDK serves; optional so a fake or older SDK falls back to the remembered values) and keeps it.
   */
  private async readApplied(): Promise<{ model: string | null; effort: EffortLevel | null }> {
    const q = this.q as (Query & { getSettings?: () => Promise<{ applied?: unknown }> }) | null;
    try {
      const applied = (await q?.getSettings?.())?.applied as
        | { model?: unknown; effort?: unknown }
        | undefined;
      if (applied !== undefined && applied !== null && typeof applied === "object") {
        if (typeof applied.model === "string" && applied.model.length > 0) {
          this.appliedModel = applied.model;
        }
        if (applied.effort === null) this.appliedEffort = null;
        else if (typeof applied.effort === "string") this.appliedEffort = applied.effort;
      }
    } catch (error) {
      this.log.warn("get_settings_failed", { name: errorName(error) });
    }
    return { model: this.appliedModel, effort: effortOf(this.appliedEffort) };
  }

  /** FB-72: tells the core what the SDK applies (after init and after each switch). */
  private async reportSettings(): Promise<{ model: string | null; effort: EffortLevel | null }> {
    const applied = await this.readApplied();
    if (!this.finished) {
      this.options.send({ t: "settings", ...applied, at: iso(this.now()) });
    }
    return applied;
  }

  /**
   * FB-72: `Query.setModel`, valid idle and mid-turn (no turn, no interrupt). A model the CLI
   * rejects (`not found`) acks `bad_frame`; any other failure `sdk_error`.
   */
  private async setModel(id: string, model: string): Promise<AckFrame> {
    const q = this.q;
    if (q === null || this.stopping || this.finished) return ack(id, false, "not_accepting");
    try {
      await q.setModel(model);
    } catch (error) {
      this.log.warn("set_model_failed", { id, name: errorName(error) });
      const text = error instanceof Error ? error.message : "";
      return ack(
        id,
        false,
        /not found|invalid|unknown|unsupported/i.test(text) ? "bad_frame" : "sdk_error",
      );
    }
    this.appliedModel = model;
    const applied = await this.reportSettings();
    this.log.info("model_set", {});
    void this.reportContext();
    return ack(id, true, null, { ...applied });
  }

  /** FB-72: `applyFlagSettings({ effortLevel })`, valid idle and mid-turn. */
  private async setEffort(id: string, level: string): Promise<AckFrame> {
    const q = this.q;
    if (q === null || this.stopping || this.finished) return ack(id, false, "not_accepting");
    try {
      await q.applyFlagSettings({ effortLevel: level as EffortLevel });
    } catch (error) {
      this.log.warn("set_effort_failed", { id, name: errorName(error) });
      return ack(id, false, "sdk_error");
    }
    this.appliedEffort = level;
    const applied = await this.reportSettings();
    this.log.info("effort_set", {});
    return ack(id, true, null, { ...applied });
  }

  private async interrupt(id: string): Promise<AckFrame> {
    if (this.state !== "working" && this.state !== "waiting")
      return ack(id, false, "not_accepting");
    const q = this.q;
    if (q === null) return ack(id, false, "not_accepting");
    try {
      const pending = q.interrupt();
      this.closeAll("interrupted", "core");
      await pending;
      this.log.info("interrupted", { id });
      this.armIdle();
      return ack(id, true, null);
    } catch (error) {
      this.log.warn("interrupt_failed", { id, name: errorName(error) });
      return ack(id, false, "sdk_error");
    }
  }

  private answer(frame: PermissionAnswerFrame): AckFrame {
    const entry = this.pending.get(frame.requestId);
    if (!entry) {
      return ack(
        frame.id,
        false,
        this.closedIds.has(frame.requestId) ? "already_closed" : "no_such_request",
      );
    }
    let result: PermissionResult;
    if (frame.behavior === "allow") {
      result = {
        behavior: "allow",
        updatedInput: frame.updatedInput ?? entry.frame.input,
        ...(frame.updatedPermissions
          ? { updatedPermissions: frame.updatedPermissions as PermissionUpdate[] }
          : {}),
      };
    } else {
      result = {
        behavior: "deny",
        message: frame.message ?? "Denied in agent-hub.",
        ...(frame.interrupt ? { interrupt: true } : {}),
      };
    }
    this.close(frame.requestId, "answered", "core", result);
    return ack(frame.id, true, null);
  }

  /**
   * FB-110: `Query.setPermissionMode`, valid idle and mid-turn; a request already waiting stays
   * open. `bypassPermissions` only in a session launched with it, whatever the core asks.
   */
  private async setPermissionMode(id: string, mode: string): Promise<AckFrame> {
    const q = this.q;
    if (q === null || this.stopping || this.finished) return ack(id, false, "not_accepting");
    if (mode === "bypassPermissions" && this.spec.permissionMode !== "bypassPermissions") {
      this.log.warn("set_permission_mode_refused", { id, mode });
      return ack(id, false, "bad_frame");
    }
    try {
      this.streamMode = null;
      // The SDK answers with the mode in effect, when it is told it.
      const result = (await q.setPermissionMode(
        mode as Parameters<Query["setPermissionMode"]>[0],
      )) as unknown as { mode?: unknown } | undefined;
      // The stream may name the new mode before the answer does.
      if (typeof result?.mode !== "string" && this.streamMode !== mode) {
        // Not confirmed: the asked mode is not claimed, and whatever the stream names next is
        // reported, the old mode too.
        this.knownMode = null;
        return ack(id, true, null, { unconfirmed: true });
      }
      const applied = typeof result?.mode === "string" ? result.mode : mode;
      this.noteMode(applied);
      return ack(id, true, null, { permissionMode: applied });
    } catch (error) {
      this.log.warn("set_permission_mode_failed", { id, name: errorName(error) });
      const text = error instanceof Error ? error.message : "";
      return ack(
        id,
        false,
        /cannot|not (?:found|available|allowed|supported)|invalid|unknown|unsupported|disabled/i.test(
          text,
        )
          ? "bad_frame"
          : "sdk_error",
      );
    }
  }

  /** FB-110: the mode the agent says it runs in; a change goes to the core in a `settings` frame. */
  private noteMode(mode: unknown): void {
    if (typeof mode !== "string" || mode === "" || mode.length > 64) return;
    if (this.knownMode === mode || this.finished) return;
    this.knownMode = mode;
    this.mode = mode;
    this.log.info("permission_mode", { mode });
    this.options.send({
      t: "settings",
      model: this.appliedModel,
      effort: effortOf(this.appliedEffort),
      permissionMode: mode,
      at: iso(this.now()),
    });
  }

  private stop(id: string, interrupt: boolean): AckFrame {
    if (!this.stopping && !this.finished) void this.runStop(interrupt, "stop_command");
    return ack(id, true, null);
  }

  /**
   * SIGTERM/SIGINT (AD-39): the stop path without an interrupt, exit `signal` (code 0). Only
   * the first call starts it; false when the host was already stopping or finished.
   */
  terminate(reason: "signal"): boolean {
    if (this.stopping || this.finished) return false;
    void this.runStop(false, reason);
    return true;
  }

  /**
   * Ends the input stream (after an interrupt when asked and a turn runs) and exits with
   * `reason`, all within one 10 s deadline from the start (AD-39): the interrupt and the
   * SDK's close come out of it, the CLI gets SIGTERM 2.5 s before the deadline and SIGKILL
   * 0.5 s before it if still alive.
   */
  private async runStop(interrupt: boolean, reason: StopReason): Promise<void> {
    this.stopping = true;
    this.clearIdle();
    const deadline = this.now() + HOST_STOP_GRACE_MS;
    const left = (reserve: number) => Math.max(0, deadline - reserve - this.now());
    this.log.info("stopping", { interrupt, reason });
    const q = this.q;
    if (interrupt && q !== null && (this.state === "working" || this.state === "waiting")) {
      const pending = q.interrupt().catch(() => undefined);
      this.closeAll("interrupted", "core");
      await withTimeout(pending, Math.min(KILL_GRACE_MS, left(STOP_TERM_RESERVE_MS)));
    }
    this.closeAll("cancelled", "core");
    this.input.close();
    const closed = await withTimeout(
      this.consumer ?? Promise.resolve(),
      left(STOP_TERM_RESERVE_MS),
    );
    if (!closed) await this.killCli(left(STOP_KILL_RESERVE_MS));
    this.finish(reason, 0);
  }

  /** SIGTERM to the CLI, SIGKILL if it is still alive after `graceMs`. */
  async killCli(graceMs = KILL_GRACE_MS): Promise<void> {
    const child = this.child;
    if (child === null || this.childExited) return;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    if ((this.options.platform ?? process.platform) === "win32") {
      // `SIGTERM` is already a hard kill there that leaves the tools running: end the whole tree.
      await (this.options.lifecycle ?? systemLifecycle).killTree(child.pid ?? 0, "SIGKILL", {
        exited: () => this.childExited,
      });
      await withTimeout(exited, graceMs);
      return;
    }
    try {
      child.kill("SIGTERM");
    } catch {
      return;
    }
    if (await withTimeout(exited, graceMs)) return;
    this.log.warn("cli_killed", {});
    try {
      child.kill("SIGKILL");
    } catch {
      return;
    }
    await withTimeout(exited, 200);
  }

  // --- SDK side ---------------------------------------------------------------------------

  private spawnCli(options: SpawnOptions): SpawnedProcess {
    const child = spawn(options.command, options.args, {
      cwd: options.cwd ?? this.spec.cwd,
      // The SDK built this env from the already clean one plus what the CLI needs.
      env: options.env as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "pipe"],
      signal: options.signal,
      // The detached host has no console on win32: a console child would open a window.
      windowsHide: true,
    });
    this.child = child;
    this.claudePid = child.pid ?? null;
    child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrBytes += chunk.length;
    });
    child.on("error", (error) => {
      this.log.warn("cli_error", { name: errorName(error) });
    });
    child.once("exit", (code, signal) => {
      this.childExited = true;
      this.log.info("cli_exit", { code, signal, stderrBytes: this.stderrBytes });
    });
    this.log.info("cli_spawned", { claudePid: this.claudePid });
    return child as unknown as SpawnedProcess;
  }

  private readonly canUseTool: CanUseTool = (toolName, input, options) => {
    if (this.stopping || this.finished) {
      return Promise.resolve({ behavior: "deny", message: "The session host is stopping." });
    }
    const requestId = options.requestId ?? randomUUID();
    const frame: PermissionRequestFrame = {
      t: "permission.request",
      requestId,
      toolUseId: options.toolUseID,
      toolName,
      agentId: options.agentID ?? null,
      inputPreview: previewJson(input),
      input,
      suggestions: options.suggestions ?? null,
      decisionReason: options.decisionReason ?? null,
      at: iso(this.now()),
    };
    return new Promise<PermissionResult>((resolve) => {
      this.pending.set(requestId, { frame, resolve });
      options.signal.addEventListener(
        "abort",
        () =>
          this.close(requestId, "cancelled", "signal", {
            behavior: "deny",
            message: "Cancelled.",
          }),
        { once: true },
      );
      this.log.info("permission_request", {
        requestId,
        toolUseId: options.toolUseID,
        toolName,
        pending: this.pending.size,
      });
      this.options.send(frame);
      this.setState("waiting", toolName === "AskUserQuestion" ? "question" : "permission_prompt");
    });
  };

  private async consume(q: Query): Promise<void> {
    try {
      for await (const message of q) this.onMessage(message);
      this.log.info("sdk_stream_ended", { stopping: this.stopping });
      if (!this.stopping) this.finish("agent_ended", 0);
    } catch (error) {
      this.log.warn("sdk_stream_failed", {
        name: errorName(error),
        cliExited: this.childExited,
        stopping: this.stopping,
      });
      if (this.stopping) return;
      // Give the CLI's exit event a moment to land so the reason is right.
      await new Promise((resolve) => setTimeout(resolve, 50));
      await this.killCli();
      this.finish(this.childExited ? "claude_exit" : "sdk_error", 1);
    }
  }

  private onMessage(message: SDKMessage): void {
    if ((message as { type: string }).type === "prompt_suggestion") {
      this.takeSuggestion((message as { suggestion?: unknown }).suggestion);
      return;
    }
    if ((message as { type: string }).type === "rate_limit_event") {
      const windows = parseRateLimitInfo(
        (message as { rate_limit_info?: unknown }).rate_limit_info,
      );
      if (windows.length > 0) {
        this.options.send({ t: "rate_limit", windows, at: iso(this.now()) });
      }
      return;
    }
    if (message.type === "system") {
      const system = message as {
        subtype?: string;
        commands?: unknown;
        permissionMode?: unknown;
      };
      // FB-110: the agent changes the mode itself too (leaving plan mode).
      if (system.subtype === "init" || system.subtype === "status") {
        if (typeof system.permissionMode === "string") this.streamMode = system.permissionMode;
        this.noteMode(system.permissionMode);
      }
      // FB-80: a task that ends without a new turn is told by the stream only.
      if (this.background.take(message)) {
        const frame = this.backgroundFrame();
        if (frame !== null) this.options.send(frame);
      }
      if (system.subtype === "commands_changed") {
        this.setCommands(system.commands);
      } else if (system.subtype === "init") {
        // Absent on a CLI without the field or with no terminal-bound command: none.
        const terminal = parseTerminalCommands(
          (message as { terminal_slash_commands?: unknown }).terminal_slash_commands,
        );
        const next = terminal ?? [];
        if (JSON.stringify(next) !== JSON.stringify(this.terminalOnly)) {
          this.terminalOnly = next;
          const frame = this.commandsFrame();
          if (frame !== null) this.options.send(frame);
        }
      }
    }
    if (
      message.type === "assistant" &&
      (message as { parent_tool_use_id?: unknown }).parent_tool_use_id == null
    ) {
      void this.reportContext(true);
    }
    if (this.state === "idle" && startsTurn(message)) {
      this.turnSeen = true;
      this.lastSuggestion = null;
      // Mid-turn reads begin 10 s into the turn, so a short turn costs one read (its result).
      this.contextCalledAt = this.now();
      const at = this.now();
      this.lastTurn = { startedAt: iso(at), endedAt: null, resultSubtype: null };
      this.turnErrorKind = null;
      this.log.info("turn_started", {});
      this.options.send({
        t: "turn",
        phase: "started",
        at: iso(at),
        resultSubtype: null,
        isError: null,
        numTurns: null,
      });
      this.setState("working", null);
    }
    if (
      message.type === "assistant" &&
      (message as { parent_tool_use_id?: unknown }).parent_tool_use_id == null
    ) {
      // After the turn-start reset: the failing message itself starts the turn.
      // A later message without `error` means the turn went on: the code is the last one's.
      const error = (message as { error?: unknown }).error;
      this.turnErrorKind = typeof error === "string" && error !== "" ? error.slice(0, 64) : null;
    }
    if (message.type === "result") {
      const at = this.now();
      this.closeAll("cancelled", "signal");
      if (this.lastTurn !== null) {
        this.lastTurn = { ...this.lastTurn, endedAt: iso(at), resultSubtype: message.subtype };
      }
      this.pushedAt = null;
      this.turnEndCount += 1;
      this.log.info("turn_ended", { resultSubtype: message.subtype, isError: message.is_error });
      this.options.send({
        t: "turn",
        phase: "ended",
        at: iso(at),
        resultSubtype: message.subtype,
        isError: message.is_error,
        numTurns: message.num_turns,
        ...(message.is_error ? { errorKind: this.turnErrorKind } : {}),
      });
      this.turnErrorKind = null;
      this.setState("idle", null);
      for (const waiter of [...this.turnEndWaiters, ...this.idleWaiters]) waiter();
      this.turnSeen = true;
      void this.reportContext();
    }
  }

  // --- state ------------------------------------------------------------------------------

  private setState(state: HostState, waitingFor: string | null): void {
    if (this.state === state && this.waitingFor === waitingFor) return;
    this.state = state;
    this.waitingFor = state === "waiting" ? waitingFor : null;
    this.log.info("state", { state, waitingFor: this.waitingFor });
    this.options.send({ t: "state", state, waitingFor: this.waitingFor, at: iso(this.now()) });
    this.armIdle();
    for (const waiter of [...this.idleWaiters]) waiter();
  }

  /** Whether the idle timer may run now: idle, nothing pending, not stopping, enabled. */
  private idleEligible(): boolean {
    return (
      this.idleStopMs > 0 &&
      this.state === "idle" &&
      this.pending.size === 0 &&
      !this.stopping &&
      !this.finished
    );
  }

  /** (Re)starts the idle timer when eligible, else clears it. */
  private armIdle(): void {
    this.clearIdle();
    if (!this.idleEligible()) return;
    this.scheduleIdle(this.idleStopMs);
  }

  /** One timer of at most 2^31-1 ms (Node turns longer delays into 1 ms); re-armed for the rest. */
  private scheduleIdle(leftMs: number): void {
    this.idleTimer = setTimeout(
      () => {
        this.idleTimer = null;
        if (!this.idleEligible()) return;
        if (leftMs > MAX_TIMER_MS) {
          this.scheduleIdle(leftMs - MAX_TIMER_MS);
          return;
        }
        this.log.info("idle_stop", { idleMs: this.idleStopMs });
        void this.runStop(false, "idle_stop");
      },
      Math.min(leftMs, MAX_TIMER_MS),
    );
  }

  private clearIdle(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private close(
    requestId: string,
    reason: "answered" | "cancelled" | "interrupted",
    by: "core" | "signal",
    result: PermissionResult,
  ): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    this.pending.delete(requestId);
    this.closedIds.add(requestId);
    if (this.closedIds.size > CLOSED_IDS_MAX) {
      const oldest = this.closedIds.values().next();
      if (!oldest.done) this.closedIds.delete(oldest.value);
    }
    entry.resolve(result);
    this.log.info("permission_closed", { requestId, reason, by });
    this.options.send({ t: "permission.closed", requestId, reason, by });
    if (this.pending.size === 0 && this.state === "waiting") this.setState("working", null);
  }

  private closeAll(reason: "cancelled" | "interrupted", by: "core" | "signal"): void {
    for (const requestId of [...this.pending.keys()]) {
      this.close(requestId, reason, by, {
        behavior: "deny",
        message: reason === "interrupted" ? "Interrupted in agent-hub." : "Cancelled.",
      });
    }
  }

  private finish(reason: ExitReason, code: number): void {
    if (this.finished) return;
    this.finished = true;
    this.clearIdle();
    this.closeAll("cancelled", "signal");
    this.log.info("exiting", { reason, code });
    this.options.send({ t: "exiting", reason, code, at: iso(this.now()) });
    this.resolveDone();
    for (const waiter of [...this.turnEndWaiters, ...this.idleWaiters]) waiter();
    this.options.onFinish(reason, code);
  }
}

/**
 * Whether an SDK message, seen while idle, means a turn started: `system/init` (the CLI
 * re-emits it at the start of every turn, spike e02-probe) or any `assistant`, `user` or
 * `stream_event` message. Other system messages (state changes, hooks, titles) and
 * lifecycle notes never do, so turns the CLI starts on its own show too, and nothing counts
 * pushed messages.
 */
export function startsTurn(message: { type: string; subtype?: string }): boolean {
  if (message.type === "system") return message.subtype === "init";
  return message.type === "assistant" || message.type === "user" || message.type === "stream_event";
}

function ack(
  id: string,
  ok: boolean,
  code: AckFrame["code"],
  detail: Record<string, unknown> | null = null,
): AckFrame {
  return { t: "ack", id, ok, code: ok ? null : code, detail };
}

/** Resolves true when `promise` settles within `ms`, false otherwise. */
async function withTimeout(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([
      promise.then(
        () => true,
        () => true,
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
