/**
 * Provider plugin protocol v2 (FB-49, AD-99…AD-118): the envelope, manifest, operations and
 * events between the core and an agent plugin, as zod schemas plus types, and the tiny
 * `defineProvider()` helper. Not part of API v1 (`v1Schemas`). The plugin is the source of data
 * and logic; the core and the web only carry and draw it. Every message is JSON-only (no
 * `Date`, function, transform or default), so a schema's input equals its output and any
 * transport (inline channel, worker, later stdio) carries it unchanged. Session ids inside the
 * envelope are the plugin's own, unprefixed (AD-104).
 *
 * The v1 subpath (`@agent-hub/contract/provider`) stays frozen.
 */
import { z } from "zod";
import { Artifact, ArtifactId } from "../v1/artifacts.ts";
import { ATTENTION_SUGGESTION_TEXT_MAX } from "../v1/attention.ts";
import { CommandOutcomeResult } from "../v1/command-outcomes.ts";
import { CommandId, Time } from "../v1/common.ts";
import { DeviceRights } from "../v1/devices.ts";
import { FolderListing } from "../v1/folders.ts";
import { absolutePath } from "../v1/paths.ts";
import { EffortLevel, ProjectModels } from "../v1/project-models.ts";
import { ProjectName, SlimeShape } from "../v1/projects.ts";
import {
  ContextCategory,
  MachineLinkStatus,
  OptionDescriptor,
  ProviderCapabilities,
  ProviderNotice,
  SessionContext,
  SessionSuggestion,
  TextCatalogue,
  TextCode,
  UsageSnapshot,
} from "../v1/providers.ts";
import { SessionCommands } from "../v1/session-commands.ts";
import {
  ActivityKind,
  BackgroundTask,
  EndReason,
  Health,
  Holder,
  Origin,
  SessionModel,
  SessionState,
} from "../v1/sessions.ts";
import { ConversationOutline, ConversationPage, SteerCapabilities } from "../v1/steer.ts";
import { UPLOAD_LIMITS, UploadId, UploadKind } from "../v1/uploads.ts";
import {
  SubagentEndReason,
  SubagentEpisode,
  SubagentShape,
  SubagentSummary,
} from "../v1/watchdog.ts";

/** Same rules as v1 (copied, not imported: v1 is frozen). */
export const ProviderId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const OwnSessionId = z.string().regex(/^[A-Za-z0-9._-]{1,90}$/);

/**
 * FB-116: a road through other hubs: where to send requests, and one gateway token per step for
 * the header `x-agent-hub-gate`. The tokens live for hours; never stored or logged.
 */
export const ViaRoad = z.object({
  /** The core ids of the gateways, the first one first. */
  via: z.array(z.string().max(64)).min(1).max(3),
  base: z.string().max(2048),
  gate: z.string().max(4096),
});
export type ViaRoad = z.infer<typeof ViaRoad>;

/** Protocol versions this contract speaks (AD-103). */
export const PROVIDER_API = Object.freeze({ min: 1, max: 2 });

/** Limits the core enforces (AD-105, AD-106, AD-118). */
export const PROVIDER_V2_LIMITS = Object.freeze({
  eventBytes: 256 * 1024,
  resultBytes: 8 * 1024 * 1024,
  eventsPer10s: 1000,
  storageValueBytes: 16 * 1024,
  storageBytesPerPlugin: 1024 * 1024,
  storageKeysPerPlugin: 10_000,
  projectMarkers: 16,
  /** Items of one `session.batch` and sessions of one `sessions.seed` chunk. */
  batchItems: 500,
  /** FB-83 R6: artifacts of one session a machine reports in `artifacts.list`. */
  artifactItems: 500,
  contextMinIntervalMs: 10_000,
  /** FB-94: `log` lines per 10 s of a plugin that is not first-party; the rest are dropped. */
  logLinesPer10s: 100,
  logFields: 24,
  usageRefreshMinIntervalMs: 30_000,
});

/**
 * Op timeouts in ms (AD-106). `null`: decided by the plugin's option (`launchTimeoutMs`,
 * `hostCommandTimeoutMs`) or by the op's own budget (`reconcile`, `stop`).
 */
export const OP_TIMEOUT_MS = Object.freeze({
  prepare: 10_000,
  reconcile: null,
  start: 10_000,
  stop: null,
  "session.message": null,
  "session.interrupt": null,
  "session.stop": null,
  "session.launch": null,
  "session.continue": null,
  "session.setModel": null,
  "session.setPermissionMode": null,
  "attention.answer": 10_000,
  "attention.detail": 10_000,
  "subagent.ask": null,
  "subagent.falseAlarm": 10_000,
  "conversation.page": 10_000,
  "conversation.outline": 10_000,
  "history.list": 60_000,
  "commands.list": 25_000,
  "models.list": 25_000,
  "launch.describe": 3_000,
  "usage.refresh": 15_000,
  "session.contextDetail": 5_000,
  diagnose: 30_000,
  "command.outcome": 10_000,
  "folders.list": 15_000,
  "project.register": 15_000,
  "rights.request": 10_000,
  "pairing.create": 8000,
  "bytes.open": 10_000,
  "artifacts.list": 10_000,
  "upload.remove": 10_000,
  // Below doctor's own 10 s, so it hears that the plugin failed and not that the hub is away.
  census: 8_000,
} as const satisfies Record<string, number | null>);

/** Result codes a plugin may return (AD-106); any other code reaches the API as `channel_failed`. */
export const ProviderErrorCodes = [
  "bad_request",
  "not_found",
  "session_not_found",
  "transcript_unavailable",
  /** FB-113: certainly no transcript of a session that is not live. */
  "transcript_missing",
  "subagent_not_found",
  "not_live",
  "busy",
  "not_working",
  "live",
  "limit",
  "unsupported",
  "unknown_op",
  "launch_failed",
  /** P6: a refusal that carries the API's own status, code and message in `details` (validated by the core). */
  "refused",
  "lock_held",
  "prepare_failed",
  /** `prepare` (FB-94): a value of `welcome.options` is wrong; `details.key` is its dotted path. */
  "bad_options",
  "internal",
] as const;
export type ProviderErrorCode = (typeof ProviderErrorCodes)[number];

const SemverLike = z.string().min(1).max(64);

