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
  CommandOutcomeResult,
  ErrorCodes,
  type OptionDescriptor,
  PermissionMode,
  ProjectLaunch,
  Session,
} from "@agent-hub/contract";
import { type OpArgs, type OpValue, ProviderError } from "@agent-hub/contract/provider/v2";
import { isOnline, newCommandId, offline, REASON_OFFLINE, sendThere } from "./call.ts";
import {
  controllable,
  type ForwardHandle,
  ownSessionId,
  REASON_OUTDATED,
  remoteSessionId,
} from "./forward.ts";
import { errorCodeOf, type HttpResponse, LinkError } from "./http.ts";
import type { RemoteLink } from "./link.ts";
import { tolerantParse } from "./parse.ts";
import { projectThere } from "./reads.ts";

/** The whole time of one command, repeats included; below the core's limits (15 s and 60 s). */
export const COMMAND_MS = 13_000;
export const LAUNCH_MS = 55_000;
/** Below the core's 3 s for `launch.describe` and 10 s for `command.outcome`. */
const DESCRIBE_MS = 2_500;
const OUTCOME_MS = 9_000;
/** The waits before a repeat while the link says it is up. */
export const RETRY_MS: readonly number[] = [250, 500, 1000, 2000];

/** The `agent` choice of a launch on a computer with several agents, and its label. */
export const AGENT_OPTION = "agent";
export const AGENT_LABEL = "machine.agent";
export const agentLabel = (provider: string) => `agent.${provider}`;

/** Answers that say the request was turned away before the command was looked up. */
const BEFORE_THE_COMMAND = new Set([401, 403, 421, 429]);

type Body = Record<string, unknown> & { commandId: string };
type Raw = Record<string, unknown>;

const record = (value: unknown): Raw =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : {};

/** An API refusal as the core takes it from a plugin. */
function refusal(status: number, code: string, message: string, details?: Raw): ProviderError {
  return new ProviderError("refused", code, {
    details: { status, code, message, ...(details ? { details } : {}) },
  });
}

export function unknownOutcome(): ProviderError {
  return refusal(502, ErrorCodes.unknownOutcome, "It is not known whether this command ran.");
}

export function notSent(): ProviderError {
  return refusal(502, ErrorCodes.machineUnreachable, "The other computer cannot be reached.", {
    reason: REASON_OFFLINE,
  });
}

function outdated(): ProviderError {
  return refusal(422, ErrorCodes.unsupported, "The hub on that computer has to be updated.", {
    reason: REASON_OUTDATED,
  });
}

/** Of the other hub's error details, only these codes pass. */
function detailsThere(value: unknown): Raw | undefined {
  const details = record(value);
  const kept = Object.fromEntries(
    ["reason", "stage", "holder"].flatMap((name) => {
      const one = details[name];
      return typeof one === "string" ? [[name, one.slice(0, 64)]] : [];
    }),
  );
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** Null: not the hub's own words (a tunnel's page, say). */
function errorThere(response: HttpResponse): { code: string; details?: Raw } | null {
  const error = record(record(response.body).error);
  if (typeof error.code !== "string") return null;
  const details = detailsThere(error.details);
  return { code: errorCodeOf(response), ...(details ? { details } : {}) };
}

export interface Control {
  describe(args: OpArgs<"launch.describe">): Promise<OpValue<"launch.describe">>;
  message(args: OpArgs<"session.message">): Promise<OpValue<"session.message">>;
  interrupt(args: OpArgs<"session.interrupt">): Promise<OpValue<"session.interrupt">>;
  stopSession(args: OpArgs<"session.stop">): Promise<OpValue<"session.stop">>;
  setModel(args: OpArgs<"session.setModel">): Promise<OpValue<"session.setModel">>;
  launch(args: OpArgs<"session.launch">): Promise<OpValue<"session.launch">>;
  continue(args: OpArgs<"session.continue">): Promise<OpValue<"session.continue">>;
  outcome(args: OpArgs<"command.outcome">): Promise<OpValue<"command.outcome">>;
  stop(): void;
}

