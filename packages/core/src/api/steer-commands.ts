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
  EffortLevel,
  ErrorCodes,
  SessionsContinue,
  SessionsInterrupt,
  SessionsLaunch,
  SessionsSendMessage,
  SessionsSetModel,
  SessionsStop,
} from "@agent-hub/contract";
import { hostTakesSettings } from "@agent-hub/contract/host";
import type { FastifyInstance } from "fastify";
import type { SessionSettings } from "../domain/session-settings.ts";
import { type Launcher, SAFE_MODEL } from "../providers/claude/control/launcher.ts";
import type {
  MessageSender,
  PluginChannel,
  SendOutcome,
} from "../providers/claude/control/message-sender.ts";
import type { HostLinks } from "../providers/claude/host-link/link.ts";
import { LARGE_BODY_LIMIT_BYTES } from "./body-limits.ts";
import { accepted, type CommandOutcome, registerAsyncCommand, rejected } from "./commands.ts";
import type { ApiContext } from "./server.ts";
import { markSessionSeen } from "./session-commands.ts";

/** What the steer commands need besides the API context. */
export interface SteerContext {
  launcher: Launcher;
  links: HostLinks;
  plugin: PluginChannel;
  /** The router-backed sender (also used by the watchdog's status ask). */
  sender: MessageSender;
  /**
   * The hub is about to send `interrupt` to the session's host: the turn end that follows is
   * not an error (row A2 guard). Claude's sessions own the rule; no change is emitted.
   */
  expectInterrupt(sessionId: string): void;
  /** FB-72: the per-session model and effort records. */
  settings: SessionSettings;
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
  const projectOf = (sessionId: string): string | null =>
    roster.entry(sessionId)?.record.projectId ?? null;
  const channelFailed = (commandId: string) =>
    rejected(commandId, 502, ErrorCodes.channelFailed, "The session host did not answer.");

