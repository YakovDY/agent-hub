/**
 * The router-backed sender (E02 AD-40, E04 AD-66): the one send path of `sessions.sendMessage`
 * and of the watchdog's status ask. It picks the channel with `route()` (table unchanged), sends
 * through the host link or the plugin route and writes the answer ledger entry. `origin` `user`
 * (default) is the user's command and records kind `message` (an `answer.message` metric);
 * `watchdog` records kind `watchdog` (the `hub_messages` row only, so the parent's matching
 * `UserPromptSubmit` is hub, but OKR-1 never counts it). The text is hashed and sent, never
 * logged or stored.
 */
import { createHash, randomUUID } from "node:crypto";
import { ErrorCodes } from "@agent-hub/contract";
import { ulid } from "ulid";
import type { AnswerLedger } from "../../../domain/metrics/answers.ts";
import type { Roster } from "../../../domain/roster.ts";
import type { HostLinks } from "../host-link/link.ts";
import type { ClaudeSessions } from "../sessions.ts";
import type { ControlRequest } from "../swttch/control.ts";
import type { PluginSendResult, PluginSendTarget } from "../swttch/registry.ts";
import { type RouteCommand, route } from "./message-router.ts";

/**
 * The Swttch registry adapter's send path (the only caller of the control route, C6) and its
 * rescan (after a route's 404).
 */
export interface PluginChannel {
  send(target: PluginSendTarget, request: ControlRequest): Promise<PluginSendResult>;
  rescan(): Promise<unknown>;
}

export type SendOrigin = "user" | "watchdog";

/** A channel took the request. */
export interface SendAccepted {
  ok: true;
  delivery: "host" | "plugin";
  messageId: string | null;
}

/** A refusal in the command shape (HTTP status and closed-list code). */
export interface SendRefused {
  ok: false;
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export type SendOutcome = SendAccepted | SendRefused;

const refused = (
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): SendRefused =>
  details ? { ok: false, status, code, message, details } : { ok: false, status, code, message };

const channelFailed = (): SendRefused =>
  refused(502, ErrorCodes.channelFailed, "The session host did not answer.");

/** A host ack with a failure code other than `not_accepting` (e.g. `sdk_error`). */
const channelError = (): SendRefused =>
  refused(502, ErrorCodes.channelFailed, "The session host failed the command.");

export type ChannelTarget =
  | { ok: true; channel: "host"; link: NonNullable<ReturnType<HostLinks["get"]>> }
  | { ok: true; channel: "plugin"; pid: number | null }
  | SendRefused;

export interface MessageSenderDeps {
  roster: ClaudeSessions;
  /** The session store: every provider's sessions, so a watch-only one is refused as such. */
  store: Pick<Roster, "entry">;
  links: HostLinks;
  plugin: PluginChannel;
  answers: AnswerLedger;
}

export class MessageSender {
  private readonly deps: MessageSenderDeps;

  constructor(deps: MessageSenderDeps) {
    this.deps = deps;
  }

  /** The channel for a routed command (the host link or the plugin route), or the refusal. */
  channelFor(command: RouteCommand, sessionId: string): ChannelTarget {
    const { roster, store, links } = this.deps;
    const entry = store.entry(sessionId);
    if (!entry) return refused(404, ErrorCodes.sessionNotFound, "Unknown session.");
    const decided = route(
      command,
      entry.record,
      roster.hostView(sessionId),
      roster.pluginRoute(sessionId),
    );
    if (!decided.ok) {
      return refused(decided.status, decided.code, decided.message, decided.details);
    }
    if (decided.channel === "plugin") return { ok: true, channel: "plugin", pid: entry.record.pid };
    const link = links.get(sessionId);
    if (!link) return refused(502, ErrorCodes.channelFailed, "The session host is not reachable.");
    return { ok: true, channel: "host", link };
  }

