/**
 * The answer router of attention requests (AD-54): sends one hub answer over the request's
 * channel and reports how the channel took it. E03 story 1 builds `channel host`: the host's
 * `permission.answer` with `updatedInput` = the request's own input (the hub never edits a
 * tool call), the one chosen session-scope suggestion as `updatedPermissions`, and the user's
 * deny message (or the default). Story 3.2 adds `channel hook`: the same decision written as the
 * `200` body of the held `PermissionRequest` connection (`x-hook-ingress-hold`). Story 3.4 adds
 * `channel route`: the plugin's `answer_tool {toolUseId, approved, updatedInput | reason}` for a
 * released PhpStorm prompt (AD-56). A route offers no session-scope suggestions.
 *
 * A question's `request.input` already carries the user's `answers` (story 3.3: the attention
 * domain builds `{...input, answers}`), so both channels send it unchanged as `updatedInput`.
 *
 * Nothing here logs or keeps the input, the suggestion or the message (AD-18, C9).
 */
import { type AttentionChannel, DEFAULT_DENY_MESSAGE } from "@agent-hub/contract";
import type { HeldHooks } from "../hook-ingress/held.ts";
import type { HostLink } from "../host-link/link.ts";
import type { PluginChannel } from "./message-sender.ts";

/** What an answer is routed with (memory only). */
export interface RoutedRequest {
  sessionId: string;
  channel: AttentionChannel;
  /** The host's `requestId` (channel host). */
  hostRequestId: string | null;
  /** The held hook connection (channel hook). */
  holdId?: string | null;
  /** The tool call's id (channel route: the plugin's `answer_tool` names the call by it). */
  toolUseId?: string | null;
  /** The session's CLI pid when known (channel route: finds the registry entry). */
  pid?: number | null;
  /** The tool input exactly as the agent asked, or a question's input with the user's answers. */
  input: Record<string, unknown>;
  /**
   * FB-111: `input` is not the agent's own (a question carrying the user's answers). Only then
   * does a hook decision carry `updatedInput`: Claude Code checks an `updatedInput` again as a
   * new call, so under an `ask` rule (or auto mode's own ask) the unchanged input was asked again
   * and denied ("you haven't granted it yet"), spike `spikes/fb111-probe`.
   */
  edited?: boolean;
}

export interface RoutedAnswer {
  behavior: "allow" | "deny";
  /** Deny only; never stored. */
  message: string | null;
  /** Allow only: one session-scope suggestion exactly as Claude Code sent it. */
  suggestion: unknown | null;
}

/**
 * `ok`: the channel confirmed the answer. `gone`: the channel says the request no longer
 * exists there (`no_such_request`, `already_closed`). `failed`: no confirmation (timeout, link
 * closed or missing, any other code); the request is still waiting at its host.
 */
export type ChannelOutcome =
  | { kind: "ok" }
  | { kind: "gone"; code: string }
  | { kind: "failed"; why: string };

export interface Responder {
  answer(request: RoutedRequest, answer: RoutedAnswer): Promise<ChannelOutcome>;
}

export interface ApprovalResponderOptions {
  /** The live link of a hub-held session (`HostLinks.get`). */
  link: (sessionId: string) => Pick<HostLink, "command"> | undefined;
  /** `hostCommandTimeoutMs` (5000). */
  timeoutMs: number;
  /** The held `PermissionRequest` connections (channel hook). */
  held?: Pick<HeldHooks, "decide">;
  /** The Swttch registry's send path and rescan (channel route, story 3.4); absent = no route. */
  plugin?: PluginChannel;
}

/**
 * The body of a hub decision on a held `PermissionRequest` (contract `x-hook-ingress-hold`):
 * allow carries, with a chosen suggestion, exactly that one as `updatedPermissions`, and
 * `updatedInput` only for an edited input (a question's answers, FB-111); deny carries the
 * message.
 */
export function hookDecisionBody(request: RoutedRequest, answer: RoutedAnswer): string {
  const decision =
    answer.behavior === "allow"
      ? {
          behavior: "allow",
          ...(request.edited === true ? { updatedInput: request.input } : {}),
          ...(answer.suggestion !== null ? { updatedPermissions: [answer.suggestion] } : {}),
        }
      : { behavior: "deny", message: answer.message ?? DEFAULT_DENY_MESSAGE };
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "PermissionRequest", decision },
  });
}

export class ApprovalResponder implements Responder {
  private readonly options: ApprovalResponderOptions;

  constructor(options: ApprovalResponderOptions) {
    this.options = options;
  }

  async answer(request: RoutedRequest, answer: RoutedAnswer): Promise<ChannelOutcome> {
    if (request.channel === "hook") {
      const { held } = this.options;
      if (!held || !request.holdId) return { kind: "failed", why: "no_channel" };
      // The connection may have closed meanwhile: nothing was written, the close rule applies.
      return held.decide(request.holdId, hookDecisionBody(request, answer))
        ? { kind: "ok" }
        : { kind: "failed", why: "closed" };
    }
    if (request.channel === "route") return this.viaRoute(request, answer);
    if (request.channel !== "host" || request.hostRequestId === null) {
      return { kind: "failed", why: "no_channel" };
    }
    const link = this.options.link(request.sessionId);
    if (!link) return { kind: "failed", why: "no_link" };
    const allow = answer.behavior === "allow";
    const result = await link.command(
      {
        t: "permission.answer",
        requestId: request.hostRequestId,
        behavior: answer.behavior,
        updatedInput: allow ? request.input : null,
        ...(allow && answer.suggestion !== null ? { updatedPermissions: [answer.suggestion] } : {}),
        message: allow ? null : (answer.message ?? DEFAULT_DENY_MESSAGE),
        interrupt: false,
      },
      this.options.timeoutMs,
    );
    if (result.kind === "failed") return { kind: "failed", why: result.why };
    if (result.ack.ok) return { kind: "ok" };
    const code = result.ack.code ?? "unknown";
    if (code === "no_such_request" || code === "already_closed") return { kind: "gone", code };
    return { kind: "failed", why: code };
  }

  /** `channel route`: one `answer_tool` call; the registry adapter re-checks every pin. */
  private async viaRoute(request: RoutedRequest, answer: RoutedAnswer): Promise<ChannelOutcome> {
    const { plugin } = this.options;
    const toolUseId = request.toolUseId ?? null;
    if (!plugin || toolUseId === null) return { kind: "failed", why: "no_channel" };
    const result = await plugin.send(
      { sessionId: request.sessionId, pid: request.pid ?? null },
      answer.behavior === "allow"
        ? { action: "answer_tool", toolUseId, approved: true, updatedInput: request.input }
        : {
            action: "answer_tool",
            toolUseId,
            approved: false,
            reason: answer.message ?? DEFAULT_DENY_MESSAGE,
          },
    );
    if (result.ok) return { kind: "ok" };
    if (result.kind === "busy") return { kind: "failed", why: "busy" };
    if (result.kind === "not_holding") {
      // 404 "holds no process": the registry decides whether the prompt is still held.
      try {
        await plugin.rescan();
      } catch {
        // The last signal stands.
      }
      return { kind: "gone", code: "not_holding" };
    }
    return { kind: "failed", why: "route_failed" };
  }
}
