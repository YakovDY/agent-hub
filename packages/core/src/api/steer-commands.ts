/**
 * E02 story 2 commands (AD-40, AD-41): `sessions.launch`, `sessions.sendMessage`,
 * `sessions.interrupt`, `sessions.stop`; story 4 (AD-42): `sessions.continue`, whose holder
 * guard lives in the launcher; story 5: `sessions.sendMessage` and `sessions.interrupt` of a
 * plugin-held session go through the Swttch control route (`delivery: plugin`). All are
 * asynchronous and idempotent by `commandId` (`registerAsyncCommand`). Messages carry only the
 * user's text (C5); nothing here logs it.
 */
import {
  CommandNames,
  ErrorCodes,
  SessionsContinue,
  SessionsInterrupt,
  SessionsLaunch,
  SessionsSendMessage,
  SessionsSetModel,
  SessionsSetPermissionMode,
  SessionsStop,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import type { SessionSettings } from "../domain/session-settings.ts";
import { LARGE_BODY_LIMIT_BYTES } from "./body-limits.ts";
import { accepted, type CommandOutcome, registerAsyncCommand, rejected } from "./commands.ts";
import type { ApiContext } from "./server.ts";
import { markSessionSeen } from "./session-commands.ts";
import { type ControlPort, senderControl } from "./steer-control.ts";
import type { LauncherPort, PluginChannel, SenderPort, SendOutcome } from "./steer-ports.ts";

/** What the steer commands need besides the API context. */
export interface SteerContext {
  launcher: LauncherPort;
  plugin: PluginChannel;
  /** The router-backed sender (the default control port's; the test harness). */
  sender: SenderPort;
  /**
   * The hub is about to send `interrupt` to the session's host: the turn end that follows is
   * not an error (row A2 guard). Claude's sessions own the rule; no change is emitted.
   */
  expectInterrupt(sessionId: string): void;
  /** FB-72: the per-session model and effort records. */
  settings: SessionSettings;
  /** FB-49 P6: message, interrupt and stop; default: the sender-backed port (test harness). */
  control?: ControlPort;
}

export type { PluginChannel };

/** The command answer for a send result (the pieces `sessions.sendMessage` has always given). */
export function outcomeOf(commandId: string, result: SendOutcome): CommandOutcome {
  if (result.ok) {
    return accepted(commandId, { delivery: result.delivery, messageId: result.messageId });
  }
  return rejected(commandId, result.status, result.code, result.message, result.details);
}

export function registerSteerCommands(
  app: FastifyInstance,
  ctx: ApiContext,
  steer: SteerContext,
): void {
  const { roster } = ctx;
  const { launcher, sender } = steer;
  const { answers } = ctx.metrics;
  const control: ControlPort =
    steer.control ??
    senderControl({
      launcher,
      sender,
      expectInterrupt: (sessionId) => steer.expectInterrupt(sessionId),
      models: ctx.models,
      cwdOf: (sessionId) => roster.entry(sessionId)?.record.cwd ?? null,
      recordInterrupt: (sessionId, channel, deviceId) =>
        answers.interrupt({
          sessionId,
          projectId: projectOf(sessionId),
          channel,
          at: answers.now(),
          deviceId,
        }),
    });
  const projectOf = (sessionId: string): string | null =>
    roster.entry(sessionId)?.record.projectId ?? null;
  /**
   * The answer for a launch or continue whose session the roster lacks. FB-83 R5: another
   * computer did run it, so it is never "could not be started" there.
   */
  const noSession = (
    commandId: string,
    target: { sessionId?: unknown; projectId?: unknown },
  ): CommandOutcome =>
    (ctx.machineCommands?.of(target) ?? null) === null
      ? rejected(commandId, 502, ErrorCodes.launchFailed, "The agent could not be started.", {
          stage: "init",
        })
      : rejected(
          commandId,
          502,
          ErrorCodes.unknownOutcome,
          "It is not known whether this command ran.",
        );
  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsLaunch,
    once: true,
    schema: SessionsLaunch,
    bodyLimit: LARGE_BODY_LIMIT_BYTES,
    async run(body, call) {
      const outcome = await control.launch({
        projectId: body.projectId,
        prompt: body.prompt,
        attachments: body.attachments,
        title: body.title,
        permissionMode: body.permissionMode,
        model: body.model,
        effort: body.effort,
        provider: body.provider,
        options: body.options,
        trustFolder: body.trustFolder,
        deviceId: call.deviceId,
        commandId: body.commandId,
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
        if (outcome.answer) answers.abort(outcome.answer.pending);
        return noSession(body.commandId, { projectId: body.projectId });
      }
      if (outcome.answer) {
        answers.commit(outcome.answer.pending, {
          kind: outcome.answer.kind,
          channel: "host",
          sdkUuid: outcome.answer.sdkUuid,
          projectId: outcome.answer.projectId,
          at: answers.now(),
          deviceId: call.deviceId,
        });
      }
      return accepted(body.commandId, { sessionId: outcome.sessionId, session });
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsContinue,
    once: true,
    schema: SessionsContinue,
    bodyLimit: LARGE_BODY_LIMIT_BYTES,
    async run(body, call) {
      const outcome = await control.continue({
        sessionId: body.sessionId,
        text: body.text,
        attachments: body.attachments,
        permissionMode: body.permissionMode,
        takeOver: body.takeOver,
        model: body.model,
        effort: body.effort,
        deviceId: call.deviceId,
        commandId: body.commandId,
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
        if (outcome.answer) answers.abort(outcome.answer.pending);
        return noSession(body.commandId, { sessionId: body.sessionId });
      }
      if (outcome.answer) {
        answers.commit(outcome.answer.pending, {
          kind: outcome.answer.kind,
          channel: "host",
          sdkUuid: outcome.answer.sdkUuid,
          projectId: outcome.answer.projectId,
          at: answers.now(),
          deviceId: call.deviceId,
        });
      }
      return accepted(body.commandId, { sessionId: outcome.sessionId, session });
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsSendMessage,
    once: true,
    schema: SessionsSendMessage,
    bodyLimit: LARGE_BODY_LIMIT_BYTES,
    async run(body, call) {
      const result = await control.message({
        sessionId: body.sessionId,
        text: body.text,
        attachments: body.attachments,
        origin: "user",
        deviceId: call.deviceId,
        commandId: body.commandId,
      });
      // FB-26: a message from the hub means the user has seen the session's last update.
      // Best effort: the message is already sent, so a failed write must not turn into a 500
      // (a retry with the same commandId would send it twice).
      if (result.ok) {
        try {
          markSessionSeen(ctx, body.sessionId, null).announce();
        } catch (error) {
          ctx.log.warn("mark_seen_failed", {
            code: String((error as NodeJS.ErrnoException | null)?.code ?? "unknown"),
          });
        }
      }
      return outcomeOf(body.commandId, result);
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsInterrupt,
    once: true,
    schema: SessionsInterrupt,
    async run(body, call) {
      const outcome = await control.interrupt({
        sessionId: body.sessionId,
        deviceId: call.deviceId,
        commandId: body.commandId,
      });
      if (!outcome.ok) return outcomeOf(body.commandId, outcome);
      return accepted(body.commandId, { delivery: outcome.delivery, messageId: null });
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsStop,
    once: true,
    schema: SessionsStop,
    async run(body) {
      const outcome = await control.stop({
        sessionId: body.sessionId,
        interrupt: body.interrupt ?? true,
        commandId: body.commandId,
      });
      if (!outcome.ok) return outcomeOf(body.commandId, outcome);
      return accepted(body.commandId, {});
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsSetModel,
    once: true,
    schema: SessionsSetModel,
    async run(body, call) {
      const record = roster.entry(body.sessionId)?.record;
      if (!record) {
        return rejected(body.commandId, 404, ErrorCodes.sessionNotFound, "Unknown session.");
      }
      const { settings } = steer;
      const before = settings.appliedOf(body.sessionId);
      const beforeModel = before?.model ?? roster.wireSession(body.sessionId)?.model?.value ?? null;
      const outcome = await control.setModel({
        sessionId: body.sessionId,
        model: body.model,
        effort: body.effort,
        commandId: body.commandId,
      });
      if (!outcome.ok) {
        // A host switch whose model frame took and whose effort frame failed: the model is
        // applied, so it is recorded; the rejection is the one the effort failure always was.
        const { applied, ...rest } = outcome.details ?? {};
        if (applied === undefined) return outcomeOf(body.commandId, outcome);
        const model = (applied as { model?: unknown } | null)?.model;
        if (body.model !== undefined && typeof model === "string") {
          settings.recordModel(body.sessionId, before?.model ?? null, model, call.deviceId);
          settings.hostReported(body.sessionId, { model, effort: before?.effort ?? null });
        }
        return rejected(
          body.commandId,
          outcome.status,
          outcome.code,
          outcome.message,
          Object.keys(rest).length > 0 ? rest : undefined,
        );
      }
      // FB-83 R5: the other computer keeps its own records of the switch; none are written here.
      if ((ctx.machineCommands?.of({ sessionId: body.sessionId }) ?? null) !== null) {
        // Its plugin has handed the new values over with the session.
      } else if (outcome.delivery === "plugin") {
        // The route answers only `ok`: the requested value is the applied one. The CLI's own
        // `/model` rows are the conversation's change item; this record relabels that one as
        // the hub's.
        if (outcome.model !== null) {
          settings.pluginModelSent(body.sessionId, outcome.model);
          settings.recordModel(body.sessionId, beforeModel, outcome.model, call.deviceId);
        }
      } else {
        if (body.model !== undefined && outcome.model !== null) {
          settings.recordModel(body.sessionId, before?.model ?? null, outcome.model, call.deviceId);
        }
        if (body.effort !== undefined && outcome.effort !== null) {
          const previous =
            settings.appliedOf(body.sessionId)?.effort ?? settings.chosenEffort(body.sessionId);
          // Stored so every later host start re-applies it; `null` (back to the default) clears
          // the choice while the host runs on the explicit default level.
          settings.chooseEffort(
            body.sessionId,
            body.effort === null ? null : outcome.effort,
            previous,
            call.deviceId,
            true,
          );
        }
        settings.hostReported(body.sessionId, {
          model: outcome.model ?? before?.model ?? null,
          effort: outcome.effort ?? before?.effort ?? null,
        });
      }
      const session = roster.wireSession(body.sessionId);
      if (session === null) {
        return rejected(body.commandId, 404, ErrorCodes.sessionNotFound, "Unknown session.");
      }
      return accepted(body.commandId, {
        model: session.model ?? null,
        effort: session.effort ?? null,
        session,
      });
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsSetPermissionMode,
    once: true,
    schema: SessionsSetPermissionMode,
    async run(body, call) {
      if (!roster.entry(body.sessionId)) {
        return rejected(body.commandId, 404, ErrorCodes.sessionNotFound, "Unknown session.");
      }
      const before = roster.wireSession(body.sessionId)?.permissionMode ?? null;
      const outcome = await control.setPermissionMode({
        sessionId: body.sessionId,
        mode: body.mode,
        commandId: body.commandId,
      });
      if (!outcome.ok) return outcomeOf(body.commandId, outcome);
      // FB-83 R5: the other computer records its own switches.
      const far = (ctx.machineCommands?.of({ sessionId: body.sessionId }) ?? null) !== null;
      // An unconfirmed switch records nothing: the conversation claims only what was applied.
      if (!far && outcome.mode !== null && outcome.mode !== before) {
        steer.settings.recordPermissionMode(body.sessionId, before, outcome.mode, call.deviceId);
      }
      const session = roster.wireSession(body.sessionId);
      if (session === null) {
        return rejected(body.commandId, 404, ErrorCodes.sessionNotFound, "Unknown session.");
      }
      return accepted(body.commandId, {
        permissionMode: outcome.mode,
        // Not confirmed: the roster holds what the agent said since, or nothing.
        session: outcome.mode === null ? session : { ...session, permissionMode: outcome.mode },
      });
    },
  });
}
