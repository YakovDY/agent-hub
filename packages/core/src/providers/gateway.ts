/**
 * FB-49 (AD-106): the one way API code reaches a provider's ops. It routes by the session's
 * provider, strips and adds the provider's session-id prefix, refuses an op the plugin's
 * capabilities do not offer (422 `unsupported`), and maps a plugin's result code to today's API
 * error codes. The read side (commands, models, conversation) reaches the API through it since
 * FB-49 P5; the control side follows in P6.
 */
import { ErrorCodes, type ProviderCapabilities } from "@agent-hub/contract";
import type { OpArgs, OpName, OpValue } from "@agent-hub/contract/provider/v2";
import { ApiError } from "../api/errors.ts";
import { MACHINE_COMMAND_OPS, ProviderCallError, type ProviderRuntime } from "./runtime/runtime.ts";

/** What the roster knows of a session: its provider (a record, never content). */
export interface GatewayRoster {
  entry(sessionId: string): { record: { provider: string } } | undefined;
}

/** The capability each op needs; an op not listed is always offered. */
const GATES: Partial<Record<OpName, (caps: ProviderCapabilities) => boolean>> = {
  "session.message": (caps) => caps.message === true,
  "session.interrupt": (caps) => caps.interrupt === true,
  "session.stop": (caps) => caps.stop === true,
  "session.launch": (caps) => caps.launch === true,
  "session.continue": (caps) => caps.continue === true,
  "session.setModel": (caps) => caps.models?.switchRunning === true,
  "session.setPermissionMode": (caps) => caps.permissionMode?.switchRunning === true,
  "attention.answer": (caps) => caps.attention !== undefined,
  "attention.detail": (caps) => caps.attention !== undefined,
  "subagent.ask": (caps) => caps.subagents?.reported === true,
  "subagent.falseAlarm": (caps) => caps.subagents?.reported === true,
  "conversation.page": (caps) => caps.conversation !== undefined,
  "conversation.outline": (caps) => caps.conversation?.outline === true,
  "history.list": (caps) => caps.history === true,
  "commands.list": (caps) => caps.commands === true,
  "models.list": (caps) => caps.models !== undefined,
  "launch.describe": (caps) => caps.launch === true,
  "usage.refresh": (caps) => caps.usage === true,
  "session.contextDetail": (caps) => caps.context?.categories === true,
  diagnose: (caps) => caps.diagnose === true,
};

/**
 * A session of the roster, a named provider, or (FB-49 P14) a named provider's session the roster
 * does not know, e.g. one only its history lists: `sessionId` is then the core's id and must be
 * that provider's own (404 otherwise).
 */
export type GatewayTarget =
  | { sessionId: string }
  | { provider: string }
  | { provider: string; sessionId: string };

/** Codes a plugin may never put on the wire: they drive the client's sign-in state. */
const REFUSED_DENIED = new Set<string>([
  ErrorCodes.unauthenticated,
  ErrorCodes.tokenExpired,
  ErrorCodes.deviceUnknown,
]);

/** AD-106 table: a plugin's result code as the API's error. */
export function mapProviderError(provider: string, error: unknown): ApiError {
  if (!(error instanceof ProviderCallError)) {
    return new ApiError(502, ErrorCodes.channelFailed, "The provider failed.", {
      provider,
      code: "internal",
    });
  }
  const { code, details } = error;
  const reason = details && typeof details.reason === "string" ? { reason: details.reason } : {};
  switch (code) {
    case "refused": {
      // P6: the plugin carries the API's own refusal (status, closed-list code, message).
      const status = Number(details?.status);
      const apiCode = details?.code;
      // 403 too (FB-83 R5): another computer's refusal stays a refusal; the sign-in codes do not.
      if (
        Number.isInteger(status) &&
        status >= 400 &&
        [400, 403, 404, 409, 411, 413, 422, 429, 502, 503, 507].includes(status) &&
        typeof apiCode === "string" &&
        !REFUSED_DENIED.has(apiCode) &&
        (Object.values(ErrorCodes) as string[]).includes(apiCode)
      ) {
        const text =
          typeof details?.message === "string" ? details.message.slice(0, 300) : "Refused.";
        const inner = details?.details;
        return new ApiError(
          status,
          apiCode,
          text,
          typeof inner === "object" && inner !== null && !Array.isArray(inner)
            ? (inner as Record<string, unknown>)
            : undefined,
        );
      }
      return new ApiError(502, ErrorCodes.channelFailed, "The provider failed.", {
        provider,
        code,
      });
    }
    case "bad_request":
      return new ApiError(400, ErrorCodes.badRequest, "The provider refused the request.", details);
    case "not_found":
    case "session_not_found":
      return new ApiError(404, ErrorCodes.sessionNotFound, "Unknown session.");
    case "not_live":
      return new ApiError(409, ErrorCodes.sessionNotLive, "The session is not live.");
    case "busy":
      return new ApiError(409, ErrorCodes.channelBusy, "The session's channel is busy.", reason);
    case "not_working":
      return new ApiError(409, ErrorCodes.sessionNotWorking, "The session is not working.");
    case "live":
      return new ApiError(409, ErrorCodes.sessionLive, "The session is live.");
    case "limit":
      return new ApiError(
        409,
        ErrorCodes.hostLimitReached,
        "The provider's session limit is reached.",
      );
    case "transcript_unavailable":
      return new ApiError(
        503,
        ErrorCodes.transcriptUnavailable,
        "The session's transcript could not be read.",
      );
    case "transcript_missing":
      return new ApiError(404, ErrorCodes.transcriptMissing, "The session has no transcript.");
    case "subagent_not_found":
      return new ApiError(404, ErrorCodes.subagentNotFound, "Unknown subagent of this session.");
    case "unsupported":
    case "unknown_op":
      return new ApiError(
        422,
        ErrorCodes.unsupported,
        "The provider does not support this.",
        reason,
      );
    case "launch_failed": {
      const stage = details && typeof details.stage === "string" ? { stage: details.stage } : {};
      return new ApiError(502, ErrorCodes.launchFailed, "The launch failed.", stage);
    }
    default:
      return new ApiError(502, ErrorCodes.channelFailed, "The provider failed.", {
        provider,
        code,
      });
  }
}

