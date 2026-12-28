/**
 * FB-49 P6, FB-94: how the steer commands reach a session. `ControlPort` is the core's own shape;
 * `gatewayControl` serves it through the provider gateway and keeps the hub's side of it for
 * every plugin alike: the uploads, the ledger of hub messages and the stored effort. Refusals
 * keep the API's status and closed-list codes.
 */
import { randomUUID } from "node:crypto";
import { type EffortLevel, ErrorCodes, toTime } from "@agent-hub/contract";
import type { OpArgs, OpName, OpValue } from "@agent-hub/contract/provider/v2";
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
import type { Logger } from "../log.ts";
import type { GatewayTarget } from "../providers/gateway.ts";
import type { LaunchService } from "../providers/launch.ts";
import type { UploadRow } from "../store/uploads.ts";
import { ApiError } from "./errors.ts";
import type {
  ContinueInput,
  LaunchInput,
  LaunchOutcome,
  SendOrigin,
  SendOutcome,
  SendRefused,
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

/** How the hub drives a provider (`manifest.hub`) and names its sessions. */
export interface ProviderTraits {
  of(provider: string): { proposedIds?: boolean | undefined; reapplyEffort?: boolean | undefined };
  coreSessionId(provider: string, own: string): string;
}

/** The hub's stored effort of a session (`SessionSettings`). */
export interface EffortRecords {
  chosenEffort(sessionId: string): EffortLevel | null;
  effortForStart(
    sessionId: string,
    explicit: EffortLevel | undefined,
    deviceId?: string | null,
    at?: number,
  ): EffortLevel | undefined;
  launched(sessionId: string, effort: EffortLevel | undefined): void;
}

/** A plugin's failed launch or continue that had handed over the first message all the same. */
function takeDelivered(error: unknown): { error: unknown; delivered: boolean } {
  if (!(error instanceof ApiError) || error.details?.delivered !== true) {
    return { error, delivered: false };
  }
  const { delivered: _delivered, ...rest } = error.details;
  return {
    error: new ApiError(
      error.statusCode,
      error.code,
      error.message,
      Object.keys(rest).length > 0 ? rest : undefined,
    ),
    delivered: true,
  };
}

/** Refusals that say the agent got nothing: the message's staged files are staged again. */
const NOT_SENT = new Set<string>([
  ErrorCodes.badRequest,
  ErrorCodes.sessionNotFound,
  ErrorCodes.sessionNotLive,
  ErrorCodes.sessionLive,
  ErrorCodes.channelBusy,
  ErrorCodes.unsupported,
  ErrorCodes.hostLimitReached,
  ErrorCodes.transcriptUnavailable,
]);

/**
 * The op's end is not known: the plugin ended, or its answer could not be read. The agent may be
 * running with the files, so a launch does not take them away from it.
 */
const UNKNOWN_END = new Set(["timeout", "gone", "invalid_result", "too_large"]);

function endUnknown(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.code === ErrorCodes.channelFailed &&
    UNKNOWN_END.has(String(error.details?.code))
  );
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
   * ops. Absent: none is kept.
   */
  ledger?: (provider: string) => MessageLedger | null;
  /** FB-94: absent: every provider is driven as one without traits. */
  traits?: ProviderTraits;
  effort?: EffortRecords;
  log?: Pick<Logger, "warn">;
  /**
   * The session is on the wire. A launch or continue whose session is not is answered as
   * failed, so its message is not recorded. Absent: every session is.
   */
  shown?: (sessionId: string) => boolean;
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
  const uploadRefused = (error: UploadError): SendRefused => {
    const { status, code, message } = uploadRefusal(error);
    return { ok: false, status, code, message };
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
  const traitsOf = (provider: string | null) =>
    provider === null ? {} : (options.traits?.of(provider) ?? {});
  /** The session's own upload folder; without files the op goes on without it. */
  const sessionFolder = async (sessionId: string, needed: boolean): Promise<string | undefined> => {
    try {
      return await uploads.prepareSessionDir(sessionId);
    } catch (error) {
      if (needed) throw error;
      const code =
        error instanceof UploadError
          ? error.code
          : String((error as NodeJS.ErrnoException).code ?? "unknown");
      options.log?.warn("uploads_dir_failed", { sessionId, code });
      return undefined;
    }
  };
  /**
   * Runs an op and settles its records once: with its answer or, when it timed out while the
   * plugin may still answer, with that later one (the caller has its refusal by then). `done` runs
   * last: until then the message's files are held. The agent has what it was given whatever the
   * hub's own store does, so a record that fails never fails the op (a retry would send twice).
   */
  const settling = async <V>(
    run: () => Promise<V>,
    settle: {
      took: (value: V) => void;
      failed: (error: unknown, delivered: boolean) => void | Promise<void>;
      done?: () => void;
    },
  ): Promise<V> => {
    const took = (value: V): V => {
      try {
        settle.took(value);
      } catch (error) {
        options.log?.warn("message_record_failed", {
          code: String((error as NodeJS.ErrnoException | null)?.code ?? "unknown"),
        });
      }
      return value;
    };
    const failed = async (caught: unknown): Promise<never> => {
      const { error, delivered } = takeDelivered(caught);
      await settle.failed(error, delivered);
      throw error;
    };
    let late: Promise<V> | undefined;
    try {
      let value: V;
      try {
        value = await run();
      } catch (error) {
        late = error instanceof ApiError ? (error.late as Promise<V> | undefined) : undefined;
        if (late !== undefined) throw error;
        return await failed(error);
      }
      return took(value);
    } finally {
      if (late === undefined) settle.done?.();
      else {
        void late
          .then(took, failed)
          .catch(() => undefined)
          .finally(settle.done);
      }
    }
  };
  /**
   * A message, continue or launch with the hub's records: the uploads are bound to the session
   * (paths go to the plugin beside the text, the text itself is the user's), the hash of the text
   * is registered before the op, kept when it took and dropped when it failed.
   */
  const withRecords = async <V extends object>(
    ledger: MessageLedger | null,
    run: {
      kind: HubMessageKind;
      sessionId: string;
      text: string;
      ids: readonly string[] | undefined;
      messageId: string;
      deviceId: string | null | undefined;
      /** `proposedIds`: the op carries the session's upload folder. */
      proposed: boolean;
      took?: () => void;
      failed?: (error: unknown, delivered: boolean) => void;
    },
    call: (
      files: OpArgs<"session.message">["attachments"],
      sessionUploads: string | undefined,
    ) => Promise<V>,
  ): Promise<V | SendRefused> => {
    let prepared: PreparedAttachments | null = null;
    let folder: string | undefined;
    try {
      if (run.ids !== undefined && run.ids.length > 0) {
        prepared = await delivery.prepare(run.sessionId, run.ids);
      }
      // A launch or continue always carries the folder (the agent's `additionalDirectories`), a
      // message only when it has files.
      if (run.proposed && (prepared !== null || run.kind === "continue" || run.kind === "launch")) {
        folder = await sessionFolder(run.sessionId, prepared !== null);
      }
    } catch (error) {
      if (prepared !== null) {
        await delivery.release(prepared, run.sessionId);
        delivery.finish(prepared);
      }
      if (error instanceof UploadError) return uploadRefused(error);
      throw error;
    }
    const files = prepared;
    const ticket = ledger?.begin(run.kind, run.text, run.sessionId, run.messageId) ?? null;
    return settling(() => call(files === null ? [] : files.rows.map(attachmentOf), folder), {
      took: (value) => {
        const {
          delivery: channel,
          agentMessageId,
          sessionId: started,
        } = value as { delivery?: unknown; agentMessageId?: string; sessionId?: string };
        if (ticket !== null) {
          if (started !== undefined && options.shown?.(started) === false) ledger?.abort(ticket);
          else {
            ledger?.commit(ticket, {
              channel: channel === "plugin" ? "plugin" : "host",
              deviceId: run.deviceId,
              agentMessageId,
            });
          }
        }
        run.took?.();
        if (files !== null) delivery.markSent(files, run.messageId);
      },
      failed: async (error, delivered) => {
        if (ticket !== null) ledger?.abort(ticket);
        run.failed?.(error, delivered);
        if (files === null) return;
        if (delivered) delivery.markSent(files, run.messageId);
        else if (
          run.kind === "launch"
            ? !endUnknown(error)
            : run.proposed && error instanceof ApiError && NOT_SENT.has(error.code)
        ) {
          await delivery.release(files, run.sessionId);
        }
      },
      done: () => {
        if (files !== null) delivery.finish(files);
      },
    });
  };
  /**
   * A launch of a `proposedIds` provider: the hub names the session first, so its files lie in
   * the session's own folder and its first message is recorded before the agent can answer.
   */
  const launchProposed = async (
    input: LaunchRequest,
    provider: string,
    ids: readonly string[],
    args: OpArgs<"session.launch">,
  ): Promise<LaunchOutcome> => {
    const own = randomUUID();
    const sessionId = options.traits?.coreSessionId(provider, own) ?? own;
    const hubMessageId = `msg_${ulid()}`;
    /** Kept for later continues; a switch the user made since the session appeared stands. */
    const keepEffort = () => {
      const { effort } = options;
      if (effort?.chosenEffort(sessionId) === null) effort.launched(sessionId, input.effort);
    };
    const value = await withRecords(
      options.ledger?.(provider) ?? null,
      {
        kind: "launch",
        sessionId,
        text: input.prompt,
        ids,
        messageId: hubMessageId,
        deviceId: input.deviceId,
        proposed: true,
        took: keepEffort,
        failed: (_error, delivered) => {
          if (delivered) keepEffort();
        },
      },
      (files, sessionUploads) =>
        gateway.call({ provider }, "session.launch", {
          ...args,
          sessionId: own,
          hubMessageId,
          attachments: files,
          ...(sessionUploads === undefined ? {} : { sessionUploads }),
        }),
    );
    if (isRefusal(value)) return value;
    return { ok: true, sessionId: value.sessionId, firstUuid: null };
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
        const merged: Record<string, string> = { ...input.options };
        if (input.permissionMode !== undefined && merged.permissions === undefined) {
          merged.permissions = input.permissionMode;
        }
        const shared = {
          projectRoot: root,
          prompt: input.prompt,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.model !== undefined ? { model: input.model } : {}),
          ...(input.effort !== undefined ? { effort: input.effort } : {}),
          options: merged,
          ...(input.deviceId !== undefined ? { deviceId: input.deviceId } : {}),
          ...commandOf(input),
        };
        if (!far && traitsOf(provider).proposedIds === true) {
          return launchProposed(input, provider, local ?? [], { ...shared, attachments: [] });
        }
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
          const ticket = ledger?.begin("launch", input.prompt, null) ?? null;
          let value: OpValue<"session.launch">;
          try {
            value = await gateway.call({ provider }, "session.launch", {
              ...shared,
              attachments: files,
              ...(far ? uploadsThere(input.attachments) : {}),
              ...(input.trustFolder !== undefined && far ? { trustFolder: input.trustFolder } : {}),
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
        const messageId = `msg_${ulid()}`;
        const provider =
          known ?? byPrefix ?? ("provider" in target ? target.provider : null) ?? null;
        const traits = machine === null ? traitsOf(provider) : {};
        const kept =
          traits.reapplyEffort === true
            ? (options.effort?.chosenEffort(input.sessionId) ?? null)
            : null;
        const effort = input.effort ?? kept ?? undefined;
        const startedAt = Date.now();
        /** An explicit choice is stored and recorded once the agent was started with it. */
        const chose = () => {
          if (traits.reapplyEffort !== true) return;
          try {
            // A switch the user made while the agent was starting is the later choice.
            if (options.effort?.chosenEffort(input.sessionId) !== kept) return;
            options.effort?.effortForStart(
              input.sessionId,
              input.effort,
              input.deviceId ?? null,
              startedAt,
            );
          } catch (error) {
            options.log?.warn("continue_effort_failed", {
              sessionId: input.sessionId,
              name: error instanceof Error ? error.name : "unknown",
            });
          }
        };
        const call = (files: OpArgs<"session.message">["attachments"], sessionUploads?: string) =>
          gateway.call(target, "session.continue", {
            ...place,
            sessionId: input.sessionId,
            text: input.text,
            attachments: files,
            ...(machine === null ? {} : uploadsThere(input.attachments)),
            ...(input.model !== undefined ? { model: input.model } : {}),
            ...(effort !== undefined ? { effort } : {}),
            ...(sessionUploads === undefined ? {} : { sessionUploads }),
            ...(traits.proposedIds === true ? { hubMessageId: messageId } : {}),
            options:
              input.permissionMode !== undefined ? { permissions: input.permissionMode } : {},
            ...(input.takeOver !== undefined ? { takeOver: input.takeOver } : {}),
            ...(input.deviceId !== undefined ? { deviceId: input.deviceId } : {}),
            ...commandOf(input),
          });
        const effortKept = {
          took: chose,
          failed: (error: unknown) => {
            // The agent was started (and failed): the choice stands, as it always did.
            if (error instanceof ApiError && error.code === ErrorCodes.launchFailed) chose();
          },
        };
        const ledger = ledgerOf(input.sessionId, provider);
        if (ledger !== null) {
          const done = await withRecords(
            ledger,
            {
              kind: "continue",
              sessionId: input.sessionId,
              text: input.text,
              ids: local,
              messageId,
              deviceId: input.deviceId,
              proposed: traits.proposedIds === true,
              ...effortKept,
            },
            call,
          );
          if (isRefusal(done)) return done;
          return { ok: true, sessionId: done.sessionId, firstUuid: null } as LaunchOutcome;
        }
        const files = await deliverable(input.sessionId, local);
        if (isRefusal(files)) return files;
        const value = await settling(() => call(files), effortKept);
        return { ok: true, sessionId: value.sessionId, firstUuid: null } as LaunchOutcome;
      });
    },
    async message(input) {
      return guard(async () => {
        const far = (options.machineOf?.session(input.sessionId) ?? null) !== null;
        const local = far ? undefined : input.attachments;
        const hubMessageId = `msg_${ulid()}`;
        const send = (files: OpArgs<"session.message">["attachments"], sessionUploads?: string) =>
          gateway.call({ sessionId: input.sessionId }, "session.message", {
            ...(sessionUploads === undefined ? {} : { sessionUploads }),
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
          const done = await withRecords(
            ledger,
            {
              kind: input.origin === "watchdog" ? "watchdog" : "message",
              sessionId: input.sessionId,
              text: input.text,
              ids: local,
              messageId: hubMessageId,
              deviceId: input.deviceId,
              proposed:
                !far &&
                traitsOf(gateway.providerOf?.(input.sessionId) ?? null).proposedIds === true,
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
          ...(value.agentMessageId === undefined ? {} : { agentMessageId: value.agentMessageId }),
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
