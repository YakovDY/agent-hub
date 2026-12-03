/**
 * E02 story 2 commands (AD-40, AD-41): `sessions.launch`, `sessions.sendMessage`,
 * `sessions.interrupt`, `sessions.stop`; story 4 (AD-42): `sessions.continue`, whose holder
 * guard lives in the launcher; story 5: `sessions.sendMessage` and `sessions.interrupt` of a
 * plugin-held session go through the Swttch control route (`delivery: plugin`). All are
 * asynchronous and idempotent by `commandId` (`registerAsyncCommand`). Messages carry only the
 * user's text (C5); nothing here logs it.
 */
import { createHash, randomUUID } from "node:crypto";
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
import type { ControlRequest } from "../adapters/swttch/control.ts";
import type { PluginSendResult, PluginSendTarget } from "../adapters/swttch/registry.ts";
import { LARGE_BODY_LIMIT_BYTES } from "./body-limits.ts";
import { accepted, type CommandOutcome, registerAsyncCommand, rejected } from "./commands.ts";
import type { ApiContext } from "./server.ts";

/**
 * The Swttch registry adapter's send path (the only caller of the control route, C6) and its
 * rescan (after a route's 404).
 */
export interface PluginChannel {
  send(target: PluginSendTarget, request: ControlRequest): Promise<PluginSendResult>;
  rescan(): Promise<unknown>;
}

/** What the steer commands need besides the API context. */
export interface SteerContext {
  launcher: Launcher;
  links: HostLinks;
  plugin: PluginChannel;
}