/** `hello.manifest` (AD-99, AD-100). */
export const Manifest = z.object({
  id: ProviderId,
  name: z.string().min(1).max(64),
  version: SemverLike,
  /** Any positive version or range; the core negotiates it against `PROVIDER_API` (`api_unsupported`, AD-103). */
  api: z.union([
    z.number().int().min(1),
    z
      .object({ min: z.number().int().min(1), max: z.number().int().min(1) })
      .refine((range) => range.max >= range.min, { message: "max must be >= min" }),
  ]),
  /** The agent CLI the plugin drives (FB-64 drift checks). */
  agent: z.object({ name: z.string().min(1).max(64), supported: z.string().max(64).optional() }),
  capabilities: ProviderCapabilities,
  texts: TextCatalogue,
  /** Subset of JSON Schema for the plugin's `providerOptions`; validated by the plugin. */
  options: z.record(z.string(), z.unknown()).optional(),
  /** FB-94: how the hub drives this agent; absent: as before these existed. */
  hub: z
    .object({
      /** `session.launch` takes the hub's `sessionId`; ops carry `sessionUploads`. */
      proposedIds: z.boolean().optional(),
      /** The agent forgets an effort on resume: `session.continue` carries the one last chosen. */
      reapplyEffort: z.boolean().optional(),
    })
    .optional(),
  /** May only lower the core's default. */
  limits: z.object({ eventsPer10s: z.number().int().min(1).optional() }).optional(),
  /** Root-relative names or one-level globs; rank only, never hide (AD-111). */
  projectMarkers: z
    .array(z.string().min(1).max(128))
    .max(PROVIDER_V2_LIMITS.projectMarkers)
    .optional(),
});
export type Manifest = z.infer<typeof Manifest>;

/** The `agentHub` block of a plugin's package.json; read before the module loads (AD-102). */
export const ProviderPackageMeta = z.object({
  firstParty: z.boolean().optional(),
  required: z.boolean().optional(),
  unprefixedIds: z.boolean().optional(),
  /** Top-level config keys the plugin's options replace (AD-117). */
  legacyConfigKeys: z.array(z.string()).optional(),
  /** FB-83: a first-party package that runs in a worker all the same. */
  transport: z.literal("worker").optional(),
  /** FB-83: each instance is another hub; its `link.changed` fills `ProviderInfo.machine`. */
  machine: z.boolean().optional(),
  /** FB-83: its projects are paths of another computer (R3). */
  ownsProjects: z.boolean().optional(),
  /**
   * FB-94: the id the plugin says in `hello`, known before its module loads. A package that
   * declares it and says another is refused.
   */
  id: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,31}$/)
    .optional(),
  /**
   * FB-94: "my sessions outlive the hub". Its live sessions stay live over a restart of the
   * core; those the plugin does not report again by its first `reconcile` go asleep.
   */
  resume: z.boolean().optional(),
  /**
   * FB-94, first-party only: `welcome.dataDir` is the hub's home itself, not
   * `<home>/plugins/<id>`: the plugin's files stay where what is already installed looks for them.
   */
  dataDir: z.literal("home").optional(),
});
export type ProviderPackageMeta = z.infer<typeof ProviderPackageMeta>;

// --- shared pieces -------------------------------------------------------------------------

/** A file the hub delivers with a message; `path` is absolute, inside the hub's upload store. */
export const DeliveredAttachment = z.object({
  uploadId: UploadId,
  name: z.string(),
  kind: UploadKind,
  mime: z.string(),
  bytes: z.number().int().min(0),
  path: absolutePath(),
  expiresAt: Time,
});
export type DeliveredAttachment = z.infer<typeof DeliveredAttachment>;

const Options = z.record(z.string(), z.string());
const Attachments = z.array(DeliveredAttachment);
/**
 * FB-94: the agent's own id of the user message the op delivered (the hub marks it as its own).
 * FB-120: its items have `itemId` `<agentMessageId>:<n>`; until one is there the chat shows the
 * message as waiting. Leave it out when the items carry another id.
 */
const AgentMessageId = z.string().min(1).max(200).optional();
const Delivery = z.object({
  delivery: z.string(),
  messageId: z.string().nullable(),
  agentMessageId: AgentMessageId,
});
/**
 * FB-94: the session's own folder in the hub's upload store (`proposedIds` packages): the agent
 * may read it without asking, and no other session's.
 */
const SessionUploads = absolutePath().optional();
const NoArgs = z.object({});

/**
 * FB-83 R5: the API command id behind a control op. A plugin that passes the command on repeats
 * it under this id, so it runs once; others ignore it. Absent from the hub's own messages.
 */
const ApiCommandId = CommandId.optional();

/**
 * FB-83 R6, `machine` packages: files already uploaded to the other computer (`bytes.open`),
 * in the order the user attached them. `attachments` stays empty for such a package.
 */
const MachineUploadIds = z.array(UploadId).max(UPLOAD_LIMITS.perMessageFiles).optional();

/**
 * FB-83 R6: the header that carries the ticket of `bytes.open` on the request to the plugin's
 * loopback address (`127.0.0.1:<port>`; the core never dials another host for it).
 */
export const BYTES_TICKET_HEADER = "x-agent-hub-ticket";

/** What one `bytes.open` ticket is for. Ids are the other computer's, as in every op. */
const BytesOpenArgs = z.discriminatedUnion("kind", [
  /** Sends a file there; without `sessionId` it is staged there for a launch. */
  z.object({
    kind: z.literal("upload"),
    name: z.string().max(2048),
    length: z.number().int().min(0).max(UPLOAD_LIMITS.videoBytes),
    sessionId: OwnSessionId.optional(),
  }),
  z.object({
    kind: z.literal("uploadContent"),
    uploadId: UploadId,
    sessionId: OwnSessionId.optional(),
  }),
  z.object({ kind: z.literal("artifact"), sessionId: OwnSessionId, artifactId: ArtifactId }),
  z.object({
    kind: z.literal("file"),
    sessionId: OwnSessionId,
    /** As the conversation names it, a path of the other computer. */
    path: z.string().min(1).max(4096),
  }),
]);

/** The hub's projects as a plugin sees them (`projects.set`). */
export const ProjectInfo = z.object({
  projectId: z.string(),
  root: absolutePath(),
  ignoredFolders: z.array(z.string()),
  active: z.boolean(),
});
export type ProjectInfo = z.infer<typeof ProjectInfo>;

/** A non-live session as a plugin lists it; the core derives project, relativeCwd, origin. */
export const HistoryEntry = z.object({
  sessionId: OwnSessionId,
  cwd: absolutePath(),
  title: z.string().nullable(),
  state: z.enum(["asleep", "ended"]),
  lastActivityAt: Time,
  createdAt: Time.nullable(),
  gitBranch: z.string().nullable(),
  /**
   * FB-94: a name somebody gave the session. It wins over the title the hub holds; `title` is
   * then only what the hub shows when it has none of its own. Absent: `title` alone.
   */
  customTitle: z.string().nullable().optional(),
});
export type HistoryEntry = z.infer<typeof HistoryEntry>;

/**
 * FB-94: what only the hub knows about one session, for reading its conversation: which user
 * messages the hub sent (hex SHA-256 of the whole text, or the message's id), where questions
 * were answered (by tool use id) and the uploaded files. Hashes and ids only, never message text.
 */
export const HubRecords = z.object({
  messages: z.object({ hashes: z.array(z.string()), ids: z.array(z.string()) }),
  answers: z.record(z.string(), z.enum(["hub", "elsewhere"])),
  uploads: z.record(
    z.string(),
    z.object({
      kind: UploadKind,
      bytes: z.number().int().min(0),
      expiresAt: Time,
      /** Deleted, or the file is not there any more. */
      gone: z.boolean(),
    }),
  ),
});
export type HubRecords = z.infer<typeof HubRecords>;

