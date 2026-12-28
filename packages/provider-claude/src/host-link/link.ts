/**
 * The core's side of the session-host socket protocol (AD-44): one connection per session,
 * `hello` → `ready`, frames parsed through the contract schemas (a bad frame is logged by code
 * and the connection kept), commands with ids answered by `ack` within `commandTimeoutMs`,
 * frames turned into `HostSignal`s, open `permission.request`s kept in memory and handed to
 * the attention domain with their `permission.closed` (E03), and
 * a closed connection reported as `link_lost {hostAlive}` by `kill(hostPid, 0)`.
 *
 * Nothing here logs frame content: ids, codes and states only (C9).
 */
import type { Socket } from "node:net";
import type { CommandResult, HostCommand } from "@agent-hub/core/internal/api/steer-ports";
import { type Clock, stampOf, systemClock } from "@agent-hub/platform/clock";
import { ipc as defaultIpc, type Ipc } from "@agent-hub/platform/ipc";
import type { Logger } from "@agent-hub/platform/log";
import {
  type CommandsFrame,
  type ContextFrame,
  type EffortLevel,
  encodeFrame,
  HOST_HELLO_TIMEOUT_MS,
  HOST_PEER_TIMEOUT_MS,
  HOST_PING_MS,
  HOST_PROTOCOL_VERSION,
  type HostCommandFrame,
  HostToCoreFrame,
  LineSplitter,
  type PermissionClosedFrame,
  type PermissionRequestFrame,
  type PromptSuggestionFrame,
  type RateLimitFrame,
  type ReadyFrame,
} from "@agent-hub/session-host/protocol";
import { isAlive as defaultIsAlive } from "../process-probe.ts";
import type { HostSignal } from "../signals.ts";

/** A host frame as the link received it (after `ready`). */
export type LinkFrame = HostToCoreFrame;

export type { CommandResult, HostCommand } from "@agent-hub/core/internal/api/steer-ports";

/** Why `connect` failed. `absent`/`refused` mean "not listening yet" to the launcher. */
export class LinkError extends Error {
  readonly code: "absent" | "refused" | "unauthenticated" | "closed" | "timeout" | "error";
  constructor(code: LinkError["code"], message: string = code) {
    super(message);
    this.name = "LinkError";
    this.code = code;
  }
}

export interface HostLinksOptions {
  token: string;
  /** FB-82 X8: the endpoints (default: the process's own); win32 proves the token on connect. */
  ipc?: Ipc;
  coreEpoch: string;
  commandTimeoutMs: number;
  log: Logger;
  /** Applies a host signal through the roster sink. */
  onSignal: (signal: HostSignal) => void;
  /** Any frame of a session arrived (the conversation hub reads it again). */
  onActivity?: (sessionId: string) => void;
  /**
   * A permission request opened or closed at the host (E03 attention domain). Called after the
   * link's own `pending` map changed; `ready.pending` and HL4 reach it through `onSignal`.
   */
  onPermission?: (sessionId: string, frame: PermissionRequestFrame | PermissionClosedFrame) => void;
  /** FB-24: the host reported its session's command list (memory only; never logged). */
  onCommands?: (sessionId: string, frame: CommandsFrame) => void;
  /** FB-49 P8: the host reported plan windows (percent and ISO times; no account data). */
  onRateLimit?: (sessionId: string, frame: RateLimitFrame) => void;
  /** FB-49 P11: the host reported the context fill (ids and numbers only; not an activity frame). */
  onContext?: (sessionId: string, frame: ContextFrame) => void;
  /**
   * FB-115: the host's proposed next message, or null when it no longer holds (a new `ready`, a
   * message was taken, a turn started, the host is exiting). Not an activity frame; the text is never logged.
   */
  onSuggestion?: (sessionId: string, frame: PromptSuggestionFrame | null) => void;
  /**
   * FB-72: what the host's SDK applies (`ready` and `settings` frames, ids and levels only).
   * `effort` is undefined from a host older than 0.3.0 (no report).
   */
  onSettings?: (
    sessionId: string,
    applied: { model: string | null; effort: EffortLevel | null | undefined },
  ) => void;
  /**
   * FB-110: the host told the permission mode in effect (`settings` frames; `ready` is a signal),
   * or a switch was acknowledged (`switched`; null: the host does not say which mode).
   */
  onPermissionMode?: (sessionId: string, mode: string | null, switched: boolean) => void;
  /** The host ended: `exiting` arrived, or the link closed with the host process gone. */
  onEnded?: (sessionId: string, reason: string, at: number) => void;
  isAlive?: (pid: number) => boolean;
  clock?: Clock;
  timings?: Partial<{
    helloMs: number;
    pingMs: number;
    peerTimeoutMs: number;
    aliveRecheckMs: number;
  }>;
}