  /**
   * Sends one request through the plugin route and maps the outcome (story 2.5 matrix):
   * accepted means the route took it (2xx); state keeps following hooks and the poll.
   */
  async viaPlugin(
    sessionId: string,
    pid: number | null,
    request: ControlRequest,
    messageId: string | null,
  ): Promise<SendOutcome> {
    const { plugin, roster } = this.deps;
    const result = await plugin.send({ sessionId, pid }, request);
    if (result.ok) return { ok: true, delivery: "plugin", messageId };
    switch (result.kind) {
      case "busy":
        return refused(
          409,
          ErrorCodes.channelBusy,
          "The IDE plugin is not accepting input right now.",
        );
      case "not_holding": {
        // 404 "holds no process": the registry decides whether the session is still held.
        try {
          await plugin.rescan();
        } catch {
          // The last signal stands.
        }
        const after = roster.entry(sessionId)?.record;
        if (!after?.live || after.holder !== "plugin") {
          return refused(409, ErrorCodes.sessionNotLive, "The session is not running.");
        }
        return refused(
          502,
          ErrorCodes.channelFailed,
          "The IDE plugin no longer holds this session.",
        );
      }
      case "refused":
      case "timeout":
        return refused(
          502,
          ErrorCodes.channelFailed,
          "The IDE plugin's control route did not answer.",
          { reason: "plugin_route_failing" },
        );
      case "status":
        return refused(
          502,
          ErrorCodes.channelFailed,
          "The IDE plugin's control route failed the command.",
        );
      case "missing":
      case "failing":
        return refused(422, ErrorCodes.unsupported, "The IDE plugin offers no channel for this.", {
          reason: result.kind === "failing" ? "plugin_route_failing" : "plugin_route_missing",
        });
    }
  }

  /** Sends `text` to the session's agent; see the file header for `origin`. */
  async send(input: {
    sessionId: string;
    text: string;
    origin?: SendOrigin;
    deviceId?: string | null;
  }): Promise<SendOutcome> {
    const { answers, roster } = this.deps;
    const { sessionId, text } = input;
    const kind = input.origin === "watchdog" ? "watchdog" : "message";
    const target = this.channelFor("sendMessage", sessionId);
    if (!target.ok) return target;
    const messageId = `msg_${ulid()}`;
    // AD-46: the hash is registered before the channel call (the hook can beat the return)
    // and dropped when the send fails; only accepted sends are recorded.
    const pending = answers.begin(
      sessionId,
      createHash("sha256").update(text, "utf8").digest("hex"),
    );
    const record = (channel: "host" | "plugin", sdkUuid: string | null) =>
      answers.commit(pending, {
        kind,
        channel,
        sdkUuid,
        projectId: roster.entry(sessionId)?.record.projectId ?? null,
        at: answers.now(),
        deviceId: input.deviceId,
      });
    try {
      if (target.channel === "plugin") {
        const messageUuid = randomUUID();
        const outcome = await this.viaPlugin(
          sessionId,
          target.pid,
          { action: "send_message", text, messageUuid },
          messageId,
        );
        if (outcome.ok) record("plugin", messageUuid);
        else answers.abort(pending);
        return outcome;
      }
      const result = await target.link.command({ t: "message", text, msgId: messageId });
      if (result.kind === "failed") {
        answers.abort(pending);
        return channelFailed();
      }
      if (!result.ack.ok) {
        answers.abort(pending);
        if (result.ack.code !== "not_accepting") return channelError();
        return refused(409, ErrorCodes.channelBusy, "The session host is not accepting input.");
      }
      const uuid = result.ack.detail?.uuid;
      record("host", typeof uuid === "string" ? uuid : null);
      return { ok: true, delivery: "host", messageId };
    } catch (error) {
      answers.abort(pending);
      throw error;
    }
  }
}

export function createMessageSender(deps: MessageSenderDeps): MessageSender {
  return new MessageSender(deps);
}
