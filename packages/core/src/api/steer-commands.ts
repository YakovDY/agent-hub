/**
 * E02 story 2 commands (AD-40, AD-41): `sessions.launch`, `sessions.sendMessage`,
 * `sessions.interrupt`, `sessions.stop`; story 4 (AD-42): `sessions.continue`, whose holder
 * guard lives in the launcher. All are asynchronous and idempotent by `commandId`
 * (`registerAsyncCommand`). Messages carry only the user's text (C5); nothing here logs it.
 */
import {
  CommandNames,
  ErrorCodes,
  SessionsContinue,
  SessionsInterrupt,
  SessionsLaunch,
  SessionsSendMessage,
  SessionsStop,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { ulid } from "ulid";
import type { Launcher } from "../actuators/launcher.ts";
import { type RouteCommand, route } from "../actuators/message-router.ts";
import type { HostLinks } from "../adapters/host-link/link.ts";
import { LARGE_BODY_LIMIT_BYTES } from "./body-limits.ts";
import { accepted, type CommandOutcome, registerAsyncCommand, rejected } from "./commands.ts";
import type { ApiContext } from "./server.ts";

/** What the steer commands need besides the API context. */
export interface SteerContext {
  launcher: Launcher;
  links: HostLinks;
}

export function registerSteerCommands(
  app: FastifyInstance,
  ctx: ApiContext,
  steer: SteerContext,
): void {
  const { roster } = ctx;
  const { launcher, links } = steer;

  /** The host link for a routed command, or the rejection. */
  function hostFor(
    command: RouteCommand,
    commandId: string,
    sessionId: string,
  ):
    | { ok: true; link: NonNullable<ReturnType<HostLinks["get"]>> }
    | { ok: false; outcome: CommandOutcome } {
    const entry = roster.entry(sessionId);
    if (!entry) {
      return {
        ok: false,
        outcome: rejected(commandId, 404, ErrorCodes.sessionNotFound, "Unknown session."),
      };
    }
    const decided = route(command, entry.record, roster.hostView(sessionId));
    if (!decided.ok) {
      return {
        ok: false,
        outcome: rejected(
          commandId,
          decided.status,
          decided.code,
          decided.message,
          decided.details,
        ),
      };
    }
    const link = links.get(sessionId);
    if (!link) {
      return {
        ok: false,
        outcome: rejected(
          commandId,
          502,
          ErrorCodes.channelFailed,
          "The session host is not reachable.",
        ),
      };
    }
    return { ok: true, link };
  }

  const channelFailed = (commandId: string) =>
    rejected(commandId, 502, ErrorCodes.channelFailed, "The session host did not answer.");

  /** A host ack with a failure code other than `not_accepting` (e.g. `sdk_error`). */
  const channelError = (commandId: string) =>
    rejected(commandId, 502, ErrorCodes.channelFailed, "The session host failed the command.");

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsLaunch,
    schema: SessionsLaunch,
    bodyLimit: LARGE_BODY_LIMIT_BYTES,
    async run(body) {
      const outcome = await launcher.launch({
        projectId: body.projectId,
        prompt: body.prompt,
        title: body.title,
        permissionMode: body.permissionMode,
        model: body.model,
      });
      if (!outcome.ok) {
        return rejected(
          body.commandId,
          outcome.status,
          outcome.code,
          outcome.message,
          outcome.details,
        );
      }
      const session = roster.wireSession(outcome.sessionId);
      if (session === null) {
        return rejected(
          body.commandId,
          502,
          ErrorCodes.launchFailed,
          "The agent could not be started.",
          {
            stage: "init",
          },
        );
      }
      return accepted(body.commandId, { sessionId: outcome.sessionId, session });
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsContinue,
    schema: SessionsContinue,
    bodyLimit: LARGE_BODY_LIMIT_BYTES,
    async run(body) {
      const outcome = await launcher.continue({
        sessionId: body.sessionId,
        text: body.text,
        permissionMode: body.permissionMode,
      });
      if (!outcome.ok) {
        return rejected(
          body.commandId,
          outcome.status,
          outcome.code,
          outcome.message,
          outcome.details,
        );
      }
      const session = roster.wireSession(outcome.sessionId);
      if (session === null) {
        return rejected(
          body.commandId,
          502,
          ErrorCodes.launchFailed,
          "The agent could not be started.",
          { stage: "init" },
        );
      }
      return accepted(body.commandId, { sessionId: outcome.sessionId, session });
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsSendMessage,
    schema: SessionsSendMessage,
    bodyLimit: LARGE_BODY_LIMIT_BYTES,
    async run(body) {
      const target = hostFor("sendMessage", body.commandId, body.sessionId);
      if (!target.ok) return target.outcome;
      const messageId = `msg_${ulid()}`;
      const result = await target.link.command({ t: "message", text: body.text, msgId: messageId });
      if (result.kind === "failed") return channelFailed(body.commandId);
      if (!result.ack.ok) {
        if (result.ack.code !== "not_accepting") return channelError(body.commandId);
        return rejected(
          body.commandId,
          409,
          ErrorCodes.channelBusy,
          "The session host is not accepting input.",
        );
      }
      return accepted(body.commandId, { delivery: "host", messageId });
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsInterrupt,
    schema: SessionsInterrupt,
    async run(body) {
      const target = hostFor("interrupt", body.commandId, body.sessionId);
      if (!target.ok) return target.outcome;
      // Before the command: the turn's end can follow the interrupt within milliseconds (A2).
      roster.expectInterrupt(body.sessionId);
      const result = await target.link.command({ t: "interrupt" });
      if (result.kind === "failed") return channelFailed(body.commandId);
      if (!result.ack.ok) {
        if (result.ack.code === "not_accepting") {
          return rejected(
            body.commandId,
            409,
            ErrorCodes.sessionNotWorking,
            "The session is not working.",
          );
        }
        return channelError(body.commandId);
      }
      return accepted(body.commandId, { delivery: "host", messageId: null });
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsStop,
    schema: SessionsStop,
    async run(body) {
      const target = hostFor("stop", body.commandId, body.sessionId);
      if (!target.ok) return target.outcome;
      const interrupt = body.interrupt ?? true;
      if (interrupt) roster.expectInterrupt(body.sessionId); // A2, as for `sessions.interrupt`
      const result = await target.link.command({ t: "stop", interrupt });
      if (result.kind === "failed") return channelFailed(body.commandId);
      if (!result.ack.ok) return channelError(body.commandId);
      return accepted(body.commandId, {});
    },
  });
}
