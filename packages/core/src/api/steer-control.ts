/**
 * FB-49 P6: how the steer commands reach a session's message, interrupt and stop. `ControlPort`
 * is the core's own shape; `gatewayControl` serves it through the provider gateway (the Claude
 * plugin answers `session.message`, `session.interrupt`, `session.stop`), `senderControl` serves
 * it from a `SenderPort` (kept for the test harness until P6 M3 deletes the sender seam).
 * Refusals keep the API's status and closed-list codes.
 */
import { ErrorCodes } from "@agent-hub/contract";
import type { OpArgs, OpName, OpValue } from "@agent-hub/contract/provider/v2";
import { ulid } from "ulid";
import { AttachmentDelivery, uploadRefusal } from "../domain/attachments.ts";
import { UploadError, type UploadService } from "../domain/uploads.ts";
import type { GatewayTarget } from "../providers/gateway.ts";
import { ApiError } from "./errors.ts";
import type { SenderPort, SendOrigin, SendOutcome, SendRefused } from "./steer-ports.ts";

export type InterruptOutcome = { ok: true; delivery: "host" | "plugin" } | SendRefused;
export type StopOutcome = { ok: true } | SendRefused;

export interface ControlPort {
  message(input: {
    sessionId: string;
    text: string;
    attachments?: readonly string[] | undefined;
    origin?: SendOrigin | undefined;
    deviceId?: string | null | undefined;
  }): Promise<SendOutcome>;
  interrupt(input: {
    sessionId: string;
    deviceId?: string | null | undefined;
  }): Promise<InterruptOutcome>;
  stop(input: { sessionId: string; interrupt: boolean }): Promise<StopOutcome>;
}

/** The part of `ProviderGateway` the control port uses. */
export interface ControlGateway {
  call<O extends OpName>(target: GatewayTarget, op: O, args: OpArgs<O>): Promise<OpValue<O>>;
}

function refusedOf(error: ApiError): SendRefused {
  return {
    ok: false,
    status: error.statusCode,
    code: error.code,
    message: error.message,
    ...(error.details ? { details: error.details } : {}),
  };
}

export function gatewayControl(options: {
  gateway: ControlGateway;
  uploads: UploadService;
}): ControlPort {
  const { gateway, uploads } = options;
  const delivery = new AttachmentDelivery(uploads);
  const guard = async <T>(run: () => Promise<T>): Promise<T | SendRefused> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ApiError) return refusedOf(error);
      throw error;
    }
  };
  return {
    async message(input) {
      return guard(async () => {
        let files: OpArgs<"session.message">["attachments"] = [];
        if (input.attachments !== undefined && input.attachments.length > 0) {
          try {
            const rows = await delivery.precheck(input.sessionId, input.attachments);
            files = rows.map((row) => ({
              uploadId: row.id,
              name: row.safeName,
              kind: row.kind,
              mime: row.mime,
              bytes: row.bytes,
              path: uploads.pathOf(row),
              expiresAt: new Date(row.expiresAt).toISOString().replace(/\.\d{3}Z$/, "Z"),
            }));
          } catch (error) {
            if (error instanceof UploadError) {
              const { status, code, message } = uploadRefusal(error);
              return { ok: false, status, code, message } as SendRefused;
            }
            throw error;
          }
        }
        const value = await gateway.call({ sessionId: input.sessionId }, "session.message", {
          sessionId: input.sessionId,
          text: input.text,
          attachments: files,
          origin: input.origin ?? "user",
          hubMessageId: `msg_${ulid()}`,
          ...(input.deviceId !== undefined ? { deviceId: input.deviceId } : {}),
        });
        return {
          ok: true,
          delivery: value.delivery === "plugin" ? "plugin" : "host",
          messageId: value.messageId,
        } as SendOutcome;
      });
    },
    async interrupt(input) {
      return guard(async () => {
        const value = await gateway.call({ sessionId: input.sessionId }, "session.interrupt", {
          sessionId: input.sessionId,
          ...(input.deviceId !== undefined ? { deviceId: input.deviceId } : {}),
        });
        return { ok: true, delivery: value.delivery === "plugin" ? "plugin" : "host" } as const;
      });
    },
    async stop(input) {
      return guard(async () => {
        await gateway.call({ sessionId: input.sessionId }, "session.stop", {
          sessionId: input.sessionId,
          interrupt: input.interrupt,
        });
        return { ok: true } as const;
      });
    },
  };
}

/**
 * The control port over a `SenderPort` (host links and the Swttch route called in-process): the
 * pre-P6 path, still used where no gateway exists (the API test harness).
 */
export function senderControl(options: {
  sender: SenderPort;
  expectInterrupt: (sessionId: string) => void;
  recordInterrupt: (sessionId: string, channel: "host" | "plugin", deviceId: string | null) => void;
}): ControlPort {
  const { sender, expectInterrupt, recordInterrupt } = options;
  const failed = (message: string): SendRefused => ({
    ok: false,
    status: 502,
    code: ErrorCodes.channelFailed,
    message,
  });
  return {
    message: (input) =>
      sender.send({ ...input, attachments: input.attachments ?? undefined } as never),
    async interrupt(input) {
      const target = sender.channelFor("interrupt", input.sessionId);
      if (!target.ok) return target;
      const deviceId = input.deviceId ?? null;
      if (target.channel === "plugin") {
        const outcome = await sender.viaPlugin(
          input.sessionId,
          target.pid,
          { action: "interrupt" },
          null,
        );
        if (!outcome.ok) return outcome;
        recordInterrupt(input.sessionId, "plugin", deviceId);
        return { ok: true, delivery: "plugin" };
      }
      expectInterrupt(input.sessionId);
      const result = await target.link.command({ t: "interrupt" });
      if (result.kind === "failed") return failed("The session host did not answer.");
      if (!result.ack.ok) {
        if (result.ack.code === "not_accepting") {
          return {
            ok: false,
            status: 409,
            code: ErrorCodes.sessionNotWorking,
            message: "The session is not working.",
          };
        }
        return failed("The session host failed the command.");
      }
      recordInterrupt(input.sessionId, "host", deviceId);
      return { ok: true, delivery: "host" };
    },
    async stop(input) {
      const target = sender.channelFor("stop", input.sessionId);
      if (!target.ok) return target;
      if (target.channel !== "host") return failed("The session host failed the command.");
      if (input.interrupt) expectInterrupt(input.sessionId);
      const result = await target.link.command({ t: "stop", interrupt: input.interrupt });
      if (result.kind === "failed") return failed("The session host did not answer.");
      if (!result.ack.ok) return failed("The session host failed the command.");
      return { ok: true };
    },
  };
}
