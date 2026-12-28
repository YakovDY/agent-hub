/**
 * Control of the other computer (FB-83 R5): the steer ops of a machine, passed on as the same
 * commands of the other hub's API v1. One rule above all: the agent there never gets a message
 * twice, and the user is never told "not delivered" when it may have been.
 *
 * - The core's `commandId` is the id of the POST there, and the body is a pure function of the
 *   op's args, so the other hub runs it at most once however often it is sent.
 * - `machine_unreachable` is said only when no byte of the command left.
 * - Once it left, only the other hub's own answer settles it. A lost answer is asked for again
 *   under the same id while there is time; after that it is `unknown_outcome`. Nothing is sent
 *   after the deadline and nothing is queued.
 * - A hub without `core-control-1` could run a repeat twice: it is sent nothing.
 *
 * No text of a command and nothing the other hub wrote goes into an error or a log.
 */
import {
  CORE_BYTES_FEATURE,
  CommandOutcomeResult,
  ErrorCodes,
  type OptionDescriptor,
  PermissionMode,
  ProjectLaunch,
  Session,
} from "@agent-hub/contract";
import { type OpArgs, type OpValue, ProviderError } from "@agent-hub/contract/provider/v2";
import { assertFilesThere } from "./bytes.ts";
import { isOnline, newCommandId, offline, REASON_OFFLINE, sendThere } from "./call.ts";
import {
  controllable,
  type ForwardHandle,
  ownSessionId,
  REASON_OUTDATED,
  remoteSessionId,
} from "./forward.ts";
import { errorCodeOf } from "./http.ts";
import type { RemoteLink } from "./link.ts";
import { tolerantParse } from "./parse.ts";
import { projectThere } from "./reads.ts";
import {
  type Body,
  createSender,
  detailsThere,
  notSent,
  type Raw,
  record,
  refusal,
  unknownOutcome,
} from "./send.ts";

/** The whole time of one command, repeats included; below the core's limits (15 s and 60 s). */
export const COMMAND_MS = 13_000;
export const LAUNCH_MS = 55_000;
/** Below the core's 3 s for `launch.describe` and 10 s for `command.outcome`. */
const DESCRIBE_MS = 2_500;
const OUTCOME_MS = 9_000;
/** The `agent` choice of a launch on a computer with several agents, and its label. */
export const AGENT_OPTION = "agent";
export const AGENT_LABEL = "machine.agent";
export const agentLabel = (provider: string) => `agent.${provider}`;

function outdated(): ProviderError {
  return refusal(422, ErrorCodes.unsupported, "The hub on that computer has to be updated.", {
    reason: REASON_OUTDATED,
  });
}

export interface Control {
  describe(args: OpArgs<"launch.describe">): Promise<OpValue<"launch.describe">>;
  message(args: OpArgs<"session.message">): Promise<OpValue<"session.message">>;
  interrupt(args: OpArgs<"session.interrupt">): Promise<OpValue<"session.interrupt">>;
  stopSession(args: OpArgs<"session.stop">): Promise<OpValue<"session.stop">>;
  setModel(args: OpArgs<"session.setModel">): Promise<OpValue<"session.setModel">>;
  setPermissionMode(
    args: OpArgs<"session.setPermissionMode">,
  ): Promise<OpValue<"session.setPermissionMode">>;
  launch(args: OpArgs<"session.launch">): Promise<OpValue<"session.launch">>;
  continue(args: OpArgs<"session.continue">): Promise<OpValue<"session.continue">>;
  outcome(args: OpArgs<"command.outcome">): Promise<OpValue<"command.outcome">>;
  removeUpload(args: OpArgs<"upload.remove">): Promise<OpValue<"upload.remove">>;
  stop(): void;
}