export function registerSteerCommands(
  app: FastifyInstance,
  ctx: ApiContext,
  steer: SteerContext,
): void {
  const { roster } = ctx;
  const { launcher, links, plugin } = steer;
  const { answers } = ctx.metrics;
  const isAccepted = (outcome: CommandOutcome): boolean =>
    outcome.httpStatus === 200 && outcome.body.status === "accepted";
  const projectOf = (sessionId: string): string | null =>
    roster.entry(sessionId)?.record.projectId ?? null;

  /** The channel for a routed command (the host link or the plugin route), or the rejection. */
  function channelFor(
    command: RouteCommand,
    commandId: string,
    sessionId: string,
  ):
    | { ok: true; channel: "host"; link: NonNullable<ReturnType<HostLinks["get"]>> }
    | { ok: true; channel: "plugin"; pid: number | null }
    | { ok: false; outcome: CommandOutcome } {
    const entry = roster.entry(sessionId);
    if (!entry) {
      return {
        ok: false,
        outcome: rejected(commandId, 404, ErrorCodes.sessionNotFound, "Unknown session."),
      };
    }
    const decided = route(
      command,
      entry.record,
      roster.hostView(sessionId),
      roster.pluginRoute(sessionId),
    );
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
    if (decided.channel === "plugin") return { ok: true, channel: "plugin", pid: entry.record.pid };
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
    return { ok: true, channel: "host", link };
  }

  /**
   * Sends one request through the plugin route and maps the outcome (story 2.5 matrix):
   * accepted means the route took it (2xx); state keeps following hooks and the poll.
   */
  async function viaPlugin(
    commandId: string,
    sessionId: string,
    pid: number | null,
    request: ControlRequest,
    messageId: string | null,
  ): Promise<CommandOutcome> {
    const result = await plugin.send({ sessionId, pid }, request);
    if (result.ok) return accepted(commandId, { delivery: "plugin", messageId });
    switch (result.kind) {
      case "busy":
        return rejected(
          commandId,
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
          return rejected(commandId, 409, ErrorCodes.sessionNotLive, "The session is not running.");
        }
        return rejected(
          commandId,
          502,
          ErrorCodes.channelFailed,
          "The IDE plugin no longer holds this session.",
        );
      }
      case "refused":
      case "timeout":
        return rejected(
          commandId,
          502,
          ErrorCodes.channelFailed,
          "The IDE plugin's control route did not answer.",
          { reason: "plugin_route_failing" },
        );
      case "status":
        return rejected(
          commandId,
          502,
          ErrorCodes.channelFailed,
          "The IDE plugin's control route failed the command.",
        );
      case "missing":
      case "failing":
        return rejected(
          commandId,
          422,
          ErrorCodes.unsupported,
          "The IDE plugin offers no channel for this.",
          { reason: result.kind === "failing" ? "plugin_route_failing" : "plugin_route_missing" },
        );
    }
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
        });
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
        });
      }
      return accepted(body.commandId, { sessionId: outcome.sessionId, session });
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsSendMessage,
    schema: SessionsSendMessage,
    bodyLimit: LARGE_BODY_LIMIT_BYTES,
    async run(body) {
      const target = channelFor("sendMessage", body.commandId, body.sessionId);
      if (!target.ok) return target.outcome;
      const messageId = `msg_${ulid()}`;
      // AD-46: the hash is registered before the channel call (the hook can beat the return)
      // and dropped when the send fails; only accepted sends are recorded.
      const pending = answers.begin(
        body.sessionId,
        createHash("sha256").update(body.text, "utf8").digest("hex"),
      );
      const record = (channel: "host" | "plugin", sdkUuid: string | null) =>
        answers.commit(pending, {
          kind: "message",
          channel,
          sdkUuid,
          projectId: projectOf(body.sessionId),
          at: answers.now(),
        });
      try {
        if (target.channel === "plugin") {
          const messageUuid = randomUUID();
          const outcome = await viaPlugin(
            body.commandId,
            body.sessionId,
            target.pid,
            { action: "send_message", text: body.text, messageUuid },
            messageId,
          );
          if (isAccepted(outcome)) record("plugin", messageUuid);
          else answers.abort(pending);
          return outcome;
        }
        const result = await target.link.command({
          t: "message",
          text: body.text,
          msgId: messageId,
        });
        if (result.kind === "failed") {
          answers.abort(pending);
          return channelFailed(body.commandId);
        }
        if (!result.ack.ok) {
          answers.abort(pending);
          if (result.ack.code !== "not_accepting") return channelError(body.commandId);
          return rejected(
            body.commandId,
            409,
            ErrorCodes.channelBusy,
            "The session host is not accepting input.",
          );
        }
        const uuid = result.ack.detail?.uuid;
        record("host", typeof uuid === "string" ? uuid : null);
        return accepted(body.commandId, { delivery: "host", messageId });
      } catch (error) {
        answers.abort(pending);
        throw error;
      }
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsInterrupt,
    schema: SessionsInterrupt,
    async run(body) {
      const target = channelFor("interrupt", body.commandId, body.sessionId);
      if (!target.ok) return target.outcome;
      const recordInterrupt = (channel: "host" | "plugin") =>
        answers.interrupt({
          sessionId: body.sessionId,
          projectId: projectOf(body.sessionId),
          channel,
          at: answers.now(),
        });
      if (target.channel === "plugin") {
        const outcome = await viaPlugin(
          body.commandId,
          body.sessionId,
          target.pid,
          { action: "interrupt" },
          null,
        );
        if (isAccepted(outcome)) recordInterrupt("plugin");
        return outcome;
      }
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
      recordInterrupt("host");
      return accepted(body.commandId, { delivery: "host", messageId: null });
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.sessionsStop,
    schema: SessionsStop,
    async run(body) {
      const target = channelFor("stop", body.commandId, body.sessionId);
      if (!target.ok) return target.outcome;
      // The router routes `stop` to a host only.
      if (target.channel !== "host") return channelError(body.commandId);
      const interrupt = body.interrupt ?? true;
      if (interrupt) roster.expectInterrupt(body.sessionId); // A2, as for `sessions.interrupt`
      const result = await target.link.command({ t: "stop", interrupt });
      if (result.kind === "failed") return channelFailed(body.commandId);
      if (!result.ack.ok) return channelError(body.commandId);
      return accepted(body.commandId, {});
    },
  });
}
