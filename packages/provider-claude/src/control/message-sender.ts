/**
 * The router-backed sender (E02 AD-40, E04 AD-66): the one send path of the hub's messages, the
 * watchdog's status ask included. It picks the channel with `route()` (table unchanged) and sends
 * through the host link or the plugin route. What the agent gets differs from what the op carried
 * when files come with it: the hub is told the hash of that text before it is handed over
 * (`message.composed`), and records the message itself (FB-94). The text is never logged or stored.
 */
import { createHash, randomUUID } from "node:crypto";
import { dirname } from "node:path";
import type { SessionRecord } from "@agent-hub/contract";
import { ErrorCodes } from "@agent-hub/contract";
import { hostTakesUploads } from "@agent-hub/session-host/protocol";
import { ulid } from "ulid";
import type { HostLinks } from "../host-link/link.ts";
import type { ClaudeSessions } from "../sessions.ts";
import type { ControlRequest } from "../swttch/control.ts";
import { composeMessageText, inlineImages, UPLOAD_TTL_HOURS } from "./attachment-text.ts";
import { type RouteCommand, route } from "./message-router.ts";
import type {
  ChannelTarget,
  MessageInput,
  PluginChannel,
  SendOutcome,
  SendRefused,
} from "./ports.ts";

export type {
  ChannelTarget,
  PluginChannel,
  SendAccepted,
  SendOrigin,
  SendOutcome,
  SendRefused,
} from "./ports.ts";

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

export interface MessageSenderDeps {
  roster: ClaudeSessions;
  /** The session store: every provider's sessions, so a watch-only one is refused as such. */
  store: { entry(sessionId: string): { record: SessionRecord } | undefined };
  links: HostLinks;
  plugin: PluginChannel;
  /** `message.composed`: the hash of the text the agent gets in place of the op's. */
  composed?: (sessionId: string, hubMessageId: string, promptHash: string) => void;
  /** How long the hub keeps an uploaded file. */
  uploadsTtlHours?: () => number;
}

export class MessageSender {
  private readonly deps: MessageSenderDeps;
  /** Links already told the session's uploads folder (`set_additional_directories`). */
  private readonly granted = new WeakSet<object>();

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
        // FB-72: the route answers 400 for a `set_model` without a model.
        if (request.action === "set_model" && result.status === 400) {
          return refused(400, ErrorCodes.badRequest, "The IDE plugin does not accept this model.");
        }
        if (request.action === "set_permission_mode") {
          // FB-110: 400 unknown mode, 409 the CLI's input is closed (that one comes as "busy").
          if (result.status === 400) {
            return refused(400, ErrorCodes.badRequest, "The IDE plugin does not accept this mode.");
          }
        }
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

  /** Sends `text` to the session's agent; see the file header. */
  async send(input: MessageInput): Promise<SendOutcome> {
    const { composed, uploadsTtlHours } = this.deps;
    const { sessionId } = input;
    const target = this.channelFor("sendMessage", sessionId);
    if (!target.ok) return target;
    const messageId = input.hubMessageId ?? `msg_${ulid()}`;
    const files = input.attachments ?? [];
    const text = composeMessageText(input.text, files, uploadsTtlHours?.() ?? UPLOAD_TTL_HOURS);
    // AD-46: the hub has the hash before the channel call (the hook can beat the return).
    if (text !== input.text) {
      composed?.(sessionId, messageId, createHash("sha256").update(text, "utf8").digest("hex"));
    }
    if (target.channel === "plugin") {
      const messageUuid = randomUUID();
      const outcome = await this.viaPlugin(
        sessionId,
        target.pid,
        { action: "send_message", text, messageUuid },
        messageId,
      );
      return outcome.ok ? { ...outcome, agentMessageId: messageUuid } : outcome;
    }
    // FB-62: a host of 0.2.0 or newer is told the session's uploads folder once (idempotent;
    // a failure only means the agent's first read raises a normal permission card) and gets
    // the images by path; an older one gets the text with the paths.
    const first = files[0];
    const modern = first !== undefined && hostTakesUploads(target.link.hostVersion);
    if (modern && !this.granted.has(target.link)) {
      const granted = await target.link.command({
        t: "set_additional_directories",
        directories: [input.sessionUploads ?? dirname(first.path)],
      });
      if (granted.kind === "ack" && granted.ack.ok) this.granted.add(target.link);
    }
    const images = modern ? inlineImages(files) : [];
    const result = await target.link.command({
      t: "message",
      text,
      msgId: messageId,
      ...(images.length > 0 ? { images } : {}),
    });
    if (result.kind === "failed") return channelFailed();
    if (!result.ack.ok) {
      if (result.ack.code !== "not_accepting") return channelError();
      return refused(409, ErrorCodes.channelBusy, "The session host is not accepting input.");
    }
    const uuid = result.ack.detail?.uuid;
    return {
      ok: true,
      delivery: "host",
      messageId,
      ...(typeof uuid === "string" ? { agentMessageId: uuid } : {}),
    };
  }
}

export function createMessageSender(deps: MessageSenderDeps): MessageSender {
  return new MessageSender(deps);
}