type Listener = (frame: LinkFrame) => void;

/** A link closed on its own (not by `close`): `hostAlive` by `kill(hostPid, 0)`. */
export type LinkLostListener = (
  sessionId: string,
  hostPid: number | null,
  hostAlive: boolean,
) => void;

export class HostLink {
  readonly sessionId: string;
  readonly socketPath: string;
  hostPid: number | null;
  claudePid: number | null = null;
  /** `ready.hostVersion` (FB-62: images and the uploads folder need 0.2.0); null before `ready`. */
  hostVersion: string | null = null;
  /** FB-110: `ready.bypassAllowed`: the session was launched in `bypassPermissions`. */
  bypassAllowed = false;
  /** Open permission requests by `requestId` (memory only; E03 answers them). */
  readonly pending = new Map<string, PermissionRequestFrame>();
  closed = false;

  private readonly socket: Socket;
  private readonly owner: HostLinks;
  private readonly listeners = new Set<Listener>();
  private readonly waiters = new Map<
    string,
    { done: (result: CommandResult) => void; timer: NodeJS.Timeout }
  >();
  private seq = 0;
  private lastSeen = Date.now();
  private lastTick = Date.now();
  private pingTimer: NodeJS.Timeout | null = null;
  private intentional = false;
  private exitingSeen = false;

  constructor(
    owner: HostLinks,
    sessionId: string,
    socketPath: string,
    socket: Socket,
    hostPid: number | null,
  ) {
    this.owner = owner;
    this.sessionId = sessionId;
    this.socketPath = socketPath;
    this.socket = socket;
    this.hostPid = hostPid;
  }

  /** A command sent on this link still waits for its ack. */
  get hasPendingCommands(): boolean {
    return this.waiters.size > 0;
  }