/**
 * FB-94: where the hub found a session: the root of its project and the folder it ran in. For a
 * session the plugin does not hold.
 */
export const SessionPlace = z.object({ projectRoot: absolutePath(), cwd: absolutePath() });
export type SessionPlace = z.infer<typeof SessionPlace>;

export const DiagnoseCheck = z.object({
  id: z.string(),
  status: z.enum(["ok", "warn", "fail"]),
  textCode: TextCode,
  fixCode: TextCode.optional(),
});
export type DiagnoseCheck = z.infer<typeof DiagnoseCheck>;

/** `AttentionQuestion` with the bounds a plugin's question keeps. */
const PluginQuestion = z.object({
  question: z.string().min(1).max(4000),
  header: z.string().max(300).nullable(),
  multiSelect: z.boolean(),
  options: z
    .array(
      z.object({
        label: z.string().min(1).max(300),
        description: z.string().max(4000).nullable(),
      }),
    )
    .max(20),
});

const PluginAttentionDetail = z.object({
  inputText: z.string(),
  /** FB-83: the agent's own title and description of the request, shown above the input. */
  title: z.string().max(1000).nullable().optional(),
  description: z.string().max(4000).nullable().optional(),
  /** FB-83: `inputText` was already cut where it came from: the hub says so to the user. */
  cut: z.boolean().optional(),
  suggestions: z
    .array(
      z.object({
        suggestionId: z.string().min(1).max(200),
        label: z.string().max(ATTENTION_SUGGESTION_TEXT_MAX),
        scope: z.string().max(64),
        subject: z.string().max(ATTENTION_SUGGESTION_TEXT_MAX).nullable(),
      }),
    )
    .max(20),
  questions: z.array(PluginQuestion).max(10),
});
export type PluginAttentionDetail = z.infer<typeof PluginAttentionDetail>;

/** FB-49 P13: an opaque revision of a request's content; echoed back in its `attention.answer`. */
const PluginRev = z.string().min(1).max(64);

/** `attention.answer` args mirror the API's `AttentionAnswer` (`decision` of the design = `behavior`). */
const AttentionAnswerArgs = z.object({
  key: z.string().min(1).max(200),
  behavior: z.enum(["allow", "deny"]),
  message: z.string().optional(),
  answers: z.record(z.string(), z.string()).optional(),
  suggestionId: z.string().optional(),
  updatedInput: z.record(z.string(), z.unknown()).optional(),
  /** FB-49 P13: the `rev` the request was opened with; absent when it had none. */
  rev: PluginRev.optional(),
});

/**
 * `attention.answer` value: an empty object means the decision reached the agent; `gone` means
 * the plugin no longer holds the request (answered or cancelled there); `failed` means the
 * delivery did not work and the request is still open. A refused answer (a bad suggestion, pins
 * that no longer hold) is a `refused` result, not a value.
 */
const AttentionAnswerValue = z.object({
  gone: z
    .object({
      code: z.string().max(64),
      resolvedBy: z.enum(["elsewhere", "session_end", "interrupt", "reconcile"]),
    })
    .optional(),
  failed: z.object({ why: z.string().max(64) }).optional(),
});

/** The form `subagents.markFalseAlarm` takes, so another one could never be marked. */
const EpisodeId = z.string().regex(/^epi_[0-9A-HJKMNP-TV-Z]{26}$/);

// --- operations (core -> plugin, expect one result) ---------------------------------------

