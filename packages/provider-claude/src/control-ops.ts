/**
 * FB-49 P6: the Claude plugin's control operations (AD-99): `session.message`,
 * `session.interrupt` and `session.stop`. They run the router-backed sender and the host links
 * that always did this work; what moved is the caller, the core now reaches them through the
 * `ProviderGateway`. A refusal travels as `ProviderError("refused")` carrying the API's own
 * status, code and message (the core validates them), so the HTTP answers stay byte-identical.
 * The text of a message is never logged (AD-18).
 */

import { ErrorCodes, type OptionDescriptor, PermissionMode } from "@agent-hub/contract";
import { type OpArgs, type OpValue, ProviderError } from "@agent-hub/contract/provider/v2";
import { type ControlPort, senderControl } from "@agent-hub/core/internal/api/steer-control";
import type {
  LauncherPort,
  LaunchOutcome,
  ProjectModelsPort,
  SenderPort,
  SendRefused,
} from "@agent-hub/core/internal/api/steer-ports";
import type { AnswerLedger } from "@agent-hub/core/internal/domain/metrics/answers";
import type { ClaudeAccount } from "./account.ts";

/** What the control ops need; built by `createClaudePhases` once `prepare` has built the parts. */
export interface ControlSide {
  sender: SenderPort;
  /** The hub is about to interrupt the session's host: the turn end that follows is not an error. */
  expectInterrupt: (sessionId: string) => void;
  projectOf: (sessionId: string) => string | null;
  /** The project's models, for `null` = default and the effort check. */
  models: ProjectModelsPort;
  /** A session's recorded working directory. */
  cwdOf: (sessionId: string) => string | null;
  /** FB-110: a switch took: the session shows the mode at once. */
  modeApplied: (sessionId: string, mode: string | null) => void;
  launcher: LauncherPort;
  /** The registered project whose root is `root`. */
  projectIdOf: (root: string) => string | null;
  /** The core's roster holds the session (a launched session that never appeared is a failure). */
  rosterHas: (sessionId: string) => boolean;
  /** `claudeBin` can be started. */
  claudeUsable: () => boolean;
  answers: Pick<AnswerLedger, "interrupt" | "now" | "commit" | "abort">;
}

export interface ControlOps {
  "session.message": (args: OpArgs<"session.message">) => Promise<OpValue<"session.message">>;
  "session.interrupt": (args: OpArgs<"session.interrupt">) => Promise<OpValue<"session.interrupt">>;
  "session.stop": (args: OpArgs<"session.stop">) => Promise<OpValue<"session.stop">>;
  "session.setModel": (args: OpArgs<"session.setModel">) => Promise<OpValue<"session.setModel">>;
  "session.setPermissionMode": (
    args: OpArgs<"session.setPermissionMode">,
  ) => Promise<OpValue<"session.setPermissionMode">>;
  "session.launch": (args: OpArgs<"session.launch">) => Promise<OpValue<"session.launch">>;
  "session.continue": (args: OpArgs<"session.continue">) => Promise<OpValue<"session.continue">>;
  "launch.describe": (args: OpArgs<"launch.describe">) => Promise<OpValue<"launch.describe">>;
}

/** The launch option the Claude plugin offers (the permission mode; texts live in `texts.ts`, the manifest catalogue). */
export const PERMISSIONS_OPTION: OptionDescriptor = {
  id: "permissions",
  kind: "choice",
  labelCode: "option.permissions",
  choices: [
    {
      value: "default",
      labelCode: "option.permissions.ask",
      helpCode: "option.permissions.ask.help",
    },
    {
      value: "acceptEdits",
      labelCode: "option.permissions.accept_edits",
      helpCode: "option.permissions.accept_edits.help",
    },
    {
      value: "plan",
      labelCode: "option.permissions.plan",
      helpCode: "option.permissions.plan.help",
    },
    {
      value: "auto",
      labelCode: "option.permissions.auto",
      helpCode: "option.permissions.auto.help",
    },
  ],
  default: null,
};

/** A refusal in the API's shape as the protocol's `refused` result. */
export function refusal(refused: Omit<SendRefused, "ok">): ProviderError {
  const { status, code, message, details } = refused;
  return new ProviderError("refused", message, {
    details: { status, code, message, ...(details ? { details } : {}) },
  });
}