  /** Every frame after `ready`; returns the unsubscribe function. */
  onFrame(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Sends a command and resolves with its ack, or `failed` after the timeout or a close. */
  command(frame: HostCommand, timeoutMs?: number): Promise<CommandResult> {
    if (this.closed) return Promise.resolve({ kind: "failed", why: "closed" });
    this.seq += 1;
    const id = `hc_${this.seq}`;
    const started = Date.now();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        this.owner.log.warn("host_command_timeout", { sessionId: this.sessionId, t: frame.t, id });
        resolve({ kind: "failed", why: "timeout" });
      }, timeoutMs ?? this.owner.options.commandTimeoutMs);
      this.waiters.set(id, {
        timer,
        done: (result) => {
          clearTimeout(timer);
          this.waiters.delete(id);
          // FB-110: applied here, in the order of the frames, so that a `settings` frame read
          // with or after this ack has the last word.
          if (frame.t === "set_permission_mode" && result.kind === "ack" && result.ack.ok) {
            const mode = result.ack.detail?.permissionMode;
            this.owner.permissionMode(this.sessionId, typeof mode === "string" ? mode : null, true);
          }
          // FB-115: a message overtakes the proposal; here, so that one read before this ack
          // does not stay.
          if (frame.t === "message" && result.kind === "ack" && result.ack.ok) {
            this.owner.suggestion(this.sessionId, null);
          }
          if (result.kind === "ack") {
            this.owner.log.info("host_command", {
              sessionId: this.sessionId,
              t: frame.t,
              id,
              ok: result.ack.ok,
              code: result.ack.code,
              ms: Date.now() - started,
            });
          }
          resolve(result);
        },
      });
      this.socket.write(encodeFrame({ ...frame, id } as HostCommandFrame));
    });
  }

  /** Closes the link without a signal (core shutdown, a failed launch's cleanup). */
  close(): void {
    this.intentional = true;
    // Leave the map now: the socket's close event comes a tick later.
    this.owner.forget(this);
    this.socket.destroy();
  }

  /** @internal After `ready`: start the heartbeat. */
  startHeartbeat(): void {
    const pingMs = this.owner.options.timings?.pingMs ?? HOST_PING_MS;
    this.lastTick = Date.now();
    this.pingTimer = setInterval(() => this.heartbeat(), pingMs);
    this.pingTimer.unref();
  }

  /**
   * One heartbeat tick (`now` injectable for tests). A tick far later than its interval
   * (more than 2× `pingMs`: timers were suspended, e.g. the Mac slept) only resets the
   * silence baseline and pings; the host is dropped only after a full peer timeout of silence
   * measured while timers ran.
   */
  heartbeat(now = Date.now()): void {
    const timings = this.owner.options.timings;
    const pingMs = timings?.pingMs ?? HOST_PING_MS;
    const peerTimeoutMs = timings?.peerTimeoutMs ?? HOST_PEER_TIMEOUT_MS;
    const late = now - this.lastTick > 2 * pingMs;
    this.lastTick = now;
    if (late) {
      this.lastSeen = now;
    } else if (now - this.lastSeen > peerTimeoutMs) {
      this.owner.log.warn("host_silent_dropped", { sessionId: this.sessionId });
      this.socket.destroy();
      return;
    }
    if (!this.socket.destroyed) this.socket.write(encodeFrame({ t: "ping" }));
  }

  /** @internal One parsed frame after `ready`. */
  receive(frame: LinkFrame): void {
    this.lastSeen = Date.now();
    const { owner } = this;
    const at = stampOf(owner.clock);
    switch (frame.t) {
      case "ack":
        this.waiters.get(frame.id)?.done({ kind: "ack", ack: frame });
        break;
      case "ping":
        this.socket.write(encodeFrame({ t: "pong" }));
        break;
      case "pong":
        break;
      case "permission.request":
        this.pending.set(frame.requestId, frame);
        owner.permission(this.sessionId, frame);
        break;
      case "permission.closed":
        this.pending.delete(frame.requestId);
        owner.permission(this.sessionId, frame);
        break;
      case "commands":
        owner.commands(this.sessionId, frame);
        break;
      case "settings":
        owner.settings(this.sessionId, { model: frame.model, effort: frame.effort });
        if (frame.permissionMode !== undefined) {
          owner.permissionMode(this.sessionId, frame.permissionMode);
        }
        break;
      case "rate_limit":
        owner.rateLimit(this.sessionId, frame);
        break;
      case "context":
        owner.context(this.sessionId, frame);
        break;
      case "prompt_suggestion":
        owner.suggestion(this.sessionId, frame);
        break;
      case "error":
        owner.log.warn("host_error_frame", { sessionId: this.sessionId, code: frame.code });
        break;
      case "ready":
        this.adoptReady(frame);
        owner.suggestion(this.sessionId, null);
        owner.settings(this.sessionId, { model: frame.model, effort: frame.effort });
        owner.signal({ kind: "host", sessionId: this.sessionId, frame, at });
        break;
      case "turn":
        if (frame.phase === "started") owner.suggestion(this.sessionId, null);
        owner.signal({ kind: "host", sessionId: this.sessionId, frame, at });
        break;
      case "state":
      case "background_tasks":
        owner.signal({ kind: "host", sessionId: this.sessionId, frame, at });
        break;
      case "exiting":
        this.exitingSeen = true;
        owner.suggestion(this.sessionId, null);
        owner.log.info("host_exiting", {
          sessionId: this.sessionId,
          reason: frame.reason,
          code: frame.code,
        });
        owner.signal({ kind: "host", sessionId: this.sessionId, frame, at });
        owner.ended(this.sessionId, frame.reason, at.wall);
        break;
    }
    if (
      frame.t !== "ping" &&
      frame.t !== "pong" &&
      frame.t !== "ack" &&
      frame.t !== "commands" &&
      frame.t !== "rate_limit" &&
      frame.t !== "context" &&
      frame.t !== "prompt_suggestion" &&
      frame.t !== "background_tasks" &&
      frame.t !== "settings"
    ) {
      owner.options.onActivity?.(this.sessionId);
    }
    for (const listener of [...this.listeners]) listener(frame);
  }

  /** @internal Takes the host's PIDs and open requests from `ready`. */
  adoptReady(ready: ReadyFrame): void {
    this.hostPid = ready.pid;
    this.claudePid = ready.claudePid;
    this.hostVersion = ready.hostVersion;
    this.bypassAllowed = ready.bypassAllowed === true;
    this.pending.clear();
    for (const request of ready.pending) this.pending.set(request.requestId, request);
  }

  /** @internal The socket closed. */
  async onClose(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.pingTimer) clearInterval(this.pingTimer);
    for (const waiter of [...this.waiters.values()]) waiter.done({ kind: "failed", why: "closed" });
    this.owner.forget(this);
    if (this.intentional) return;
    const { owner } = this;
    let hostAlive = false;
    if (!this.exitingSeen && this.hostPid !== null) {
      hostAlive = owner.isAlive(this.hostPid);
      if (hostAlive) {
        // The socket may close a moment before the process is gone (and reaped).
        await new Promise((resolve) =>
          setTimeout(resolve, owner.options.timings?.aliveRecheckMs ?? 250),
        );
        hostAlive = owner.isAlive(this.hostPid);
      }
    }
    // The core shut down meanwhile: no signal after `closeAll`.
    if (owner.closed) return;
    owner.log.info("host_link_down", { sessionId: this.sessionId, hostAlive });
    const at = stampOf(owner.clock);
    owner.signal({
      kind: "host",
      sessionId: this.sessionId,
      frame: { t: "link_lost", hostAlive },
      at,
    });
    if (!hostAlive && !this.exitingSeen) owner.ended(this.sessionId, "link_lost", at.wall);
    owner.linkLost(this.sessionId, this.hostPid, hostAlive);
  }
}