/** Args and value of every op (AD-99). Values are what `result.value` carries on success. */
export const OpSchemas = {
  /** FB-94: `hookPort` is the port the plugin's hooks arrive on (inline plugins only). */
  prepare: {
    args: NoArgs,
    value: z.object({ hookPort: z.number().int().min(0).max(65535).optional() }),
  },
  reconcile: {
    args: z.object({ trigger: z.enum(["start", "wake"]), budgetMs: z.number().int().min(0) }),
    value: z.object({ poll: z.enum(["ok", "failed", "skipped"]) }),
  },
  start: { args: NoArgs, value: NoArgs },
  stop: { args: z.object({ graceMs: z.number().int().min(0) }), value: NoArgs },
  "session.message": {
    args: z.object({
      sessionId: OwnSessionId,
      text: z.string(),
      attachments: Attachments,
      uploadIds: MachineUploadIds,
      origin: z.enum(["user", "watchdog", "meadow"]),
      hubMessageId: z.string(),
      sessionUploads: SessionUploads,
      /** The device that asked (recorded with the answer entry); P6, additive. */
      deviceId: z.string().nullable().optional(),
      commandId: ApiCommandId,
    }),
    value: Delivery,
  },
  "session.interrupt": {
    args: z.object({
      sessionId: OwnSessionId,
      deviceId: z.string().nullable().optional(),
      commandId: ApiCommandId,
    }),
    value: z.object({ delivery: z.string() }),
  },
  "session.stop": {
    args: z.object({
      sessionId: OwnSessionId,
      interrupt: z.boolean(),
      commandId: ApiCommandId,
    }),
    value: NoArgs,
  },
  "session.launch": {
    args: z.object({
      projectRoot: absolutePath(),
      prompt: z.string(),
      attachments: Attachments,
      uploadIds: MachineUploadIds,
      /**
       * FB-94, `proposedIds` packages: the id the hub proposes for the session (a UUID); its
       * upload folder and message records are keyed by it before the launch.
       */
      sessionId: OwnSessionId.optional(),
      sessionUploads: SessionUploads,
      /** FB-94: the hub's id of the first message (`message.composed`). */
      hubMessageId: z.string().optional(),
      title: z.string().optional(),
      model: z.string().optional(),
      effort: EffortLevel.optional(),
      options: Options,
      /** The device that asked (recorded with the answer entry); P6, additive. */
      deviceId: z.string().nullable().optional(),
      commandId: ApiCommandId,
      /**
       * FB-83 R5: the user's answer to the folder-trust question, for a project of another
       * computer (that computer records it). Never sent for a local project.
       */
      trustFolder: z.boolean().optional(),
    }),
    value: z.object({ sessionId: OwnSessionId, agentMessageId: AgentMessageId }),
  },
  "session.continue": {
    args: z.object({
      sessionId: OwnSessionId,
      text: z.string(),
      attachments: Attachments,
      uploadIds: MachineUploadIds,
      model: z.string().optional(),
      effort: EffortLevel.optional(),
      options: Options,
      takeOver: z.boolean().optional(),
      deviceId: z.string().nullable().optional(),
      commandId: ApiCommandId,
      /** FB-94: where the hub found the session, when it did. */
      at: SessionPlace.optional(),
      sessionUploads: SessionUploads,
      hubMessageId: z.string().optional(),
    }),
    value: z.object({ sessionId: OwnSessionId, agentMessageId: AgentMessageId }),
  },
  "session.setModel": {
    /** `null`: back to the agent's default (the plugin resolves it); absent: unchanged. */
    args: z.object({
      sessionId: OwnSessionId,
      model: z.string().min(1).max(100).nullable().optional(),
      effort: EffortLevel.nullable().optional(),
      commandId: ApiCommandId,
    }),
    /** The applied values, as the session wire carries them. */
    value: z.object({
      model: SessionModel.nullable().optional(),
      effort: EffortLevel.nullable().optional(),
      /** The channel that took the switch (P6, additive); the core records a plugin-held switch differently. */
      delivery: z.string().optional(),
    }),
  },
  /** FB-110: offered by the capability `permissionMode.switchRunning`; `mode` is the agent's name. */
  "session.setPermissionMode": {
    args: z.object({
      sessionId: OwnSessionId,
      mode: z.string().min(1).max(64),
      commandId: ApiCommandId,
    }),
    value: z.object({
      /** The mode in effect after the switch; null: taken, but the agent did not say which. */
      mode: z.string().max(64).nullable(),
      /** The channel that took the switch. */
      delivery: z.string().optional(),
    }),
  },
  "attention.answer": { args: AttentionAnswerArgs, value: AttentionAnswerValue },
  /**
   * FB-83: the content of an `onDemand` request. `gone`: the plugin no longer holds this key
   * with this `rev`.
   */
  "attention.detail": {
    args: z.object({ key: z.string().min(1).max(200), rev: PluginRev.optional() }),
    value: z.union([
      z.object({ gone: z.literal(true) }),
      z.object({ detail: PluginAttentionDetail }),
    ]),
  },
  /** FB-83: the manual status ask of a reported subagent; refusals as `refused` results. */
  "subagent.ask": {
    args: z.object({ sessionId: OwnSessionId, agentId: z.string().min(1).max(200) }),
    value: Delivery,
  },
  /** FB-83: marks (or unmarks) a flagged episode of a reported subagent as a false alarm. */
  "subagent.falseAlarm": {
    args: z.object({
      sessionId: OwnSessionId,
      agentId: z.string().min(1).max(200),
      episodeId: EpisodeId,
      value: z.boolean(),
    }),
    value: NoArgs,
  },
  "conversation.page": {
    args: z.object({
      sessionId: OwnSessionId,
      agentId: z.string().optional(),
      before: z.string().optional(),
      after: z.string().optional(),
      limit: z.number().int().min(1).max(500),
      /** FB-94: where the hub found the session. */
      at: SessionPlace.optional(),
      /** FB-94: the hub's own records of the session. */
      hub: HubRecords.optional(),
    }),
    value: ConversationPage.extend({
      /**
       * FB-94: a title the plugin holds in memory and never reported with the session; the hub
       * shows it when the session has no title of its own.
       */
      heldTitle: z.string().nullable().optional(),
    }),
  },
  "conversation.outline": {
    args: z.object({
      sessionId: OwnSessionId,
      q: z.string().optional(),
      /** FB-94: as for `conversation.page`. */
      at: SessionPlace.optional(),
      hub: HubRecords.optional(),
    }),
    value: ConversationOutline,
  },
  "history.list": {
    args: z.object({
      projectRoot: absolutePath(),
      cursor: z.string().optional(),
      limit: z.number().int().min(1).max(200),
      /**
       * FB-94: folders under the root, besides the root, where the hub knows sessions of this
       * provider ran (ignored folders are left out). An agent that lists by folder reads them too.
       */
      folders: z.array(absolutePath()).optional(),
    }),
    value: z.object({ items: z.array(HistoryEntry), nextCursor: z.string().nullable() }),
  },
  "commands.list": {
    args: z.union([
      z.object({ sessionId: OwnSessionId }),
      // `refresh` (FB-84): a user's retry lists again at once, past the back-off.
      z.object({
        projectRoot: absolutePath(),
        refresh: z.boolean().optional(),
        /**
         * FB-95: the core knows the user trusts this folder (answered through the hub). Absent
         * or false: the plugin may still trust it by its own records; else it lists without the
         * project's own settings, so no hook or MCP server of an unasked folder runs.
         */
        trusted: z.boolean().optional(),
        /**
         * FB-83 R6, `ownsProjects` packages: the agent of the other computer whose list to read;
         * absent: its first one.
         */
        agent: ProviderId.optional(),
        /**
         * FB-83 R7, `ownsProjects` packages: the session of the chat that asks, one the hub over
         * there may list no more; its agent is the one to read. Not named `sessionId`, which
         * tells this variant from the first.
         */
        forSessionId: OwnSessionId.optional(),
      }),
    ]),
    value: SessionCommands,
  },
  "models.list": {
    args: z.object({
      projectRoot: absolutePath(),
      refresh: z.boolean().optional(),
      /** FB-95: as for `commands.list`. */
      trusted: z.boolean().optional(),
      /** FB-83 R6: as for `commands.list`. */
      agent: ProviderId.optional(),
      /** FB-83 R6: the session of the chat that asks; its agent is the one to read. */
      sessionId: OwnSessionId.optional(),
    }),
    value: ProjectModels,
  },
  "launch.describe": {
    args: z.object({ projectRoot: absolutePath() }),
    value: z.object({
      available: z.boolean(),
      reasonCode: TextCode.optional(),
      options: z.array(OptionDescriptor),
      /**
       * FB-95: a launch is possible but known to fail or likely to (`signed_out`). The words are
       * the plugin's text `launch.warning.<code>`. Never blocks a launch.
       */
      warningCode: TextCode.optional(),
      /**
       * FB-95: `ask` when the agent runs code from the project's own files (hooks, MCP servers)
       * and the user has not trusted this folder yet; the hub then asks once per project. Absent
       * or `trusted`: no question. The words are the plugin's text `launch.trust.explain`.
       */
      folderTrust: z.enum(["trusted", "ask"]).optional(),
    }),
  },
  "usage.refresh": { args: NoArgs, value: UsageSnapshot.nullable() },
  "session.contextDetail": {
    args: z.object({ sessionId: OwnSessionId }),
    value: z.object({ categories: z.array(ContextCategory) }).nullable(),
  },
  diagnose: { args: NoArgs, value: z.object({ checks: z.array(DiagnoseCheck) }) },
  /**
   * FB-83 R5: what the other computer knows of a command this hub passed on. The value's
   * `response` carries the ids of this hub (the plugin maps them).
   */
  "command.outcome": {
    args: z.object({ commandId: CommandId }),
    value: CommandOutcomeResult,
  },
  /** FB-104, `ownsProjects` packages: `GET /folders` of the other computer. */
  "folders.list": {
    args: z.object({ path: z.string().max(4096).optional(), hidden: z.boolean().optional() }),
    value: FolderListing,
  },
  /**
   * FB-104, `ownsProjects` packages: registers a folder of the other computer as a project. The
   * project is reported (`projects.report`) before the op answers, under `remoteId`.
   */
  "project.register": {
    args: z.object({
      commandId: CommandId,
      path: z.string().min(1).max(4096),
      name: ProjectName.optional(),
      color: z.string().optional(),
      shape: SlimeShape.optional(),
    }),
    value: z.object({ remoteId: z.string().min(1).max(128) }),
  },
  /** FB-104, `ownsProjects` packages: asks the other computer's user for rights. */
  "rights.request": { args: z.object({ rights: DeviceRights.min(1) }), value: NoArgs },
  /**
   * FB-116, `machine` packages: a one-time code of the other computer that pairs a browser of
   * the user there. The value is a secret: it goes into the command's answer and nowhere else.
   */
  "pairing.create": {
    args: NoArgs,
    value: z.object({
      code: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/),
    }),
  },
  /**
   * FB-83 R6, `machine` packages: a one-time way to move a file between the two computers. The
   * plugin listens on `127.0.0.1:port`; the core sends one request there with the ticket in
   * `BYTES_TICKET_HEADER` and pipes the body through, so no file is held in memory or on disk.
   * The ticket (256 random bits, base64url) is good for 60 s and one request.
   */
  "bytes.open": {
    args: BytesOpenArgs,
    value: z.object({
      port: z.number().int().min(1).max(65_535),
      ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    }),
  },
  /** FB-83 R6, `machine` packages: the files shared in a session of the other computer. */
  "artifacts.list": {
    args: z.object({ sessionId: OwnSessionId }),
    value: z.object({ items: z.array(Artifact).max(PROVIDER_V2_LIMITS.artifactItems) }),
  },
  /**
   * FB-94: what the plugin has seen of its sources, for its own `diagnose` in `agent-hub doctor`
   * (`GET /admin/v1/census`, asked of the unprefixed provider). One JSON object of names, keys,
   * counts and times: never paths, titles or content.
   */
  census: { args: NoArgs, value: z.record(z.string(), z.unknown()) },
  /** FB-83 R6, `machine` packages: drops a file this hub uploaded there and did not send. */
  "upload.remove": {
    args: z.object({ uploadId: UploadId, sessionId: OwnSessionId.optional() }),
    value: NoArgs,
  },
} as const;
export type OpName = keyof typeof OpSchemas;
export type OpArgs<O extends OpName> = z.infer<(typeof OpSchemas)[O]["args"]>;
export type OpValue<O extends OpName> = z.infer<(typeof OpSchemas)[O]["value"]>;

