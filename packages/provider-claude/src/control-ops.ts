/**
 * FB-49 P6: the Claude plugin's control operations (AD-99): `session.message`,
 * `session.interrupt` and `session.stop`. They run the router-backed sender and the host links
 * that always did this work; what moved is the caller, the core now reaches them through the
 * `ProviderGateway`. A refusal travels as `ProviderError("refused")` carrying the API's own
 * status, code and message (the core validates them), so the HTTP answers stay byte-identical.
 * The text of a message is never logged (AD-18).
 */
import { ErrorCodes } from "@agent-hub/contract";
import { type OpArgs, type OpValue, ProviderError } from "@agent-hub/contract/provider/v2";
import type { SendRefused } from "@agent-hub/core/internal/api/steer-ports";
import type { AnswerLedger } from "@agent-hub/core/internal/domain/metrics/answers";
import type { MessageSender } from "./control/message-sender.ts";

/** What the control ops need; built by `createClaudePhases` once `prepare` has built the parts. */
export interface ControlSide {
  sender: Pick<MessageSender, "channelFor" | "viaPlugin" | "send">;
  answers: Pick<AnswerLedger, "interrupt" | "now">;
  /** The hub is about to interrupt the session's host: the turn end that follows is not an error. */
  expectInterrupt: (sessionId: string) => void;
  projectOf: (sessionId: string) => string | null;
}

export interface ControlOps {
  "session.message": (args: OpArgs<"session.message">) => Promise<OpValue<"session.message">>;
  "session.interrupt": (args: OpArgs<"session.interrupt">) => Promise<OpValue<"session.interrupt">>;
  "session.stop": (args: OpArgs<"session.stop">) => Promise<OpValue<"session.stop">>;
}

/** A refusal in the API's shape as the protocol's `refused` result. */
export function refusal(refused: Omit<SendRefused, "ok">): ProviderError {
  const { status, code, message, details } = refused;
  return new ProviderError("refused", message, {
    details: { status, code, message, ...(details ? { details } : {}) },
  });
}

const channelFailed = (message = "The session host did not answer.") =>
  refusal({ status: 502, code: ErrorCodes.channelFailed, message });

export function createControlOps(side: () => ControlSide | null): ControlOps {
  const need = (): ControlSide => {
    const built = side();
    if (built === null) throw new ProviderError("not_live", "The Claude provider is not ready.");
    return built;
  };
  return {
    async "session.message"(args) {
      const { sender } = need();
      const result = await sender.send({
        sessionId: args.sessionId,
        text: args.text,
        origin: args.origin === "watchdog" ? "watchdog" : "user",
        deviceId: args.deviceId ?? null,
        attachments: args.attachments.map((file) => file.uploadId),
        messageId: args.hubMessageId,
      });
      if (!result.ok) throw refusal(result);
      return { delivery: result.delivery, messageId: result.messageId };
    },

    async "session.interrupt"(args) {
      const { sender, answers, expectInterrupt, projectOf } = need();
      const { sessionId } = args;
      const target = sender.channelFor("interrupt", sessionId);
      if (!target.ok) throw refusal(target);
      const record = (channel: "host" | "plugin") =>
        answers.interrupt({
          sessionId,
          projectId: projectOf(sessionId),
          channel,
          at: answers.now(),
          deviceId: args.deviceId ?? null,
        });
      if (target.channel === "plugin") {
        const outcome = await sender.viaPlugin(
          sessionId,
          target.pid,
          { action: "interrupt" },
          null,
        );
        if (!outcome.ok) throw refusal(outcome);
        record("plugin");
        return { delivery: "plugin" };
      }
      // Before the command: the turn's end can follow the interrupt within milliseconds (A2).
      expectInterrupt(sessionId);
      const result = await target.link.command({ t: "interrupt" });
      if (result.kind === "failed") throw channelFailed();
      if (!result.ack.ok) {
        if (result.ack.code === "not_accepting") {
          throw refusal({
            status: 409,
            code: ErrorCodes.sessionNotWorking,
            message: "The session is not working.",
          });
        }
        throw channelFailed("The session host failed the command.");
      }
      record("host");
      return { delivery: "host" };
    },

    async "session.stop"(args) {
      const { sender, expectInterrupt } = need();
      const { sessionId } = args;
      const target = sender.channelFor("stop", sessionId);
      if (!target.ok) throw refusal(target);
      // The router routes `stop` to a host only.
      if (target.channel !== "host") throw channelFailed("The session host failed the command.");
      if (args.interrupt) expectInterrupt(sessionId); // A2, as for `session.interrupt`
      const result = await target.link.command({ t: "stop", interrupt: args.interrupt });
      if (result.kind === "failed") throw channelFailed();
      if (!result.ack.ok) throw channelFailed("The session host failed the command.");
      return {};
    },
  };
}