export class HostLinks {
  readonly options: HostLinksOptions;
  readonly log: Logger;
  readonly clock: Clock;
  private readonly links = new Map<string, HostLink>();
  private readonly lostListeners = new Set<LinkLostListener>();
  /** `closeAll` ran (core shutdown): links apply no more signals. */
  closed = false;

  constructor(options: HostLinksOptions) {
    this.options = options;
    this.log = options.log;
    this.clock = options.clock ?? systemClock;
  }

  get(sessionId: string): HostLink | undefined {
    return this.links.get(sessionId);
  }

  /** Live links (each one a running host). */
  get size(): number {
    return this.links.size;
  }

  /** Every live link. */
  all(): HostLink[] {
    return [...this.links.values()];
  }

  /** Called when a link closes on its own (the host watcher's HL5 retry); returns unsubscribe. */
  onLinkLost(listener: LinkLostListener): () => void {
    this.lostListeners.add(listener);
    return () => this.lostListeners.delete(listener);
  }

  /** @internal */
  linkLost(sessionId: string, hostPid: number | null, hostAlive: boolean): void {
    if (this.closed) return;
    for (const listener of [...this.lostListeners]) {
      try {
        listener(sessionId, hostPid, hostAlive);
      } catch (error) {
        this.log.error("host_link_lost_listener_failed", {
          sessionId,
          name: error instanceof Error ? error.name : "unknown",
        });
      }
    }
  }