/** One stored session of the plugin as `sessions.seed` hands it back (own, unprefixed id). */
export const StoredOwnSession = z.object({
  sessionId: OwnSessionId,
  cwd: z.string(),
  title: z.string().nullable(),
  origin: Origin,
  kind: z.string().nullable(),
  state: SessionState,
  stateSince: Time,
  waitingFor: z.string().nullable(),
  live: z.boolean(),
  pid: z.number().int().nullable(),
  holder: Holder,
  endReason: EndReason.nullable(),
  startedAt: Time.nullable(),
  /** FB-113: the stored first start of the conversation; absent: none stored. */
  createdAt: Time.nullable().optional(),
  lastActivityAt: Time,
  lastTurnEndAt: Time.nullable(),
  alert: z.string().nullable(),
  alertAt: Time.nullable(),
  backgroundId: z.string().nullable(),
  backgroundState: z.string().nullable(),
  prompted: z.boolean().nullable(),
  firstSeenAt: Time,
  /** P4b-2a: the removal time (a ghost drop or a user removal); null while shown. */
  removedAt: Time.nullable().optional(),
  /** P4b-2a: the stored activity (kind, tool, since). */
  activityKind: ActivityKind.optional(),
  activitySince: Time.optional(),
  currentTool: z.string().nullable().optional(),
  /** P4b-2b: the core's placement of the session, so the plugin rebuilds a full record without membership I/O. */
  projectId: z.string().optional(),
  relativeCwd: z.string().optional(),
  /** P4b-2b: the stored warning (`continued_in_hub`, ...). */
  warning: z.string().nullable().optional(),
  /** P4b-2b: when the plugin last heard of the session from its hooks, as `lastHookAt` stored it. */
  lastHookAt: Time.nullable().optional(),
});
export type StoredOwnSession = z.infer<typeof StoredOwnSession>;

// --- notes (core -> plugin, one-way) -------------------------------------------------------

export const NoteSchemas = {
  welcome: z.object({
    api: z.literal(2),
    coreVersion: z.string(),
    locale: z.string(),
    projects: z.array(ProjectInfo),
    options: z.record(z.string(), z.unknown()),
    /** The plugin's own storage (AD-105): key -> JSON value. */
    storage: z.record(z.string(), z.unknown()),
    /**
     * FB-94: a private folder for the plugin's files, made by the core (`<home>/plugins/<id>`;
     * the hub's home for a first-party package that says `dataDir: "home"`). Absent for an
     * instance (another computer) and when it could not be made.
     */
    dataDir: z.string().optional(),
    /** FB-94: the hub's upload store: the paths of delivered attachments lie inside it. */
    uploadsDir: z.string().optional(),
    /** FB-94: how long the hub keeps an uploaded file, in hours. */
    uploadsTtlHours: z.number().min(0).optional(),
    /** FB-94: a development core (`AGENT_HUB_DEV`). */
    dev: z.boolean().optional(),
  }),
  "projects.set": z.object({ projects: z.array(ProjectInfo) }),
  "session.forget": z.object({ sessionId: OwnSessionId }),
  /**
   * FB-83: the user saw the session's turn end here; sent to an `ownsProjects` package only, which
   * passes it on. A plugin may ignore it.
   */
  "session.seen": z.object({ sessionId: OwnSessionId, turnEndAt: Time }),
  "conversation.watch": z.object({ sessionId: OwnSessionId, on: z.boolean() }),
  /**
   * The plugin's own stored sessions (P4b-1), persisted metadata only, chunked: sent after
   * `welcome` and before `prepare` (inline) or `start` (worker); `done` on the last chunk (one
   * empty chunk with `done: true` when there are none). A plugin may ignore it.
   */
  "sessions.seed": z.object({
    sessions: z.array(StoredOwnSession).max(PROVIDER_V2_LIMITS.batchItems),
    done: z.boolean(),
  }),
  /**
   * P4b-3: the core could not apply these sessions' last `session.batch` items (a throwing item,
   * or the whole batch): send each of them again, whole. Asked once per session until an apply of
   * it succeeds, never while the core stops. A plugin may ignore it.
   */
  "sessions.resend": z.object({
    sessionIds: z.array(OwnSessionId).min(1).max(PROVIDER_V2_LIMITS.batchItems),
  }),
  /**
   * FB-116: the roads to the other computer as the core has them now; sent to a `machine` package
   * only, when they change and after `road.refused`. `origin` is its own address, null without one.
   */
  "roads.set": z.object({ origin: z.string().nullable(), roads: z.array(ViaRoad).max(16) }),
} as const;
export type NoteName = keyof typeof NoteSchemas;
export type NoteArgs<N extends NoteName> = z.infer<(typeof NoteSchemas)[N]>;

// --- events (plugin -> core) ---------------------------------------------------------------

