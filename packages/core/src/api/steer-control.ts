/**
 * FB-49 P6: how the steer commands reach a session's message, interrupt and stop. `ControlPort`
 * is the core's own shape; `gatewayControl` serves it through the provider gateway (the Claude
 * plugin answers `session.message`, `session.interrupt`, `session.stop`), `senderControl` serves
 * it from a `SenderPort` (kept for the test harness until P6 M3 deletes the sender seam).
 * Refusals keep the API's status and closed-list codes.
 */
import { EffortLevel, ErrorCodes, PermissionMode, toTime } from "@agent-hub/contract";
import type { OpArgs, OpName, OpValue } from "@agent-hub/contract/provider/v2";
import { hostTakesSettings } from "@agent-hub/session-host/protocol";
import { ulid } from "ulid";
import {
  AttachmentDelivery,
  type PreparedAttachments,
  uploadRefusal,
} from "../domain/attachments.ts";
import { SessionNotFound, TranscriptUnavailable } from "../domain/conversation.ts";
import type { HubMessageKind } from "../domain/metrics/answers.ts";
import type { MessageLedger } from "../domain/plugin-turns.ts";
import { UploadError, type UploadService } from "../domain/uploads.ts";
import type { GatewayTarget } from "../providers/gateway.ts";
import type { LaunchService } from "../providers/launch.ts";
import type { UploadRow } from "../store/uploads.ts";
import { ApiError } from "./errors.ts";
import {
  type ContinueInput,
  type LauncherPort,
  type LaunchInput,
  type LaunchOutcome,
  type ProjectModelsPort,
  SAFE_MODEL,
  type SenderPort,
  type SendOrigin,
  type SendOutcome,
  type SendRefused,
} from "./steer-ports.ts";

export type InterruptOutcome = { ok: true; delivery: "host" | "plugin" } | SendRefused;
export type StopOutcome = { ok: true } | SendRefused;

/** A switch that took: the applied values (`model` is the id the agent reports or was given). */
export type SetModelOutcome =
  | {
      ok: true;
      delivery: "host" | "plugin";
      model: string | null;
      effort: EffortLevel | null;
    }
  | SendRefused;

/** FB-110: a permission mode switch that took: the mode in effect. */
export type SetPermissionModeOutcome =
  | { ok: true; delivery: "host" | "plugin"; mode: string | null }
  | SendRefused;

/** A launch or continue as the steer commands ask for it. */
export interface LaunchRequest extends LaunchInput {
  /** FB-49: the agent to launch with; absent = the only candidate. */
  provider?: string | undefined;
  /** FB-49: launch option values by descriptor id. */
  options?: Readonly<Record<string, string>> | undefined;
  deviceId?: string | null | undefined;
  /** FB-95: the user trusts the project's folder (the hub keeps the answer). */
  trustFolder?: boolean | undefined;
}

/** FB-95: the hub's own records of the folder-trust answer. */
export interface FolderTrustRecords {
  /** The user trusted the folder through the hub: no question. */
  known(projectId: string): boolean;
  markTrusted(projectId: string): void;
}

export interface ControlPort {
  launch(input: LaunchRequest): Promise<LaunchOutcome>;
  continue(input: ContinueInput): Promise<LaunchOutcome>;
  /** FB-72: switches the model and/or effort of a running session (`null` = the default). */
  setModel(input: {
    sessionId: string;
    model?: string | null | undefined;
    effort?: EffortLevel | null | undefined;
    commandId?: string | undefined;
  }): Promise<SetModelOutcome>;
  /** FB-110: switches the permission mode of a running session. */
  setPermissionMode(input: {
    sessionId: string;
    mode: string;
    commandId?: string | undefined;
  }): Promise<SetPermissionModeOutcome>;
  message(input: {
    sessionId: string;
    text: string;
    attachments?: readonly string[] | undefined;
    origin?: SendOrigin | undefined;
    deviceId?: string | null | undefined;
    /** The id the core minted for the message; default: the sender mints one. */
    messageId?: string | undefined;
    commandId?: string | undefined;
  }): Promise<SendOutcome>;
  interrupt(input: {
    sessionId: string;
    deviceId?: string | null | undefined;
    commandId?: string | undefined;
  }): Promise<InterruptOutcome>;
  stop(input: {
    sessionId: string;
    interrupt: boolean;
    commandId?: string | undefined;
  }): Promise<StopOutcome>;
}