export function createControl(
  link: RemoteLink,
  instance: string,
  sessions: Pick<ForwardHandle, "adopt" | "present">,
): Control {
  /** The agent offered first for a root, when that computer has several. */
  const defaults = new Map<string, string>();
  const sender = createSender(link, () => (controllable(link) ? null : outdated()));
  const { send } = sender;
  const bodyOf = (commandId: string | undefined, fields: Raw): Body => ({
    // The hub's own messages (a status ask) have no id of the user's.
    commandId: commandId ?? newCommandId(),
    ...fields,
  });

  /**
   * FB-83 R6: the files of a command are uploads made there before, named by their ids. They
   * are part of the body, so of its hash too: the same id never runs with other files.
   */
  const files = (uploadIds: readonly string[] | undefined): Raw => {
    if (uploadIds === undefined || uploadIds.length === 0) return {};
    if (!link.features.includes(CORE_BYTES_FEATURE)) throw outdated();
    return { attachments: [...uploadIds] };
  };

  /** The session of an accepted command, handed to the core before the op answers. */
  const adopted = (result: Raw): string => {
    const id = sessions.adopt(result.session);
    // It ran, but it cannot be shown: never "it failed".
    if (id === null) throw unknownOutcome();
    return id;
  };

  /** The `response` of a finished command there, in this hub's ids. */
  const responseHere = (response: Raw): Raw => {
    const commandId = response.commandId;
    if (response.status !== "accepted") {
      const error = record(response.error);
      const details = detailsThere(error.details);
      return {
        commandId,
        status: "rejected",
        error: {
          code: typeof error.code === "string" ? error.code.slice(0, 64) : ErrorCodes.internal,
          message: "The other computer refused the command.",
          ...(details ? { details } : {}),
        },
      };
    }
    const { session, sessionId, ...result } = record(response.result);
    const parsed = tolerantParse(Session, session);
    const there = typeof sessionId === "string" ? sessionId : (parsed?.sessionId ?? null);
    // The session as it is now, never as this answer kept it: it may be hours old.
    if (there !== null) sessions.present(there);
    const own = there === null ? null : ownSessionId(there);
    const here = own === null ? null : `${instance}:${own}`;
    return {
      commandId,
      status: "accepted",
      result: {
        ...result,
        ...(typeof sessionId === "string" && here !== null ? { sessionId: here } : {}),
        // The core puts its own wire form of the session there: ids and projects are its own.
        ...(session !== undefined && here !== null ? { session: { sessionId: here } } : {}),
      },
    };
  };

  return {
    async describe(args) {
      if (!isOnline(link)) return { available: false, reasonCode: REASON_OFFLINE, options: [] };
      if (!controllable(link)) {
        return { available: false, reasonCode: REASON_OUTDATED, options: [] };
      }
      const projectId = projectThere(link, args.projectRoot);
      if (projectId === null) return { available: false, options: [] };
      const response = await sendThere(
        link,
        `/api/v1/projects/${encodeURIComponent(projectId)}/launch`,
        { timeoutMs: DESCRIBE_MS, urgent: true },
      );
      if (response.status !== 200) throw new ProviderError("internal", "bad_answer");
      const parsed = tolerantParse(ProjectLaunch, response.body);
      if (parsed === null) throw new ProviderError("internal", "bad_answer");
      const open = parsed.providers.filter((one) => one.available);
      const [first, second] = open;
      defaults.delete(args.projectRoot);
      if (first === undefined) {
        const why = parsed.providers[0]?.reasonCode;
        return { available: false, ...(why ? { reasonCode: why } : {}), options: [] };
      }
      let options: OptionDescriptor[] = first.options;
      if (second !== undefined) {
        defaults.set(args.projectRoot, first.provider);
        options = [
          {
            id: AGENT_OPTION,
            kind: "choice",
            labelCode: AGENT_LABEL,
            choices: open.map((one) => ({
              value: one.provider,
              labelCode: agentLabel(one.provider),
            })),
            default: first.provider,
          },
          // Named by their agent, so only the chosen one's are shown.
          ...open.flatMap((one) =>
            one.options.flatMap((option) => {
              const id = `${one.provider}.${option.id}`;
              return id.length > 64 ? [] : [{ ...option, id }];
            }),
          ),
        ];
      }
      return {
        available: true,
        options,
        ...(first.warningCode ? { warningCode: first.warningCode } : {}),
        // Trust is that computer's to know; it refuses a launch without the answer.
        folderTrust: open.some((one) => one.trustRequired === true) ? "ask" : "trusted",
      };
    },

    async message(args) {
      const result = await send(
        "sessions.sendMessage",
        bodyOf(args.commandId, {
          sessionId: remoteSessionId(args.sessionId),
          text: args.text,
          ...files(args.uploadIds),
        }),
        COMMAND_MS,
      );
      return {
        delivery: result.delivery === "plugin" ? "plugin" : "host",
        messageId: typeof result.messageId === "string" ? result.messageId : null,
        // FB-120: the id its items carry there, and so here; an older hub sends none.
        ...(typeof result.agentMessageId === "string" &&
        result.agentMessageId.length > 0 &&
        result.agentMessageId.length <= 200
          ? { agentMessageId: result.agentMessageId }
          : {}),
      };
    },

    async interrupt(args) {
      const result = await send(
        "sessions.interrupt",
        bodyOf(args.commandId, { sessionId: remoteSessionId(args.sessionId) }),
        COMMAND_MS,
      );
      return { delivery: result.delivery === "plugin" ? "plugin" : "host" };
    },

    async stopSession(args) {
      await send(
        "sessions.stop",
        bodyOf(args.commandId, {
          sessionId: remoteSessionId(args.sessionId),
          interrupt: args.interrupt,
        }),
        COMMAND_MS,
      );
      return {};
    },

    async setModel(args) {
      const result = await send(
        "sessions.setModel",
        bodyOf(args.commandId, {
          sessionId: remoteSessionId(args.sessionId),
          ...(args.model !== undefined ? { model: args.model } : {}),
          ...(args.effort !== undefined ? { effort: args.effort } : {}),
        }),
        COMMAND_MS,
      );
      // The switch took; a session that cannot be read follows with its event.
      sessions.adopt(result.session);
      const model = tolerantParse(Session.shape.model.unwrap(), result.model);
      const effort = tolerantParse(Session.shape.effort.unwrap(), result.effort);
      return { model: model ?? null, effort: effort ?? null };
    },

    async setPermissionMode(args) {
      let result: Raw;
      try {
        result = await send(
          "sessions.setPermissionMode",
          bodyOf(args.commandId, {
            sessionId: remoteSessionId(args.sessionId),
            mode: args.mode,
          }),
          COMMAND_MS,
        );
      } catch (error) {
        // A hub from before FB-110 has no such command.
        const details = error instanceof ProviderError ? error.details : undefined;
        if (details?.status === 404 && details.code === ErrorCodes.notFound) throw outdated();
        throw error;
      }
      sessions.adopt(result.session);
      const mode = result.permissionMode;
      return { mode: typeof mode === "string" ? mode.slice(0, 64) : null };
    },

    async launch(args) {
      const projectId = projectThere(link, args.projectRoot);
      if (projectId === null) {
        throw isOnline(link)
          ? refusal(404, ErrorCodes.projectNotFound, "Unknown project.")
          : notSent();
      }
      const { [AGENT_OPTION]: named, ...rest } = args.options;
      const agent = named ?? defaults.get(args.projectRoot);
      const options = Object.fromEntries(
        Object.entries(rest).flatMap(([id, value]) => {
          if (agent === undefined || !id.includes(".")) return [[id, value]];
          return id.startsWith(`${agent}.`) ? [[id.slice(agent.length + 1), value]] : [];
        }),
      );
      const result = await send(
        "sessions.launch",
        bodyOf(args.commandId, {
          projectId,
          prompt: args.prompt,
          ...files(args.uploadIds),
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.model !== undefined ? { model: args.model } : {}),
          ...(args.effort !== undefined ? { effort: args.effort } : {}),
          ...(agent !== undefined ? { provider: agent } : {}),
          options,
          ...(args.trustFolder !== undefined ? { trustFolder: args.trustFolder } : {}),
        }),
        LAUNCH_MS,
      );
      return { sessionId: adopted(result) };
    },

    async continue(args) {
      // The other hub's `sessions.continue` reads `permissionMode`, not `options`.
      const mode = PermissionMode.safeParse(args.options.permissions);
      const result = await send(
        "sessions.continue",
        bodyOf(args.commandId, {
          sessionId: remoteSessionId(args.sessionId),
          text: args.text,
          ...files(args.uploadIds),
          ...(mode.success ? { permissionMode: mode.data } : {}),
          ...(args.model !== undefined ? { model: args.model } : {}),
          ...(args.effort !== undefined ? { effort: args.effort } : {}),
          ...(args.takeOver !== undefined ? { takeOver: args.takeOver } : {}),
        }),
        LAUNCH_MS,
      );
      return { sessionId: adopted(result) };
    },

    async removeUpload(args) {
      assertFilesThere(link);
      if (!isOnline(link)) throw notSent();
      const response = await sendThere(
        link,
        `/api/v1/uploads/${encodeURIComponent(args.uploadId)}`,
        { method: "DELETE", timeoutMs: OUTCOME_MS },
      );
      if (response.status === 204) return {};
      const code = errorCodeOf(response);
      if (code === ErrorCodes.uploadNotFound) {
        throw refusal(404, code, "Unknown upload.");
      }
      if (code === ErrorCodes.uploadSent) {
        throw refusal(409, code, "The upload was already sent.");
      }
      if (code === ErrorCodes.rateLimited) {
        throw refusal(429, code, "Too many requests; try again later.");
      }
      throw new ProviderError("internal", "bad_answer");
    },

    async outcome(args) {
      // The pairing is over: that computer will not answer for this command again.
      if (link.status.link === "unpaired") return { state: "unknown" };
      if (!isOnline(link)) throw offline();
      // Such a hub keeps no record of what it started.
      if (!controllable(link)) return { state: "unknown" };
      const response = await sendThere(link, "/api/v1/command-outcomes", {
        method: "POST",
        body: { commandId: args.commandId },
        timeoutMs: OUTCOME_MS,
        urgent: true,
      });
      // Asked by another pairing than the one that sent it: it cannot be told.
      // (A 404 without that hub's code is a tunnel's, and says nothing.)
      if (response.status === 404 && errorCodeOf(response) === ErrorCodes.notFound) {
        return { state: "unknown" };
      }
      if (response.status !== 200) throw new ProviderError("internal", "bad_answer");
      const parsed = CommandOutcomeResult.safeParse(response.body);
      if (!parsed.success) throw new ProviderError("internal", "bad_answer");
      const found = parsed.data;
      if (found.state !== "done") return found;
      const code = record(found.response.error).code;
      if (code === ErrorCodes.unknownOutcome) return { state: "unknown" };
      return { ...found, response: responseHere(found.response) };
    },

    stop() {
      sender.stop();
      defaults.clear();
    },
  };
}