/** What a session's wire shows in place of the stored values (memory only; P4b-1). */
const SessionDisplay = z.object({
  title: z.string().nullable().optional(),
  state: SessionState.optional(),
  waitingFor: z.string().max(64).nullable().optional(),
  stateSince: Time.optional(),
  activity: z
    .object({ kind: ActivityKind, tool: z.string().max(256).nullable(), since: Time })
    .optional(),
});

/**
 * `session.upsert`: absent field = unchanged, `null` = cleared (title, waitingFor, pid, activity,
 * model, effort, context, suggestion, toolErrorAt, endReason). The first upsert of a session needs `cwd` and
 * `state` (the core checks that). `ended` and `asleep` normally travel as `session.ended`.
 */
const SessionUpsert = z.object({
  sessionId: OwnSessionId,
  cwd: absolutePath().max(4096).optional(),
  state: SessionState.optional(),
  waitingFor: z.string().max(64).nullable().optional(),
  activity: z
    .object({ kind: ActivityKind, tool: z.string().max(256).nullable() })
    .nullable()
    .optional(),
  title: z.string().nullable().optional(),
  pid: z.number().int().positive().nullable().optional(),
  /** Absent with a `state`: `asleep`/`ended` mean not live, any other state means live (FB-49 P2). */
  live: z.boolean().optional(),
  origin: Origin.optional(),
  holder: Holder.optional(),
  steer: SteerCapabilities.optional(),
  model: SessionModel.nullable().optional(),
  effort: EffortLevel.nullable().optional(),
  effortSource: z.enum(["default", "chosen"]).optional(),
  /** FB-110: the permission mode, under the agent's own name; memory only, like `model`. */
  permissionMode: z.string().max(64).nullable().optional(),
  /**
   * FB-94: what the session's running process really uses, as it reports it. It wins over `model`
   * and `effort` (what the plugin last read of the session); `null`: no process reports any
   * more. Memory only; the hub composes it with the effort the user chose.
   */
  applied: z
    .object({ model: SessionModel.nullable(), effort: EffortLevel.nullable() })
    .nullable()
    .optional(),
  backgroundTasks: z.array(BackgroundTask).optional(),
  toolErrorAt: Time.nullable().optional(),
  context: SessionContext.nullable().optional(),
  /** FB-115: the proposed next message; memory only. Clear it (null) when a turn starts. */
  suggestion: SessionSuggestion.nullable().optional(),
  endReason: EndReason.nullable().optional(),
  warning: z.string().nullable().optional(),
  startedAt: Time.nullable().optional(),
  /**
   * FB-113: when the conversation was first started (not the current run), read from the
   * conversation itself. The first value stays; absent or null: nothing changes.
   */
  createdAt: Time.nullable().optional(),
  /** Fact time; replaces the receive time for the core's derived times (P4b-1). */
  at: Time.optional(),
  /** Explicit times win over the ones the core derives from a state or activity change. */
  stateSince: Time.optional(),
  activitySince: Time.optional(),
  lastActivityAt: Time.optional(),
  lastTurnEndAt: Time.nullable().optional(),
  alert: z.string().max(64).nullable().optional(),
  alertAt: Time.nullable().optional(),
  kind: z.string().max(64).nullable().optional(),
  backgroundId: z.string().max(256).nullable().optional(),
  backgroundState: z.string().max(64).nullable().optional(),
  prompted: z.boolean().optional(),
  /** `true`: hide a not-live session as a ghost (ignored while live); `false`: un-remove it. */
  removed: z.boolean().optional(),
  /**
   * P4b-2b: the agent started work at this time, learnt late (a turn while the link was down). A
   * removal older than it is cleared; a newer one, which the plugin cannot know of, stays.
   */
  workedAt: Time.optional(),
  /**
   * P4b-2b: the hub launched, continued or hosts this session (FB-50: the user chose it), so a
   * first upsert is placed even inside an ignored folder. Read only at first sight.
   */
  hubOwned: z.boolean().optional(),
  /** P4b-2b: when the plugin last got a hook of the session; stored, handed back in the seed. */
  lastHookAt: Time.nullable().optional(),
  /**
   * FB-83, from an `ownsProjects` package only (ignored from any other): the project the session
   * belongs to, as its `projects.report` named it. The core places the session there and never
   * reads `cwd` as a path of its own computer.
   */
  projectRemoteId: z.string().min(1).max(128).optional(),
  /** FB-83, `ownsProjects` only: `cwd` relative to the project root, as the other computer says. */
  relativeCwd: z.string().max(4096).optional(),
  /**
   * FB-83, `ownsProjects` only: the user removed the session from the list on that computer. It is
   * removed here too, also while it is live and resting; work clears it, as any removal.
   */
  removedByUser: z.boolean().optional(),
  /**
   * FB-83 R6, `machine` packages: files shared in the session on that computer. Kept in memory
   * only; no artifact event comes from another computer.
   */
  artifactCount: z.number().int().min(0).optional(),
  /**
   * FB-83, `ownsProjects` only: the turn end already seen on that computer. Read only at first
   * sight; afterwards the seen mark is this hub's own.
   */
  seenTurnEndAt: Time.optional(),
  /** Shown on the wire, never stored; `null` clears it. */
  display: SessionDisplay.nullable().optional(),
});

/**
 * FB-83: one project of another computer. `root` is a path of that computer: the core keeps it as
 * an opaque string (AD-119). Name, colour, shape and `active` are copied once, at first sight.
 */