  isAlive(pid: number): boolean {
    return (this.options.isAlive ?? defaultIsAlive)(pid);
  }

  /** @internal */
  ended(sessionId: string, reason: string, at: number): void {
    if (this.closed) return;
    try {
      this.options.onEnded?.(sessionId, reason, at);
    } catch (error) {
      this.log.error("host_ended_failed", {
        sessionId,
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  /** @internal */
  signal(signal: HostSignal): void {
    if (this.closed) return;
    try {
      this.options.onSignal(signal);
    } catch (error) {
      this.log.error("host_signal_failed", {
        sessionId: signal.sessionId,
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  /** @internal A `permission.request` or `permission.closed` frame, for the attention domain. */
  permission(sessionId: string, frame: PermissionRequestFrame | PermissionClosedFrame): void {
    if (this.closed) return;
    try {
      this.options.onPermission?.(sessionId, frame);
    } catch (error) {
      this.log.error("host_permission_failed", {
        sessionId,
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  /** @internal A `commands` frame (FB-24). */
  commands(sessionId: string, frame: CommandsFrame): void {
    if (this.closed) return;
    try {
      this.options.onCommands?.(sessionId, frame);
    } catch (error) {
      this.log.error("host_commands_failed", {
        sessionId,
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  /** @internal A `rate_limit` frame (FB-49 P8). */
  rateLimit(sessionId: string, frame: RateLimitFrame): void {
    if (this.closed) return;
    try {
      this.options.onRateLimit?.(sessionId, frame);
    } catch (error) {
      this.log.error("host_rate_limit_failed", {
        sessionId,
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  /** @internal A `context` frame (FB-49 P11). */
  context(sessionId: string, frame: ContextFrame): void {
    if (this.closed) return;
    try {
      this.options.onContext?.(sessionId, frame);
    } catch (error) {
      this.log.error("host_context_failed", {
        sessionId,
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  /** @internal A `prompt_suggestion` frame, or its end (FB-115). */
  suggestion(sessionId: string, frame: PromptSuggestionFrame | null): void {
    if (this.closed) return;
    try {
      this.options.onSuggestion?.(sessionId, frame);
    } catch (error) {
      this.log.error("host_suggestion_failed", {
        sessionId,
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  /** @internal A `ready` or `settings` report (FB-72); a host without a report sends none. */
  settings(
    sessionId: string,
    applied: { model: string | null; effort: EffortLevel | null | undefined },
  ): void {
    if (this.closed) return;
    try {
      this.options.onSettings?.(sessionId, applied);
    } catch (error) {
      this.log.error("host_settings_failed", {
        sessionId,
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  /** @internal A mode in a `settings` frame (FB-110). */
  permissionMode(sessionId: string, mode: string | null, switched = false): void {
    if (this.closed) return;
    try {
      this.options.onPermissionMode?.(sessionId, mode, switched);
    } catch (error) {
      this.log.error("host_permission_mode_failed", {
        sessionId,
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  /** @internal */
  forget(link: HostLink): void {
    if (this.links.get(link.sessionId) === link) this.links.delete(link.sessionId);
  }

  /**
   * Connects to a host's socket, says `hello` and resolves once `ready` arrived and HL1 was
   * applied. Rejects with `LinkError` (`absent`/`refused` while the host is not listening).
   */
  connect(
    sessionId: string,
    socketPath: string,
    hostPid: number | null = null,
    helloMs?: number,
  ): Promise<HostLink> {
    return new Promise((resolve, reject) => {
      let link: HostLink | null = null;
      let settled = false;
      const fail = (error: LinkError) => {
        if (settled) return;
        settled = true;
        clearTimeout(helloTimer);
        socket.destroy();
        reject(error);
      };
      const helloTimer = setTimeout(
        () => fail(new LinkError("timeout")),
        helloMs ?? this.options.timings?.helloMs ?? HOST_HELLO_TIMEOUT_MS,
      );
      const splitter = new LineSplitter(
        (line) => {
          let raw: unknown;
          try {
            raw = JSON.parse(line);
          } catch {
            raw = null;
          }
          const parsed = HostToCoreFrame.safeParse(raw);
          if (!parsed.success) {
            this.log.warn("host_bad_frame", { sessionId, code: "bad_frame" });
            return;
          }
          const frame = parsed.data;
          if (link !== null) {
            link.receive(frame);
            return;
          }
          if (frame.t === "error") {
            fail(
              new LinkError(
                frame.code === "unauthenticated" ? "unauthenticated" : "error",
                frame.code,
              ),
            );
            return;
          }
          if (frame.t !== "ready") return;
          // The core shut down while this connect ran: no new link after `closeAll`.
          if (this.closed) {
            fail(new LinkError("closed"));
            return;
          }
          if (frame.sessionId !== sessionId || frame.v !== HOST_PROTOCOL_VERSION) {
            this.log.warn("host_ready_mismatch", { sessionId, v: frame.v });
            fail(new LinkError("error", "ready_mismatch"));
            return;
          }
          settled = true;
          clearTimeout(helloTimer);
          const established = new HostLink(this, sessionId, socketPath, socket, hostPid);
          established.adoptReady(frame);
          link = established;
          const previous = this.links.get(sessionId);
          if (previous && previous !== established) previous.close();
          this.links.set(sessionId, established);
          this.log.info("host_link_up", {
            sessionId,
            state: frame.state,
            pending: frame.pending.length,
          });
          // Before the host's replay: what an earlier link reported may not hold any more.
          this.suggestion(sessionId, null);
          this.signal({ kind: "host", sessionId, frame, at: stampOf(this.clock) });
          this.options.onActivity?.(sessionId);
          established.startHeartbeat();
          resolve(established);
        },
        () => this.log.warn("host_bad_frame", { sessionId, code: "frame_too_large" }),
      );
      // POSIX: `onReady` is the socket's `connect`; pipes: the token handshake came first.
      const helloWaitMs = helloMs ?? this.options.timings?.helloMs ?? HOST_HELLO_TIMEOUT_MS;
      const socket: Socket = (this.options.ipc ?? defaultIpc).connect(
        socketPath,
        this.options.token,
        () => {
          socket.on("data", (data: Buffer) => splitter.push(data));
          socket.write(
            encodeFrame({
              t: "hello",
              v: HOST_PROTOCOL_VERSION,
              token: this.options.token,
              coreEpoch: this.options.coreEpoch,
            }),
          );
        },
        helloWaitMs,
      );
      socket.on("error", (error: NodeJS.ErrnoException) => {
        if (link !== null) return;
        fail(
          new LinkError(
            error.code === "ENOENT"
              ? "absent"
              : error.code === "ECONNREFUSED"
                ? "refused"
                : error.code === "EPEERAUTH"
                  ? "unauthenticated"
                  : error.code === "ETIMEDOUT"
                    ? "timeout"
                    : "error",
            error.code ?? "error",
          ),
        );
      });
      socket.on("close", () => {
        if (link !== null) {
          void link.onClose();
          return;
        }
        fail(new LinkError("closed"));
      });
    });
  }

  /** Closes every link without signals (core shutdown); hosts keep running. */
  closeAll(): void {
    this.closed = true;
    for (const link of [...this.links.values()]) link.close();
    this.links.clear();
  }
}