export function createControl(
  link: RemoteLink,
  instance: string,
  sessions: Pick<ForwardHandle, "adopt" | "present">,
): Control {
  /** The agent offered first for a root, when that computer has several. */
  const defaults = new Map<string, string>();
  const waits = new Set<() => void>();
  let stopped = false;

  /** Resolves after `ms`, or at once when the link's status changes and `onStatus` is set. */
  const pause = (ms: number, onStatus: boolean): Promise<void> =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        unlisten?.();
        waits.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      const unlisten = onStatus ? link.onStatus(done) : null;
      waits.add(done);
    });

  /**
   * One attempt: the other hub's response, or null when none came. It is given up when its time
   * is over, whatever holds it (also a sign-in), and when the link was lost and is back: the old
   * connection may hang until the deadline, and the same id can be asked for again. An attempt
   * given up sends nothing any more.
   */
  const attemptOnce = (
    name: string,
    body: Body,
    timeoutMs: number,
    onSend: () => void,
  ): Promise<HttpResponse | null> =>
    new Promise((resolve, reject) => {
      let open = true;
      let broken = false;
      const close = (): boolean => {
        if (!open) return false;
        open = false;
        clearTimeout(timer);
        unlisten();
        return true;
      };
      const end = (response: HttpResponse | null) => {
        if (close()) resolve(response);
      };
      const timer = setTimeout(() => end(null), timeoutMs);
      const unlisten = link.onStatus((status) => {
        if (status.link !== "online") broken = true;
        else if (broken) end(null);
      });
      link
        .request(`/api/v1/commands/${name}`, {
          method: "POST",
          body,
          urgent: true,
          timeoutMs,
          onSend: () => {
            if (!open) throw new LinkError("timeout");
            onSend();
          },
        })
        .then(end, (error: unknown) => {
          if (error instanceof LinkError) end(null);
          else if (close()) reject(error);
        });
    });

  /** The other hub's 200 answer to the command, or the refusal to throw. */
  async function send(name: string, body: Body, ms: number): Promise<Raw> {
    if (!isOnline(link)) throw notSent();
    if (!controllable(link)) throw outdated();
    const deadline = Date.now() + ms;
    /** Whether any byte of it left: after that "not delivered" is never said. */
    let sent = false;
    /** Whether an attempt left and no answer of the hub came back. */
    let lost = false;
    for (let attempt = 0; ; attempt += 1) {
      const left = deadline - Date.now();
      const { link: state } = link.status;
      // The pairing or the versions are gone: there is nothing to wait for.
      const over = stopped || (state !== "online" && state !== "connecting" && state !== "offline");
      if (left <= 0 || over || (state === "online" && !controllable(link))) {
        throw sent ? unknownOutcome() : notSent();
      }
      if (state !== "online") {
        if (!sent) throw notSent();
        await pause(left, true);
        continue;
      }
      let leaving = false;
      let response: HttpResponse | null;
      try {
        response = await attemptOnce(name, body, left, () => {
          sent = true;
          leaving = true;
        });
      } catch {
        throw unknownOutcome();
      }
      if (response !== null) {
        const answer = record(response.body);
        if (response.status === 200 && answer.status === "accepted") return record(answer.result);
        const error = errorThere(response);
        if (error !== null) {
          const notItsVerdict = lost && BEFORE_THE_COMMAND.has(response.status);
          if (
            notItsVerdict ||
            response.status === 500 ||
            error.code === ErrorCodes.unknownOutcome
          ) {
            throw unknownOutcome();
          }
          throw refusal(
            response.status,
            error.code,
            "The other computer refused the command.",
            error.details,
          );
        }
      }
      if (!sent) throw notSent();
      if (leaving) lost = true;
      const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)] ?? 2000;
      await pause(Math.max(0, Math.min(wait, deadline - Date.now())), false);
    }
  }

  const bodyOf = (commandId: string | undefined, fields: Raw): Body => ({
    // The hub's own messages (a status ask) have no id of the user's.
    commandId: commandId ?? newCommandId(),
    ...fields,
  });

  /** R6: no file of this computer goes there. */
  const noFiles = (attachments: readonly unknown[]): void => {
    if (attachments.length === 0) return;
    throw refusal(422, ErrorCodes.unsupported, "Files cannot be sent to another computer yet.", {
      reason: "machine_project",
    });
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
      noFiles(args.attachments);
      const result = await send(
        "sessions.sendMessage",
        bodyOf(args.commandId, { sessionId: remoteSessionId(args.sessionId), text: args.text }),
        COMMAND_MS,
      );
      return {
        delivery: result.delivery === "plugin" ? "plugin" : "host",
        messageId: typeof result.messageId === "string" ? result.messageId : null,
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

    async launch(args) {
      noFiles(args.attachments);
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
      noFiles(args.attachments);
      // The other hub's `sessions.continue` reads `permissionMode`, not `options`.
      const mode = PermissionMode.safeParse(args.options.permissions);
      const result = await send(
        "sessions.continue",
        bodyOf(args.commandId, {
          sessionId: remoteSessionId(args.sessionId),
          text: args.text,
          ...(mode.success ? { permissionMode: mode.data } : {}),
          ...(args.model !== undefined ? { model: args.model } : {}),
          ...(args.effort !== undefined ? { effort: args.effort } : {}),
          ...(args.takeOver !== undefined ? { takeOver: args.takeOver } : {}),
        }),
        LAUNCH_MS,
      );
      return { sessionId: adopted(result) };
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
      stopped = true;
      for (const done of [...waits]) done();
      defaults.clear();
    },
  };
}