export const ReportedProject = z.object({
  remoteId: z.string().min(1).max(128),
  root: absolutePath().max(4096),
  name: z.string().min(1).max(64),
  color: z.string().regex(/^#[0-9A-F]{6}$/),
  shape: z.string().max(32),
  ignoredFolders: z.array(z.string().max(256)).max(32),
  active: z.boolean(),
});
export type ReportedProject = z.infer<typeof ReportedProject>;

const SessionEnded = z.object({
  sessionId: OwnSessionId,
  state: z.enum(["asleep", "ended"]),
  endReason: EndReason.optional(),
});

/**
 * FB-49 P12: the bounds of the attention, subagent and turn events. The core drops an event over
 * them (`provider_event_invalid`), so a plugin author sees the same limits the core applies.
 */
const PluginKey = z.string().min(1).max(200);
const PluginToolName = z.string().min(1).max(256);
/** A SHA-256 as lower-case hex. */
const PromptHash = z.string().regex(/^[0-9a-f]{64}$/);

const AttentionOpen = z
  .object({
    key: PluginKey,
    sessionId: OwnSessionId,
    agentId: z.string().min(1).max(200).optional(),
    kind: z.enum(["permission", "question"]),
    toolName: PluginToolName,
    toolUseId: z.string().min(1).max(200).optional(),
    answerable: z.boolean(),
    /** A code from the plugin's texts naming where it can be answered (AD-114). */
    answerAtCode: TextCode.nullable().optional(),
    /**
     * FB-49 P13: an opaque revision (at most 64 characters). The core echoes it as `rev` in the
     * `attention.answer` of this request, so a plugin can refuse an answer meant for earlier content
     * under a reused key. Part of what makes a request "the same content": another `rev` under the
     * same key is another request. Absent: nothing changes and no `rev` is sent.
     */
    rev: PluginRev.optional(),
    /** Content-bearing: kept only while open (AD-18 exception). Absent with `onDemand`. */
    detail: PluginAttentionDetail.optional(),
    /**
     * FB-83: the content is not sent. The core asks `attention.detail` when a client reads or
     * answers the request and keeps none of it. `rev` is then required: it alone says whether the
     * content under a key is still the same.
     */
    onDemand: z.literal(true).optional(),
  })
  .refine((open) => (open.detail === undefined) === (open.onDemand === true), {
    message: "exactly one of detail and onDemand",
  })
  .refine((open) => open.onDemand !== true || open.rev !== undefined, {
    message: "onDemand needs rev",
  });

/** FB-83: one subagent of another watchdog's verdict; the core adds the session and project. */
const ReportedSubagent = SubagentSummary.omit({ sessionId: true, projectId: true }).extend({
  agentId: z.string().min(1).max(200),
  parentToolUseId: z.string().min(1).max(200).nullable(),
  activity: z.object({
    kind: z.string().min(1).max(64),
    since: Time,
    tool: z.string().max(256).nullable(),
  }),
  inTool: z
    .object({ name: z.string().min(1).max(256), since: Time, cpuActive: z.boolean() })
    .nullable(),
  episode: SubagentEpisode.extend({ episodeId: EpisodeId }).nullable(),
});
export type ReportedSubagent = z.infer<typeof ReportedSubagent>;

/** Data of every event (AD-99). */
export const EventSchemas = {
  "session.upsert": SessionUpsert,
  "session.ended": SessionEnded,
  /**
   * FB-83: the projects of another computer, from an `ownsProjects` package only. With
   * `complete: true` the list is all of them: a project of this provider that is not in it is
   * deleted here, with its sessions. Sent only from a picture read from that computer.
   */
  "projects.report": z.object({
    projects: z.array(ReportedProject).max(PROVIDER_V2_LIMITS.batchItems),
    complete: z.boolean(),
  }),
  /**
   * Several session facts of one signal: one transaction, one metrics origin, one event against
   * the flood counter (P4b-1). `settle: true` attributes it to `reconcile` while the core reconciles.
   */
  "session.batch": z.object({
    origin: z
      .object({
        source: z.string().min(1).max(64),
        at: Time,
        settle: z.boolean().optional(),
        /** `false`: not freshness-sampled (metrics see the batch as an unsampled signal); P4b-2b. */
        sampled: z.boolean().optional(),
      })
      .optional(),
    items: z
      .array(z.union([z.object({ upsert: SessionUpsert }), z.object({ ended: SessionEnded })]))
      .max(PROVIDER_V2_LIMITS.batchItems),
  }),
  "turn.started": z.object({
    sessionId: OwnSessionId,
    at: Time,
    promptHash: PromptHash.optional(),
  }),
  "turn.ended": z.object({
    sessionId: OwnSessionId,
    at: Time,
    promptHash: PromptHash.optional(),
    /** FB-94: `false`: the session's own `lastTurnEndAt` says what is unseen; do not set it. */
    mark: z.boolean().optional(),
  }),
  /**
   * FB-94: the text of the hub message `hubMessageId` reaches the agent as one with this SHA-256
   * (the plugin added to it, e.g. a block naming the files). Sent before the text is handed over,
   * so the turn it opens is known as the hub's. Absent: the agent gets the text as the op had it.
   */
  "message.composed": z.object({
    sessionId: OwnSessionId,
    hubMessageId: z.string().min(1).max(200),
    promptHash: PromptHash,
  }),
  "subagent.upsert": z.object({
    sessionId: OwnSessionId,
    agentId: PluginKey,
    agentType: z.string().min(1).max(128).optional(),
    shape: SubagentShape.optional(),
    parentToolUseId: z.string().min(1).max(200).optional(),
    state: z.enum(["running", "finished"]),
    endReason: SubagentEndReason.optional(),
    openTool: PluginToolName.nullable().optional(),
  }),
  "subagent.sign": z.object({
    sessionId: OwnSessionId,
    agentId: PluginKey,
    kind: z.enum(["event", "output", "cpu"]),
    at: Time,
    toolBusy: z.boolean().optional(),
  }),
  /**
   * FB-83: finished verdicts of the agent's own watchdog (capability `subagents.reported`).
   * `complete`: the list replaces what was held for this session; else it adds to it.
   */
  "subagent.report": z.object({
    sessionId: OwnSessionId,
    summaries: z.array(ReportedSubagent).max(PROVIDER_V2_LIMITS.batchItems),
    complete: z.boolean(),
  }),
  "attention.open": AttentionOpen,
  "attention.update": z.object({
    key: PluginKey,
    answerable: z.boolean().optional(),
    answerAtCode: TextCode.nullable().optional(),
  }),
  "attention.resolved": z.object({
    key: PluginKey,
    by: z.enum(["elsewhere", "gone"]),
    decision: z.enum(["allow", "deny"]).optional(),
  }),
  /** A nudge only; the core reads the new items with `conversation.page{after}`. */
  "conversation.changed": z.object({
    sessionId: OwnSessionId,
    agentId: z.string().optional(),
    reset: z.boolean().optional(),
  }),
  "artifact.shared": z.object({
    sessionId: OwnSessionId,
    path: z.string(),
    title: z.string(),
    note: z.string().optional(),
    /** Idempotency key (e.g. a tool-use id): a replayed share with the same key adds nothing. */
    key: z.string().min(1).max(200).optional(),
  }),
  "usage.updated": UsageSnapshot,
  notice: ProviderNotice.extend({ active: z.boolean() }),
  /** FB-83: accepted from a `machine` package only. */
  "link.changed": MachineLinkStatus,
  /**
   * FB-116: accepted from a `machine` package only. A gateway of the road through `via` (core
   * ids) refused: the core signs in there anew and sends `roads.set`.
   */
  "road.refused": z.object({ via: z.array(z.string().max(64)).min(1).max(3) }),
  /**
   * FB-83 R5: accepted from a `machine` package only. Replaces the texts of its `hello`: those
   * of the other computer's plugins (option and trust labels) are known only once linked.
   */
  "texts.changed": z.object({ texts: TextCatalogue }),
  "capabilities.changed": z.object({ capabilities: ProviderCapabilities }),
  /** Metadata only (AD-18, AD-105); JSON value at most `storageValueBytes`. */
  "storage.put": z.object({ key: z.string().min(1).max(200), value: z.unknown() }),
  "storage.delete": z.object({ key: z.string().min(1).max(200) }),
  /**
   * The hub load budget. `cpuMs`: one run of a child of the plugin and its CPU (`null`: not
   * measured); `events`: signals of the agent the plugin took in (FB-94). The hub's own weekly
   * figures count those of first-party plugins only.
   */
  "load.sample": z.object({
    cpuMs: z.number().min(0).nullable().optional(),
    events: z.number().int().min(1).optional(),
  }),
  /**
   * FB-94: a part of `Health`, merged over what the core holds; the core publishes
   * `health.updated` unless `quiet` (a change clients need not hear of at once, e.g. the time of
   * the last poll). `remote` is the core's own and ignored. From a first-party package only:
   * `Health` has the fields of the first agent; others show a `notice`.
   */
  "health.changed": z.object({
    health: Health.partial(),
    quiet: z.boolean().optional(),
    /** What caused it, for the freshness figures. */
    cause: z.object({ source: z.string().min(1).max(64), at: Time }).optional(),
  }),
  /** FB-94: the session's commands were listed again; a client reads them when it wants them. */
  "commands.changed": z.object({ sessionId: OwnSessionId, fetchedAt: Time }),
  /**
   * FB-94: one line of the hub's log. A string value is kept only when it is a code (`LOG_CODE`:
   * no spaces, no path separators), so a line never carries text or paths; any other string field
   * is dropped. Lines of a plugin that is not first-party are written as `plugin_log` with
   * `provider` and `pluginEvent`, at most `logLinesPer10s`.
   */
  log: z.object({
    level: z.enum(["debug", "info", "warn", "error"]),
    event: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    fields: z
      .record(
        z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/),
        z.union([z.string().max(4096), z.number(), z.boolean(), z.null()]).optional(),
      )
      .refine((fields) => Object.keys(fields).length <= PROVIDER_V2_LIMITS.logFields, {
        message: "too many fields",
      })
      .optional(),
  }),
} as const;
export type EventName = keyof typeof EventSchemas;
export type EventData<E extends EventName> = z.infer<(typeof EventSchemas)[E]>;