export function createControlOps(
  side: () => ControlSide | null,
  // FB-95: the sign-in and trust answers of `launch.describe`; absent in tests that need none.
  extras: {
    account?: Pick<ClaudeAccount, "isSignedOut">;
    folderTrust?: (root: string) => "trusted" | "ask";
  } = {},
): ControlOps {
  /** The sender-backed port of the parts `prepare` built (the logic lives with the core's ports). */
  const portOf = (): ControlPort => {
    const built = side();
    if (built === null) throw new ProviderError("not_live", "The Claude provider is not ready.");
    const { sender, answers, expectInterrupt, projectOf, models, cwdOf } = built;
    return senderControl({
      sender,
      expectInterrupt,
      recordInterrupt: (sessionId, channel, deviceId) =>
        answers.interrupt({
          sessionId,
          projectId: projectOf(sessionId),
          channel,
          at: answers.now(),
          deviceId,
        }),
      models,
      cwdOf,
    });
  };
  /** What the launch options mean for Claude: the permission mode (`permissionMode` is an alias). */
  const permissionOf = (options: Record<string, string>) => {
    const raw = options.permissions ?? options.permissionMode;
    if (raw === undefined) return undefined;
    const parsed = PermissionMode.safeParse(raw);
    if (!parsed.success) {
      throw refusal({
        status: 400,
        code: ErrorCodes.badRequest,
        message: "Unknown permission mode.",
      });
    }
    return parsed.data;
  };
  /** Settles the answer entry of an accepted launch or continue; refuses when no session came up. */
  const settle = (outcome: LaunchOutcome, deviceId: string | null | undefined): string => {
    const built = side();
    if (!outcome.ok) throw refusal(outcome);
    if (built !== null && !built.rosterHas(outcome.sessionId)) {
      if (outcome.answer) built.answers.abort(outcome.answer.pending);
      throw refusal({
        status: 502,
        code: ErrorCodes.launchFailed,
        message: "The agent could not be started.",
        details: { stage: "init" },
      });
    }
    if (outcome.answer && built !== null) {
      built.answers.commit(outcome.answer.pending, {
        kind: outcome.answer.kind,
        channel: "host",
        sdkUuid: outcome.answer.sdkUuid,
        projectId: outcome.answer.projectId,
        at: built.answers.now(),
        deviceId: deviceId ?? null,
      });
    }
    return outcome.sessionId;
  };
  const ready = (): ControlSide => {
    const built = side();
    if (built === null) throw new ProviderError("not_live", "The Claude provider is not ready.");
    return built;
  };
  return {
    async "launch.describe"(args) {
      const built = ready();
      if (!built.claudeUsable()) {
        return { available: false, reasonCode: "claude_bin_missing", options: [] };
      }
      const signedOut = (await extras.account?.isSignedOut()) === true;
      return {
        available: true,
        options: [PERMISSIONS_OPTION],
        ...(signedOut ? { warningCode: "signed_out" } : {}),
        ...(extras.folderTrust ? { folderTrust: extras.folderTrust(args.projectRoot) } : {}),
      };
    },
    async "session.launch"(args) {
      const built = ready();
      const projectId = built.projectIdOf(args.projectRoot);
      if (projectId === null) {
        throw refusal({
          status: 404,
          code: ErrorCodes.projectNotFound,
          message: "Unknown project.",
        });
      }
      const outcome = await built.launcher.launch({
        projectId,
        prompt: args.prompt,
        attachments: args.attachments.map((file) => file.uploadId),
        title: args.title,
        permissionMode: permissionOf(args.options),
        model: args.model,
        effort: args.effort,
      });
      return { sessionId: settle(outcome, args.deviceId) };
    },
    async "session.continue"(args) {
      const built = ready();
      const outcome = await built.launcher.continue({
        sessionId: args.sessionId,
        text: args.text,
        attachments: args.attachments.map((file) => file.uploadId),
        permissionMode: permissionOf(args.options),
        takeOver: args.takeOver,
        at: args.at,
        model: args.model,
        effort: args.effort,
        deviceId: args.deviceId ?? null,
      });
      return { sessionId: settle(outcome, args.deviceId) };
    },
    async "session.message"(args) {
      const result = await portOf().message({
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
      const result = await portOf().interrupt({
        sessionId: args.sessionId,
        deviceId: args.deviceId ?? null,
      });
      if (!result.ok) throw refusal(result);
      return { delivery: result.delivery };
    },
    async "session.stop"(args) {
      const result = await portOf().stop({ sessionId: args.sessionId, interrupt: args.interrupt });
      if (!result.ok) throw refusal(result);
      return {};
    },
    async "session.setModel"(args) {
      const result = await portOf().setModel({
        sessionId: args.sessionId,
        model: args.model,
        effort: args.effort,
      });
      if (!result.ok) throw refusal(result);
      return {
        model: result.model === null ? null : { value: result.model, displayName: result.model },
        effort: result.effort,
        delivery: result.delivery,
      };
    },
    async "session.setPermissionMode"(args) {
      const built = ready();
      const result = await portOf().setPermissionMode({
        sessionId: args.sessionId,
        mode: args.mode,
      });
      if (!result.ok) throw refusal(result);
      // A host's answer is applied by its link, in the order of its frames.
      if (result.delivery === "plugin") built.modeApplied(args.sessionId, result.mode);
      return { mode: result.mode, delivery: result.delivery };
    },
  };
}