/** Failures that leave open whether the command ran on the other computer. */
const LOST_CODES = new Set(["timeout", "gone", "internal", "invalid_result", "too_large"]);

/**
 * FB-83 R5: a control op of a machine that failed without the other computer's verdict is
 * `unknown_outcome`, never `channel_failed`, which reads as "not delivered". Null: any other
 * failure.
 */
function mapMachineError(error: unknown): ApiError | null {
  if (!(error instanceof ProviderCallError) || !LOST_CODES.has(error.code)) return null;
  if (error.details?.sent === false) {
    return new ApiError(
      502,
      ErrorCodes.machineUnreachable,
      "The other computer cannot be reached.",
    );
  }
  return new ApiError(502, ErrorCodes.unknownOutcome, "It is not known whether this command ran.");
}

export class ProviderGateway {
  private readonly runtime: ProviderRuntime;
  private readonly roster: GatewayRoster;

  constructor(options: { runtime: ProviderRuntime; roster: GatewayRoster }) {
    this.runtime = options.runtime;
    this.roster = options.roster;
  }

  /** The provider of a roster session, or null when the session is unknown. */
  providerOf(sessionId: string): string | null {
    return this.roster.entry(sessionId)?.record.provider ?? null;
  }

  /**
   * FB-49 P14: the connected provider whose own session id `sessionId` is by its prefix
   * (`<provider>:<id>`), for a session only that provider's history knows; null otherwise.
   */
  providerByPrefix(sessionId: string): string | null {
    for (const info of this.runtime.info()) {
      if (
        sessionId.startsWith(`${info.id}:`) &&
        this.runtime.ownSessionId(info.id, sessionId) !== null
      ) {
        return info.id;
      }
    }
    return null;
  }

  /**
   * Runs `op` on the provider of a session (`args.sessionId` is the core's id and is replaced by
   * the plugin's own) or on a named provider. Resolves to the value with a returned `sessionId`
   * given the core's prefix; rejects with an `ApiError` (`late`: the answer may still come).
   */
  async call<O extends OpName>(target: GatewayTarget, op: O, args: OpArgs<O>): Promise<OpValue<O>> {
    let provider: string;
    let sent: Record<string, unknown> = args as Record<string, unknown>;
    if ("sessionId" in target) {
      const found = "provider" in target ? target.provider : this.providerOf(target.sessionId);
      const own = found === null ? null : this.runtime.ownSessionId(found, target.sessionId);
      if (found === null || own === null) {
        throw new ApiError(404, ErrorCodes.sessionNotFound, "Unknown session.");
      }
      provider = found;
      if ("sessionId" in sent) sent = { ...sent, sessionId: own };
      if ("forSessionId" in sent) sent = { ...sent, forSessionId: own };
    } else {
      provider = target.provider;
    }
    const caps = this.runtime.capabilities(provider);
    if (caps === null) {
      throw new ApiError(422, ErrorCodes.unsupported, "The provider is not connected.", {
        reason: "provider_unavailable",
      });
    }
    const gate = GATES[op];
    if (gate && !gate(caps)) {
      throw new ApiError(422, ErrorCodes.unsupported, "The provider does not support this.", {
        reason: "capability_absent",
      });
    }
    const answered = (value: OpValue<O>): OpValue<O> => {
      if (op !== "session.launch" && op !== "session.continue") return value;
      const own = (value as { sessionId?: unknown }).sessionId;
      if (typeof own !== "string") return value;
      return { ...value, sessionId: this.runtime.coreSessionId(provider, own) } as OpValue<O>;
    };
    try {
      return answered(await this.runtime.call(provider, op, sent as OpArgs<O>));
    } catch (error) {
      const lost =
        MACHINE_COMMAND_OPS.has(op) && this.runtime.isMachine?.(provider) === true
          ? mapMachineError(error)
          : null;
      const mapped = lost ?? mapProviderError(provider, error);
      if (error instanceof ProviderCallError && error.late !== undefined) {
        mapped.late = error.late.then(
          (value) => answered(value as OpValue<O>),
          (late) => {
            throw mapProviderError(provider, late);
          },
        );
        mapped.late.catch(() => undefined);
      }
      throw mapped;
    }
  }
}
