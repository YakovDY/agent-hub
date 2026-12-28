/**
 * E02, FB-72, FB-94, FB-110: a session's interrupt, stop, model or effort switch and permission mode
 * switch over its channel (the host link or the Swttch route). Refusals keep the API's status and closed-list codes.
 */
import { EffortLevel, ErrorCodes, PermissionMode } from "@agent-hub/contract";
import type { ProjectModelsPort } from "@agent-hub/core/internal/api/steer-ports";
import { hostTakesSettings } from "@agent-hub/session-host/protocol";
import { SAFE_MODEL, type SenderPort, type SendRefused } from "./ports.ts";

export type InterruptOutcome = { ok: true; delivery: "host" | "plugin" } | SendRefused;
export type StopOutcome = { ok: true } | SendRefused;

/** A switch that took: the applied values (`model` is the id the agent reports or was given). */
export type SetModelOutcome =
  | { ok: true; delivery: "host" | "plugin"; model: string | null; effort: EffortLevel | null }
  | SendRefused;

/** FB-110: a permission mode switch that took: the mode in effect. */
export type SetPermissionModeOutcome =
  | { ok: true; delivery: "host" | "plugin"; mode: string | null }
  | SendRefused;

export interface SteerDeps {
  sender: SenderPort;
  /** The hub is about to interrupt the session's host: the turn end that follows is not an error. */
  expectInterrupt: (sessionId: string) => void;
  /** The project's models (default and effort levels) and a session's working directory. */
  models: ProjectModelsPort;
  cwdOf: (sessionId: string) => string | null;
}