/** FB-94: what a string value of a `log` field may look like. */
export const LOG_CODE = /^[A-Za-z0-9_.:,+-]{0,128}$/;

// --- envelope ------------------------------------------------------------------------------

export const OpMessage = z.object({
  t: z.literal("op"),
  id: z.number().int(),
  op: z.string(),
  args: z.record(z.string(), z.unknown()),
});
export type OpMessage = z.infer<typeof OpMessage>;

export const NoteMessage = z.object({
  t: z.literal("note"),
  op: z.string(),
  args: z.record(z.string(), z.unknown()),
});
export type NoteMessage = z.infer<typeof NoteMessage>;

export const HelloMessage = z.object({ t: z.literal("hello"), manifest: Manifest });
export type HelloMessage = z.infer<typeof HelloMessage>;

export const ResultMessage = z.discriminatedUnion("ok", [
  z.object({
    t: z.literal("result"),
    id: z.number().int(),
    ok: z.literal(true),
    value: z.unknown().optional(),
  }),
  z.object({
    t: z.literal("result"),
    id: z.number().int(),
    ok: z.literal(false),
    code: z.string(),
    message: z.string().optional(),
    details: z.record(z.string(), z.unknown()).optional(),
    retryable: z.boolean().optional(),
  }),
]);
export type ResultMessage = z.infer<typeof ResultMessage>;

export const EventMessage = z.object({
  t: z.literal("event"),
  ev: z.string(),
  data: z.record(z.string(), z.unknown()),
});
export type EventMessage = z.infer<typeof EventMessage>;

export const CoreToPlugin = z.union([OpMessage, NoteMessage]);
export type CoreToPlugin = z.infer<typeof CoreToPlugin>;
export const PluginToCore = z.union([HelloMessage, ResultMessage, EventMessage]);
export type PluginToCore = z.infer<typeof PluginToCore>;

// --- runtime helper ------------------------------------------------------------------------

/** Throw it from an op handler to return `{ok:false, code, ...}`; any other throw is `internal`. */
export class ProviderError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;
  readonly retryable?: boolean;
  constructor(
    code: ProviderErrorCode | (string & {}),
    message?: string,
    extra: { details?: Record<string, unknown>; retryable?: boolean } = {},
  ) {
    super(message ?? code);
    this.name = "ProviderError";
    this.code = code;
    this.details = extra.details;
    this.retryable = extra.retryable;
  }
}

/** A transport's end as the plugin sees it: send to the core, receive from the core. */
export interface ProviderChannel {
  send(message: PluginToCore): void;
  onMessage(handler: (message: CoreToPlugin) => void): void;
}

/** What `defineProvider()` returns and a plugin file default-exports. */
export interface ProviderModule {
  readonly api: 2;
  connect(channel: ProviderChannel): void;
}

export interface ProviderContext {
  emit<E extends EventName>(ev: E, data: EventData<E>): void;
}

export interface ProviderDefinition {
  manifest: Manifest;
  ops?: {
    [O in OpName]?: (args: OpArgs<O>, ctx: ProviderContext) => OpValue<O> | Promise<OpValue<O>>;
  };
  notes?: { [N in NoteName]?: (args: NoteArgs<N>, ctx: ProviderContext) => void | Promise<void> };
}

/**
 * Builds the plugin side of the envelope: `hello` on connect, op dispatch with error mapping
 * (`ProviderError` keeps its code, an unknown op is `unknown_op`, any other throw is `internal`),
 * note dispatch, and `ctx.emit`. It does not validate arguments or events: the core does (P2).
 */
export function defineProvider(def: ProviderDefinition): ProviderModule {
  return {
    api: 2,
    connect(channel) {
      const ctx: ProviderContext = {
        emit: (ev, data) => channel.send({ t: "event", ev, data: data as Record<string, unknown> }),
      };
      const ops = (def.ops ?? {}) as Record<
        string,
        ((a: unknown, c: ProviderContext) => unknown) | undefined
      >;
      const notes = (def.notes ?? {}) as Record<
        string,
        ((a: unknown, c: ProviderContext) => unknown) | undefined
      >;
      channel.onMessage((message) => {
        if (message.t === "note") {
          const handler = Object.hasOwn(notes, message.op) ? notes[message.op] : undefined;
          if (handler) {
            void Promise.resolve()
              .then(() => handler(message.args, ctx))
              .catch(() => {});
          }
          return;
        }
        const { id } = message;
        const handler = Object.hasOwn(ops, message.op) ? ops[message.op] : undefined;
        if (!handler) {
          channel.send({ t: "result", id, ok: false, code: "unknown_op" });
          return;
        }
        const failInternal = () => {
          try {
            channel.send({ t: "result", id, ok: false, code: "internal" });
          } catch {
            // The channel is gone; nothing more to do.
          }
        };
        void Promise.resolve()
          .then(() => handler(message.args, ctx))
          .then(
            (value) => channel.send({ t: "result", id, ok: true, value }),
            (error: unknown) => {
              if (!(error instanceof ProviderError))
                return channel.send({ t: "result", id, ok: false, code: "internal" });
              channel.send({
                t: "result",
                id,
                ok: false,
                code: error.code,
                message: error.message,
                ...(error.details ? { details: error.details } : {}),
                ...(error.retryable === undefined ? {} : { retryable: error.retryable }),
              });
            },
          )
          .catch(failInternal);
      });
      channel.send({ t: "hello", manifest: def.manifest });
    },
  };
}