  /** A host ack with a failure code other than `not_accepting` (e.g. `sdk_error`). */
  const channelError = (commandId: string) =>
    rejected(commandId, 502, ErrorCodes.channelFailed, "The session host failed the command.");

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsLaunch,
    schema: SessionsLaunch,
    bodyLimit: LARGE_BODY_LIMIT_BYTES,
    async run(body, call) {
      const outcome = await launcher.launch({
        projectId: body.projectId,
        prompt: body.prompt,
        attachments: body.attachments,
        title: body.title,
        permissionMode: body.permissionMode,
        model: body.model,
        effort: body.effort,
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
    schema: SessionsContinue,
    bodyLimit: LARGE_BODY_LIMIT_BYTES,
    async run(body, call) {
      const outcome = await launcher.continue({
        sessionId: body.sessionId,
        text: body.text,
        attachments: body.attachments,
        permissionMode: body.permissionMode,
        takeOver: body.takeOver,
        model: body.model,
        effort: body.effort,
        deviceId: call.deviceId,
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
        return rejected(
          body.commandId,
          502,
          ErrorCodes.launchFailed,
          "The agent could not be started.",
          { stage: "init" },
        );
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
    schema: SessionsSendMessage,
    bodyLimit: LARGE_BODY_LIMIT_BYTES,
    async run(body, call) {
      const result = await sender.send({
        sessionId: body.sessionId,
        text: body.text,
        attachments: body.attachments,
        origin: "user",
        deviceId: call.deviceId,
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
    schema: SessionsInterrupt,
    async run(body, call) {
      const target = sender.channelFor("interrupt", body.sessionId);
      if (!target.ok) return outcomeOf(body.commandId, target);
      const recordInterrupt = (channel: "host" | "plugin") =>
        answers.interrupt({
          sessionId: body.sessionId,
          projectId: projectOf(body.sessionId),
          channel,
          at: answers.now(),
          deviceId: call.deviceId,
        });
      if (target.channel === "plugin") {
        const outcome = await sender.viaPlugin(
          body.sessionId,
          target.pid,
          { action: "interrupt" },
          null,
        );
        if (outcome.ok) recordInterrupt("plugin");
        return outcomeOf(body.commandId, outcome);
      }
      // Before the command: the turn's end can follow the interrupt within milliseconds (A2).
      steer.expectInterrupt(body.sessionId);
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
      recordInterrupt("host");
      return accepted(body.commandId, { delivery: "host", messageId: null });
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsStop,
    schema: SessionsStop,
    async run(body) {
      const target = sender.channelFor("stop", body.sessionId);
      if (!target.ok) return outcomeOf(body.commandId, target);
      // The router routes `stop` to a host only.
      if (target.channel !== "host") return channelError(body.commandId);
      const interrupt = body.interrupt ?? true;
      if (interrupt) steer.expectInterrupt(body.sessionId); // A2, as for `sessions.interrupt`
      const result = await target.link.command({ t: "stop", interrupt });
      if (result.kind === "failed") return channelFailed(body.commandId);
      if (!result.ack.ok) return channelError(body.commandId);
      return accepted(body.commandId, {});
    },
  });

  /**
   * FB-72: the model switch of a plugin-held session, through the Swttch `set_model` action. The
   * route has no effort action, so a request with `effort` is refused whole.
   */
  async function setPluginModel(
    body: SessionsSetModel,
    call: { deviceId: string | null },
    pid: number | null,
  ): Promise<CommandOutcome> {
    const record = roster.entry(body.sessionId)?.record;
    if (!record) {
      return rejected(body.commandId, 404, ErrorCodes.sessionNotFound, "Unknown session.");
    }
    if (body.effort !== undefined) {
      return rejected(
        body.commandId,
        422,
        ErrorCodes.unsupported,
        "The IDE plugin has no action to switch the effort.",
        { reason: "plugin_no_effort" },
      );
    }
    const bad = (message: string) => rejected(body.commandId, 400, ErrorCodes.badRequest, message);
    let model: string | undefined;
    if (body.model === null) {
      const list = await ctx.models.get(record.cwd);
      model = list.models.find((row) => row.isDefault)?.value;
      if (model === undefined) return bad("The project's default model is not known.");
    } else if (body.model !== undefined) {
      if (!SAFE_MODEL.test(body.model)) {
        return bad("The model name has characters a model name never has.");
      }
      model = body.model;
    }
    if (model === undefined) return bad("Nothing to switch.");
    const { settings } = steer;
    const before =
      settings.appliedOf(body.sessionId)?.model ??
      roster.wireSession(body.sessionId)?.model?.value ??
      null;
    const outcome = await sender.viaPlugin(
      body.sessionId,
      pid,
      { action: "set_model", model },
      null,
    );
    if (!outcome.ok) return outcomeOf(body.commandId, outcome);
    // The route answers only `ok`: the requested value is the applied one. The CLI's own `/model`
    // rows are the conversation's change item; this record relabels that one as the hub's.
    settings.pluginModelSent(body.sessionId, model);
    settings.recordModel(body.sessionId, before, model, call.deviceId);
    const session = roster.wireSession(body.sessionId);
    if (session === null) {
      return rejected(body.commandId, 404, ErrorCodes.sessionNotFound, "Unknown session.");
    }
    return accepted(body.commandId, {
      model: session.model ?? null,
      effort: session.effort ?? null,
      session,
    });
  }

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsSetModel,
    schema: SessionsSetModel,
    async run(body, call) {
      const bad = (message: string, details?: Record<string, unknown>) =>
        rejected(body.commandId, 400, ErrorCodes.badRequest, message, details);
      const target = sender.channelFor("setModel", body.sessionId);
      if (!target.ok) return outcomeOf(body.commandId, target);
      if (target.channel === "plugin") return setPluginModel(body, call, target.pid);
      if (!hostTakesSettings(target.link.hostVersion)) {
        return rejected(
          body.commandId,
          422,
          ErrorCodes.unsupported,
          "This session's host is too old to switch the model.",
          { reason: "host_too_old" },
        );
      }
      const record = roster.entry(body.sessionId)?.record;
      if (!record) {
        return rejected(body.commandId, 404, ErrorCodes.sessionNotFound, "Unknown session.");
      }
      const { settings } = steer;
      const before = settings.appliedOf(body.sessionId);

      // `null` means the project default; the host always gets an explicit value (the SDK's own
      // reset would fall to the account default, not to the project's).
      const needsList = body.model === null || body.effort === null || body.model !== undefined;
      const list = needsList ? await ctx.models.get(record.cwd) : null;
      let model: string | undefined;
      if (body.model === null) {
        model = list?.models.find((row) => row.isDefault)?.value;
        if (model === undefined) return bad("The project's default model is not known.");
      } else if (body.model !== undefined) {
        if (!SAFE_MODEL.test(body.model)) {
          return bad("The model name has characters a model name never has.");
        }
        model = body.model;
      }
      let effort: EffortLevel | undefined;
      if (body.effort === null) {
        effort = list?.defaultEffort ?? undefined;
        if (effort === undefined) return bad("The project's default effort is not known.");
      } else if (body.effort !== undefined) {
        effort = body.effort;
      }
      if (model !== undefined && effort !== undefined) {
        const row = list?.models.find((item) => item.value === model);
        if (row && row.effortLevels.length > 0 && !row.effortLevels.includes(effort)) {
          return bad("The model does not offer this effort.", { effort });
        }
      }

      let applied = before;
      const send = async (frame: Parameters<typeof target.link.command>[0]) => {
        const result = await target.link.command(frame);
        if (result.kind === "failed") return channelFailed(body.commandId);
        if (!result.ack.ok) {
          if (result.ack.code === "bad_frame") return bad("The agent does not accept this value.");
          if (result.ack.code === "not_accepting") {
            return rejected(
              body.commandId,
              409,
              ErrorCodes.channelBusy,
              "The session host is not accepting commands.",
            );
          }
          return channelError(body.commandId);
        }
        const detail = result.ack.detail ?? {};
        applied = {
          model: typeof detail.model === "string" ? detail.model : (applied?.model ?? null),
          effort: EffortLevel.safeParse(detail.effort).success
            ? (detail.effort as EffortLevel)
            : (applied?.effort ?? null),
        };
        return null;
      };

      if (model !== undefined) {
        const failed = await send({ t: "set_model", model });
        if (failed) return failed;
        settings.recordModel(
          body.sessionId,
          before?.model ?? null,
          applied?.model ?? model,
          call.deviceId,
        );
      }
      if (effort !== undefined) {
        const previous =
          settings.appliedOf(body.sessionId)?.effort ?? settings.chosenEffort(body.sessionId);
        const failed = await send({ t: "set_effort", level: effort });
        if (failed) return failed;
        // Stored so every later host start re-applies it; `null` (back to the default) clears
        // the choice while the host runs on the explicit default level.
        settings.chooseEffort(
          body.sessionId,
          body.effort === null ? null : effort,
          previous,
          call.deviceId,
          true,
        );
      }
      if (applied) settings.hostReported(body.sessionId, applied);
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
}