export function createSteer(deps: SteerDeps) {
  const { sender, expectInterrupt, models, cwdOf } = deps;
  const failed = (message: string): SendRefused => ({
    ok: false,
    status: 502,
    code: ErrorCodes.channelFailed,
    message,
  });
  const refuse = (
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ): SendRefused => ({ ok: false, status, code, message, ...(details ? { details } : {}) });
  return {
    async setModel(input: {
      sessionId: string;
      model?: string | null | undefined;
      effort?: EffortLevel | null | undefined;
    }): Promise<SetModelOutcome> {
      const bad = (message: string, details?: Record<string, unknown>) =>
        refuse(400, ErrorCodes.badRequest, message, details);
      const target = sender.channelFor("setModel", input.sessionId);
      if (!target.ok) return target;
      const cwd = cwdOf(input.sessionId);
      if (cwd === null) return refuse(404, ErrorCodes.sessionNotFound, "Unknown session.");
      if (target.channel === "plugin") {
        // The Swttch route has a `set_model` action and no effort action.
        if (input.effort !== undefined) {
          return refuse(
            422,
            ErrorCodes.unsupported,
            "The IDE plugin has no action to switch the effort.",
            { reason: "plugin_no_effort" },
          );
        }
        let model: string | undefined;
        if (input.model === null) {
          const list = await models.get(cwd, { trusted: true });
          model = list.models.find((row) => row.isDefault)?.value;
          if (model === undefined) return bad("The project's default model is not known.");
        } else if (input.model !== undefined) {
          if (!SAFE_MODEL.test(input.model)) {
            return bad("The model name has characters a model name never has.");
          }
          model = input.model;
        }
        if (model === undefined) return bad("Nothing to switch.");
        const outcome = await sender.viaPlugin(
          input.sessionId,
          target.pid,
          { action: "set_model", model },
          null,
        );
        if (!outcome.ok) return outcome;
        // The route answers only `ok`: the requested value is the applied one.
        return { ok: true, delivery: "plugin", model, effort: null };
      }
      if (!hostTakesSettings(target.link.hostVersion)) {
        return refuse(
          422,
          ErrorCodes.unsupported,
          "This session's host is too old to switch the model.",
          { reason: "host_too_old" },
        );
      }
      // `null` means the project default; the host always gets an explicit value (the SDK's own
      // reset would fall to the account default, not to the project's).
      const needsList = input.model === null || input.effort === null || input.model !== undefined;
      const list = needsList ? await models.get(cwd, { trusted: true }) : null;
      let model: string | undefined;
      if (input.model === null) {
        model = list?.models.find((row) => row.isDefault)?.value;
        if (model === undefined) return bad("The project's default model is not known.");
      } else if (input.model !== undefined) {
        if (!SAFE_MODEL.test(input.model)) {
          return bad("The model name has characters a model name never has.");
        }
        model = input.model;
      }
      let effort: EffortLevel | undefined;
      if (input.effort === null) {
        effort = list?.defaultEffort ?? undefined;
        if (effort === undefined) return bad("The project's default effort is not known.");
      } else if (input.effort !== undefined) {
        effort = input.effort;
      }
      if (model !== undefined && effort !== undefined) {
        const row = list?.models.find((item) => item.value === model);
        if (row && row.effortLevels.length > 0 && !row.effortLevels.includes(effort)) {
          return bad("The model does not offer this effort.", { effort });
        }
      }
      let appliedModel: string | null = null;
      let appliedEffort: EffortLevel | null = null;
      const send = async (frame: Parameters<typeof target.link.command>[0]) => {
        const result = await target.link.command(frame);
        if (result.kind === "failed") return failed("The session host did not answer.");
        if (!result.ack.ok) {
          if (result.ack.code === "bad_frame") return bad("The agent does not accept this value.");
          if (result.ack.code === "not_accepting") {
            return refuse(
              409,
              ErrorCodes.channelBusy,
              "The session host is not accepting commands.",
            );
          }
          return failed("The session host failed the command.");
        }
        const detail = result.ack.detail ?? {};
        if (typeof detail.model === "string") appliedModel = detail.model;
        const level = EffortLevel.safeParse(detail.effort);
        if (level.success) appliedEffort = level.data;
        return null;
      };
      if (model !== undefined) {
        const refused = await send({ t: "set_model", model });
        if (refused) return refused;
        appliedModel ??= model;
      }
      if (effort !== undefined) {
        const refused = await send({ t: "set_effort", level: effort });
        if (refused) {
          // The model frame took before the effort frame failed: say which model is applied, so
          // the core records the switch (it strips this before the API answers).
          return appliedModel === null
            ? refused
            : { ...refused, details: { ...refused.details, applied: { model: appliedModel } } };
        }
        appliedEffort ??= effort;
      }
      return { ok: true, delivery: "host", model: appliedModel, effort: appliedEffort };
    },
    async setPermissionMode(input: {
      sessionId: string;
      mode: string;
    }): Promise<SetPermissionModeOutcome> {
      const target = sender.channelFor("setPermissionMode", input.sessionId);
      if (!target.ok) return target;
      // FB-110: bypass only where the hub itself launched the session in it; never through the
      // IDE plugin. The session host refuses it too.
      if (
        input.mode === "bypassPermissions" &&
        (target.channel !== "host" || target.link.bypassAllowed !== true)
      ) {
        return refuse(
          400,
          ErrorCodes.badRequest,
          "Only a session launched without permission checks can return to that mode.",
        );
      }
      if (target.channel === "plugin") {
        const outcome = await sender.viaPlugin(
          input.sessionId,
          target.pid,
          { action: "set_permission_mode", mode: input.mode },
          null,
        );
        if (!outcome.ok) return outcome;
        // The route answers only `ok`: the requested mode is the applied one.
        return { ok: true, delivery: "plugin", mode: input.mode };
      }
      const mode = PermissionMode.safeParse(input.mode);
      if (!mode.success) return refuse(400, ErrorCodes.badRequest, "Unknown permission mode.");
      const result = await target.link.command({ t: "set_permission_mode", mode: mode.data });
      if (result.kind === "failed") return failed("The session host did not answer.");
      if (!result.ack.ok) {
        if (result.ack.code === "bad_frame") {
          return refuse(400, ErrorCodes.badRequest, "The agent does not accept this mode.");
        }
        if (result.ack.code === "not_accepting") {
          return refuse(409, ErrorCodes.channelBusy, "The session host is not accepting commands.");
        }
        return failed("The session host failed the command.");
      }
      // The agent did not confirm, or an older host names no mode: not known.
      const applied = result.ack.detail?.permissionMode;
      return {
        ok: true,
        delivery: "host",
        mode: typeof applied === "string" ? applied : null,
      };
    },
    async interrupt(input: { sessionId: string }): Promise<InterruptOutcome> {
      const target = sender.channelFor("interrupt", input.sessionId);
      if (!target.ok) return target;
      if (target.channel === "plugin") {
        const outcome = await sender.viaPlugin(
          input.sessionId,
          target.pid,
          { action: "interrupt" },
          null,
        );
        if (!outcome.ok) return outcome;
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
      return { ok: true, delivery: "host" };
    },
    async stop(input: { sessionId: string; interrupt: boolean }): Promise<StopOutcome> {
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