/** The part of `ProviderGateway` the control port uses. */
export interface ControlGateway {
  /** The provider of a session the roster knows, else null (history-only sessions are Claude's). */
  providerOf?(sessionId: string): string | null;
  /** FB-49 P14: the provider a session only its history lists belongs to, by id prefix. */
  providerByPrefix?(sessionId: string): string | null;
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

/** The op field of the API command behind a call; the hub's own messages have none. */
function commandOf(input: { commandId?: string | undefined }): { commandId?: string } {
  return input.commandId === undefined ? {} : { commandId: input.commandId };
}

export function gatewayControl(options: {
  gateway: ControlGateway;
  uploads: UploadService;
  /** FB-94: the provider of an unknown session id without a prefix; absent or null: nobody. */
  defaultProvider?: () => string | null;
  launch: Pick<LaunchService, "pick">;
  /** A registered project's root as its owner knows it, or null. */
  rootOf: (projectId: string) => string | null;
  /** FB-83: the machine that owns the project or the session's project; null: this computer. */
  machineOf?: {
    project(projectId: string): string | null;
    session(sessionId: string): string | null;
  };
  /**
   * FB-49 P12: the hub-message ledger around a provider's message, continue, launch and interrupt
   * ops; null for a provider that keeps its own (the in-process one). Absent: none is kept.
   */
  ledger?: (provider: string) => MessageLedger | null;
  /**
   * FB-49 P14: the location guard for a continue of a session only a plugin's history lists
   * (`SessionNotFound` → 404, `TranscriptUnavailable` → 503). Absent: no check.
   */
  locate?: (sessionId: string) => Promise<unknown>;
  /**
   * FB-94: where the hub finds the session of a continue (`at`), for a provider of this computer
   * that no longer holds it. Absent or nothing found: the provider looks itself.
   */
  placeOf?: (sessionId: string) => Promise<{ at?: OpArgs<"session.continue">["at"] }>;
  /** FB-95: the folder-trust records; absent: no question is ever asked. */
  trust?: FolderTrustRecords;
}): ControlPort {
  const { gateway, uploads, rootOf } = options;
  const ledgerOf = (sessionId: string, fallback: string | null = null): MessageLedger | null => {
    const provider = gateway.providerOf?.(sessionId) ?? fallback;
    return provider === null ? null : (options.ledger?.(provider) ?? null);
  };
  const delivery = new AttachmentDelivery(uploads);
  /**
   * FB-83 R6: the files of a machine's session or project were uploaded to that computer. Their
   * ids go on as they are and are never looked for in this hub's store, which would say
   * `upload_not_found`; that computer checks, binds and marks them.
   */
  const uploadsThere = (ids: readonly string[] | undefined): { uploadIds?: string[] } =>
    ids === undefined || ids.length === 0 ? {} : { uploadIds: [...ids] };
  /**
   * FB-95: the first launch in a folder the agent asks about is refused until the user said yes
   * (`trustFolder`). Own records first; else the plugin's answer. A plugin that cannot answer
   * refuses the launch: the question is never skipped. Null: go on.
   */
  const folderTrust = async (
    input: LaunchRequest,
    provider: string,
    projectRoot: string,
  ): Promise<SendRefused | null> => {
    const records = options.trust;
    // FB-83 R5: another computer asks and records by itself; its own records say nothing here.
    if (records === undefined || options.machineOf?.project(input.projectId) != null) return null;
    if (input.trustFolder === true) {
      records.markTrusted(input.projectId);
      return null;
    }
    if (records.known(input.projectId)) return null;
    try {
      const described = await gateway.call({ provider }, "launch.describe", { projectRoot });
      if (described.folderTrust !== "ask") return null;
    } catch {
      return refusedOf(
        new ApiError(502, ErrorCodes.launchFailed, "The agent could not be started.", {
          stage: "trust",
        }),
      );
    }
    return refusedOf(
      new ApiError(
        409,
        ErrorCodes.folderTrustRequired,
        "The user has not trusted this folder yet.",
      ),
    );
  };
  const guard = async <T>(run: () => Promise<T>): Promise<T | SendRefused> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ApiError) return refusedOf(error);
      throw error;
    }
  };
  /** The checked uploads of a message as the protocol carries them, or the refusal. */
  const attachmentOf = (row: UploadRow): OpArgs<"session.message">["attachments"][number] => ({
    uploadId: row.id,
    name: row.safeName,
    kind: row.kind,
    mime: row.mime,
    bytes: row.bytes,
    path: uploads.pathOf(row),
    expiresAt: toTime(row.expiresAt),
  });
  const deliverable = async (
    sessionId: string,
    ids: readonly string[] | undefined,
  ): Promise<OpArgs<"session.message">["attachments"] | SendRefused> => {
    if (ids === undefined || ids.length === 0) return [];
    try {
      const rows = await delivery.precheck(sessionId, ids);
      return rows.map(attachmentOf);
    } catch (error) {
      if (error instanceof UploadError) {
        const { status, code, message } = uploadRefusal(error);
        return { ok: false, status, code, message };
      }
      throw error;
    }
  };
  const isRefusal = (value: unknown): value is SendRefused =>
    typeof value === "object" && value !== null && !Array.isArray(value) && "ok" in value;
  /**
   * A message or continue of a provider whose ledger the core keeps: the uploads are bound to the
   * session (paths go to the plugin beside the text, the text itself is the user's), the hash of
   * the text is registered before the op, kept when it took and dropped when it failed.
   */
  const withLedger = async <V extends object>(
    ledger: MessageLedger,
    run: {
      kind: HubMessageKind;
      sessionId: string;
      text: string;
      ids: readonly string[] | undefined;
      messageId: string;
      deviceId: string | null | undefined;
    },
    call: (files: OpArgs<"session.message">["attachments"]) => Promise<V>,
  ): Promise<V | SendRefused> => {
    let prepared: PreparedAttachments | null = null;
    if (run.ids !== undefined && run.ids.length > 0) {
      try {
        prepared = await delivery.prepare(run.sessionId, run.ids, run.text);
      } catch (error) {
        if (error instanceof UploadError) {
          const { status, code, message } = uploadRefusal(error);
          return { ok: false, status, code, message };
        }
        throw error;
      }
    }
    const ticket = ledger.begin(run.kind, run.text, run.sessionId);
    try {
      const value = await call(prepared === null ? [] : prepared.rows.map(attachmentOf));
      ledger.commit(ticket, {
        channel: (value as { delivery?: unknown }).delivery === "plugin" ? "plugin" : "host",
        deviceId: run.deviceId,
      });
      if (prepared !== null) delivery.markSent(prepared, run.messageId);
      return value;
    } catch (error) {
      ledger.abort(ticket);
      throw error;
    } finally {
      if (prepared !== null) delivery.finish(prepared);
    }
  };
  return {
    async launch(input) {
      return guard(async () => {
        const root = rootOf(input.projectId);
        if (root === null) {
          return refusedOf(new ApiError(404, ErrorCodes.projectNotFound, "Unknown project."));
        }
        const far = (options.machineOf?.project(input.projectId) ?? null) !== null;
        const local = far ? undefined : input.attachments;
        let files = await deliverable("", local);
        if (isRefusal(files)) return files;
        const provider = await options.launch.pick(input.projectId, input.provider);
        const asked = await folderTrust(input, provider, root);
        if (asked !== null) return asked;
        const ledger = options.ledger?.(provider) ?? null;
        // FB-49 P13: a plugin whose ledger the core keeps gets its launch files reserved (a
        // concurrent use is `upload_sent`), linked into the new session and marked sent.
        const ids = ledger === null ? [] : [...new Set(local ?? [])];
        if (ids.length > 0) {
          try {
            uploads.reserve(ids);
          } catch (error) {
            if (error instanceof UploadError) {
              const { status, code, message } = uploadRefusal(error);
              return { ok: false, status, code, message };
            }
            throw error;
          }
        }
        try {
          // Checked again under the reservation: another message may have taken them meanwhile.
          if (ids.length > 0) {
            files = await deliverable("", local);
            if (isRefusal(files)) return files;
          }
          const merged: Record<string, string> = { ...input.options };
          if (input.permissionMode !== undefined && merged.permissions === undefined) {
            merged.permissions = input.permissionMode;
          }
          const ticket = ledger?.begin("launch", input.prompt, null) ?? null;
          let value: OpValue<"session.launch">;
          try {
            value = await gateway.call({ provider }, "session.launch", {
              projectRoot: root,
              prompt: input.prompt,
              attachments: files,
              ...(far ? uploadsThere(input.attachments) : {}),
              ...(input.title !== undefined ? { title: input.title } : {}),
              ...(input.model !== undefined ? { model: input.model } : {}),
              ...(input.effort !== undefined ? { effort: input.effort } : {}),
              options: merged,
              ...(input.deviceId !== undefined ? { deviceId: input.deviceId } : {}),
              ...(input.trustFolder !== undefined && far ? { trustFolder: input.trustFolder } : {}),
              ...commandOf(input),
            });
          } catch (error) {
            if (ledger !== null && ticket !== null) ledger.abort(ticket);
            throw error;
          }
          if (ledger !== null && ticket !== null) {
            ledger.commit(ticket, {
              sessionId: value.sessionId,
              channel: "host",
              deviceId: input.deviceId,
            });
          }
          // The agent has the files: bind them to its session (the staged path it got stays
          // valid) and mark them sent. Never fails the launch.
          if (ids.length > 0) {
            await uploads.adoptLaunched(ids, value.sessionId, `msg_${ulid()}`);
          }
          return { ok: true, sessionId: value.sessionId, firstUuid: null } as LaunchOutcome;
        } finally {
          if (ids.length > 0) uploads.unreserve(ids);
        }
      });
    },
    async continue(input) {
      return guard(async () => {
        // A session only a history knows (not in the roster) belongs to the provider its id names
        // (P14), else to the unprefixed one.
        const known = gateway.providerOf?.(input.sessionId) ?? null;
        const byPrefix =
          known === null ? (gateway.providerByPrefix?.(input.sessionId) ?? null) : null;
        const machine = options.machineOf?.session(input.sessionId) ?? null;
        // FB-83 R5: the other computer looks for its own session, and says when it has none.
        // Reading its history from here first would answer "unknown" while it is away.
        if (byPrefix !== null && machine === null && options.locate) {
          try {
            await options.locate(input.sessionId);
          } catch (error) {
            if (error instanceof SessionNotFound) {
              return refusedOf(new ApiError(404, ErrorCodes.sessionNotFound, "Unknown session."));
            }
            if (error instanceof TranscriptUnavailable) {
              return refusedOf(
                new ApiError(
                  503,
                  ErrorCodes.transcriptUnavailable,
                  "The session's history could not be read.",
                ),
              );
            }
            throw error;
          }
        }
        // FB-83: a prefixed id of no connected provider is never the unprefixed one's.
        const fallback = input.sessionId.includes(":") ? null : options.defaultProvider?.();
        const target: GatewayTarget | null =
          known !== null
            ? { sessionId: input.sessionId }
            : byPrefix !== null
              ? { provider: byPrefix, sessionId: input.sessionId }
              : fallback
                ? { provider: fallback }
                : null;
        if (target === null) {
          return refusedOf(new ApiError(404, ErrorCodes.sessionNotFound, "Unknown session."));
        }
        const local = machine === null ? input.attachments : undefined;
        const place = machine === null ? await options.placeOf?.(input.sessionId) : undefined;
        const send = (files: OpArgs<"session.message">["attachments"]) =>
          gateway.call(target, "session.continue", {
            ...place,
            sessionId: input.sessionId,
            text: input.text,
            attachments: files,
            ...(machine === null ? {} : uploadsThere(input.attachments)),
            ...(input.model !== undefined ? { model: input.model } : {}),
            ...(input.effort !== undefined ? { effort: input.effort } : {}),
            options:
              input.permissionMode !== undefined ? { permissions: input.permissionMode } : {},
            ...(input.takeOver !== undefined ? { takeOver: input.takeOver } : {}),
            ...(input.deviceId !== undefined ? { deviceId: input.deviceId } : {}),
            ...commandOf(input),
          });
        const ledger = ledgerOf(input.sessionId, byPrefix);
        if (ledger !== null) {
          const done = await withLedger(
            ledger,
            {
              kind: "continue",
              sessionId: input.sessionId,
              text: input.text,
              ids: local,
              messageId: `msg_${ulid()}`,
              deviceId: input.deviceId,
            },
            send,
          );
          if (isRefusal(done)) return done;
          return { ok: true, sessionId: done.sessionId, firstUuid: null } as LaunchOutcome;
        }
        const files = await deliverable(input.sessionId, local);
        if (isRefusal(files)) return files;
        const value = await send(files);
        return { ok: true, sessionId: value.sessionId, firstUuid: null } as LaunchOutcome;
      });
    },
    async message(input) {
      return guard(async () => {
        const far = (options.machineOf?.session(input.sessionId) ?? null) !== null;
        const local = far ? undefined : input.attachments;
        const hubMessageId = `msg_${ulid()}`;
        const send = (files: OpArgs<"session.message">["attachments"]) =>
          gateway.call({ sessionId: input.sessionId }, "session.message", {
            sessionId: input.sessionId,
            text: input.text,
            attachments: files,
            ...(far ? uploadsThere(input.attachments) : {}),
            origin: input.origin ?? "user",
            hubMessageId,
            ...(input.deviceId !== undefined ? { deviceId: input.deviceId } : {}),
            ...commandOf(input),
          });
        const ledger = ledgerOf(input.sessionId);
        let value: OpValue<"session.message">;
        if (ledger !== null) {
          const done = await withLedger(
            ledger,
            {
              kind: input.origin === "watchdog" ? "watchdog" : "message",
              sessionId: input.sessionId,
              text: input.text,
              ids: local,
              messageId: hubMessageId,
              deviceId: input.deviceId,
            },
            send,
          );
          if (isRefusal(done)) return done;
          value = done;
        } else {
          const files = await deliverable(input.sessionId, local);
          if (isRefusal(files)) return files;
          value = await send(files);
        }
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
          ...commandOf(input),
        });
        const channel = value.delivery === "plugin" ? "plugin" : "host";
        ledgerOf(input.sessionId)?.interrupt(input.sessionId, channel, input.deviceId);
        return { ok: true, delivery: channel } as const;
      });
    },
    async setModel(input) {
      return guard(async () => {
        const value = await gateway.call({ sessionId: input.sessionId }, "session.setModel", {
          sessionId: input.sessionId,
          ...(input.model !== undefined ? { model: input.model } : {}),
          ...(input.effort !== undefined ? { effort: input.effort } : {}),
          ...commandOf(input),
        });
        return {
          ok: true,
          delivery: value.delivery === "plugin" ? "plugin" : "host",
          model: value.model?.value ?? null,
          effort: value.effort ?? null,
        } as const;
      });
    },
    async setPermissionMode(input) {
      return guard(async () => {
        const value = await gateway.call(
          { sessionId: input.sessionId },
          "session.setPermissionMode",
          { sessionId: input.sessionId, mode: input.mode, ...commandOf(input) },
        );
        return {
          ok: true,
          delivery: value.delivery === "plugin" ? "plugin" : "host",
          mode: value.mode,
        } as const;
      });
    },
    async stop(input) {
      return guard(async () => {
        await gateway.call({ sessionId: input.sessionId }, "session.stop", {
          sessionId: input.sessionId,
          interrupt: input.interrupt,
          ...commandOf(input),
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
  /** The project's models (default and effort levels) and a session's working directory. */
  models: ProjectModelsPort;
  cwdOf: (sessionId: string) => string | null;
  /** The in-process launcher (launch and continue only). */
  launcher?: LauncherPort;
}): ControlPort {
  const { sender, expectInterrupt, recordInterrupt, models, cwdOf, launcher } = options;
  const noLauncher = (): SendRefused => ({
    ok: false,
    status: 422,
    code: ErrorCodes.unsupported,
    message: "No provider is connected.",
  });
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
    launch: async (input) => (launcher ? launcher.launch(input) : noLauncher()),
    continue: async (input) => (launcher ? launcher.continue(input) : noLauncher()),
    async setModel(input) {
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
    async setPermissionMode(input) {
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
