/**
 * The description of API v1: every HTTP route, command, event and socket frame. It describes and
 * does not enforce: the core decides rights itself (`packages/core/src/api/access.ts`), and tests
 * compare the core with these tables. `openapi.json` and `docs/interface/reference.md` are
 * generated from them by `npm run contract:check`. Summaries are read by the authors of other
 * interfaces, so they say what a call does and when to use it.
 */
import { z } from "zod";
import { ArtifactEventData, ArtifactList } from "./artifacts.ts";
import {
  ATTENTION_LIST_LIMIT,
  Attention,
  AttentionAnswer,
  AttentionAnswerAccepted,
  AttentionEventData,
  AttentionList,
} from "./attention.ts";
import { CommandOutcomeQuery, CommandOutcomeResult } from "./command-outcomes.ts";
import * as C from "./commands.ts";
import {
  AuthChallengeRequest,
  AuthChallengeResponse,
  AuthTokenRequest,
  AuthTokenResponse,
  DevicesList,
  PairRequest,
  PairResponse,
} from "./devices.ts";
import type { ErrorCode } from "./errors.ts";
import {
  AuthFrame,
  CloseCodes,
  DevicePairedData,
  DeviceRevokedData,
  DeviceUpdatedData,
  EventEnvelope,
  type EventType,
  EventTypes,
  HealthUpdatedData,
  HubUpdatedData,
  ProjectRegisteredData,
  ProjectRemovedData,
  ProjectUpdatedData,
  ReadyFrame,
  ResyncFrame,
  SessionAddedData,
  SessionRemovedData,
  SessionUpdatedData,
} from "./events.ts";
import { FolderListing } from "./folders.ts";
import { GATEWAY_MAX_STEPS, GATEWAY_TOKEN_HEADER, LinkedComputers } from "./gateway.ts";
import { MachineDiscovery, MachineList } from "./machines.ts";
import { CORE_CONTROL_FEATURE, CORE_GATEWAY_FEATURE, Meta } from "./meta.ts";
import { TrendMetrics, WeeklyMetrics } from "./metrics.ts";
import {
  PairRequestCreate,
  PairRequestCreated,
  PairRequestList,
  PairRequestProof,
  PairRequestRevealed,
  PairRequestStatus,
} from "./pair-requests.ts";
import { ProjectModels } from "./project-models.ts";
import {
  ProjectLaunch,
  ProviderUpdatedData,
  ProviderUsageData,
  SessionContextDetail,
  UsageSnapshot,
} from "./providers.ts";
import { PushKey, RemoteAccess } from "./remote.ts";
import { SessionCommands, SessionCommandsChangedEventData } from "./session-commands.ts";
import { HISTORY_LIMIT, ProjectHistory } from "./sessions.ts";
import { Snapshot } from "./snapshot.ts";
import {
  CONVERSATION_OUTLINE_LIMITS,
  CONVERSATION_PAGE_LIMIT,
  ConversationFrame,
  ConversationOutline,
  ConversationPage,
  MAX_SUBSCRIPTIONS_PER_SOCKET,
  SubscribeFrame,
  SubscriptionFrame,
  UnsubscribeFrame,
} from "./steer.ts";
import { UpdateStatus, UpdatesChangedData } from "./updates.ts";
import { UPLOAD_LIMITS, Upload } from "./uploads.ts";
import { SubagentEventData, WatchdogLoggedEventData, WatchdogLogPage } from "./watchdog.ts";

/** The command names, `CommandNames` of `commands.ts`. */
const N = C.CommandNames;

/** The groups of the reference, in reading order. */
export const TOPICS = {
  signIn: "Pairing and sign-in",
  live: "Snapshot and live data",
  conversations: "Conversations",
  agents: "Starting and steering agents",
  requests: "Permission requests and questions",
  subagents: "Subagents",
  projects: "Projects and folders",
  files: "Files and artifacts",
  providers: "Agent providers",
  devices: "Devices",
  machines: "Other computers",
  phone: "Remote address and phone notifications",
  updates: "Updates and metrics",
} as const;
export type Topic = keyof typeof TOPICS;

/**
 * Who may call. `public`: anyone, without a token. `person`: a browser or app of the user.
 * `core`: also another hub that was paired with the role `core`. `core:projects`: such a hub
 * only after the user granted it the right `projects`; `core:gateway`: the same with `gateway`.
 */
export type ApiAccess = "public" | "core" | "core:projects" | "core:gateway" | "person";

/** Error codes by the HTTP status they come with. */
export type ApiErrors = Readonly<Partial<Record<number, readonly ErrorCode[]>>>;

export interface RouteSpec {
  summary: string;
  topic: Topic;
  /** `device`: `Authorization: Bearer <token>`; `none`: no token. */
  auth: "none" | "device";
  access: ApiAccess;
  /** The `:name` parts of the path. */
  params?: z.ZodObject;
  /** Query values as they are written in the address (all strings). */
  query?: z.ZodObject;
  /** The JSON request body. */
  body?: z.ZodType;
  /** Bytes instead of JSON, described in words. */
  raw?: { request?: string; response?: string };
  /** Request headers besides `Authorization`. */
  headers?: Readonly<Record<string, string>>;
  /** The JSON answer; absent when the answer is bytes or empty. */
  result?: z.ZodType;
  /** The status of success; 200 when absent. */
  status?: number;
  /** Besides `COMMON_ERRORS`. */
  errors: ApiErrors;
  /** A value of `Meta.features` the core must report for the route to exist. */
  feature?: string;
}

export interface CommandSpec {
  summary: string;
  topic: Topic;
  access: Exclude<ApiAccess, "public">;
  /** The request body, `commandId` included. */
  body: z.ZodType;
  /** The body of the 200 answer. */
  accepted: z.ZodType;
  /** A valid body without its `commandId`. */
  example: Readonly<Record<string, unknown>>;
  /** Besides `COMMON_ERRORS`. */
  errors: ApiErrors;
  /** The body carries the user's text: up to 512 KiB instead of 64 KiB. */
  largeBody?: true;
}

export interface EventSpec {
  summary: string;
  topic: Topic;
  /** Which sockets get it: `person` only, or also another hub's (`core`). */
  access: "core" | "person";
  data: z.ZodType;
}

export interface FrameSpec {
  /** `client`: sent to the core; `server`: sent by the core. */
  from: "client" | "server";
  summary: string;
  schema: z.ZodType;
}

/** Errors that any route, or any route of a kind, may answer. */
export const COMMON_ERRORS = {
  /** Every route. */
  any: { 400: ["bad_request"], 421: ["host_not_allowed"], 500: ["internal"] },
  /** Every route that takes a device token. */
  device: {
    401: ["unauthenticated", "token_expired", "device_unknown"],
    403: ["role_forbidden"],
  },
  /** Every command. */
  command: { 409: ["command_id_reused", "command_closed"], 502: ["unknown_outcome"] },
  /** A call another hub may make only with a right (`projects`, `gateway`). */
  right: { 403: ["right_missing"] },
} as const satisfies Record<string, ApiErrors>;

const text = (description: string) => z.string().describe(description);
const flag = (description: string) => z.enum(["0", "1"]).optional().describe(description);

const SessionParams = z.object({ sessionId: text("The session.") });
const ProjectParams = z.object({ projectId: text("The project (`prj_…`).") });
const MachineParams = z.object({ id: text("The other computer's `Machine.id`.") });
const UploadParams = z.object({ uploadId: text("The upload (`upl_…`).") });

/** FB-83 R6: who has the file, so that a hub can pass the call to that computer. */
const OwnerQuery = z.object({
  sessionId: text(
    "The session the file belongs to. Name it: for a session of another computer the call is passed there.",
  ).optional(),
  projectId: text("For a launch form, the project instead of a session.").optional(),
});
const PairRequestParams = z.object({ requestId: text("From `POST /api/v1/pair/requests`.") });

/** FB-83 R6: what a file of another computer's session or project may answer besides. */
const FAR = {
  409: ["machine_outdated"],
  502: ["machine_unreachable", "channel_failed"],
} as const;
/** The same for a call that carries the bytes. */
const FAR_BYTES = {
  409: ["machine_outdated"],
  429: ["rate_limited"],
  502: ["machine_unreachable", "channel_failed", "transfer_interrupted"],
} as const;

const limit = (bounds: { min: number; max: number; default: number }) =>
  text(`Whole number ${bounds.min} to ${bounds.max}; default ${bounds.default}.`).optional();

const PageQuery = z.object({
  limit: limit(CONVERSATION_PAGE_LIMIT).describe(
    `Items on the page, ${CONVERSATION_PAGE_LIMIT.min} to ${CONVERSATION_PAGE_LIMIT.max}; default ${CONVERSATION_PAGE_LIMIT.default}.`,
  ),
  before: text("An `olderCursor`, to read further back.").optional(),
});

const ListingQuery = z.object({
  refresh: flag("`1`: read the list again now instead of using the cached one."),
  provider: text("Whose list to read; default: the project's own provider.").optional(),
  agent: text(
    "For a project of another computer: which of its agents' list; default: its first one. 422 for a project of this one.",
  ).optional(),
  sessionId: text(
    "For a project of another computer: the session that asks; its agent's list is read. Ignored for a project of this one.",
  ).optional(),
});

/** What the provider behind a session or project may answer. */
const PROVIDER_ERRORS = { 422: ["unsupported"], 502: ["channel_failed"] } as const;

export const ROUTES = {
  "GET /api/meta": {
    summary:
      "Versions, the boot epoch and `features` of the hub. Call it first, before pairing or signing in, and test `features` rather than version numbers.",
    topic: "signIn",
    auth: "none",
    access: "public",
    result: Meta,
    errors: {},
  },
  "POST /api/v1/pair": {
    summary:
      "Pairs this client as a new device with a one-time code (from `agent-hub pair` or `devices.createPairingCode`). Send the public key only; keep the private key and the returned `deviceId`.",
    topic: "signIn",
    auth: "none",
    access: "public",
    body: PairRequest,
    result: PairResponse,
    errors: {
      400: ["key_invalid"],
      401: ["pairing_code_invalid", "pairing_code_expired"],
      429: ["pairing_locked", "rate_limited"],
    },
  },
  "POST /api/v1/auth/challenge": {
    summary: "Asks for a single-use nonce to sign, the first step of signing in.",
    topic: "signIn",
    auth: "none",
    access: "public",
    body: AuthChallengeRequest,
    result: AuthChallengeResponse,
    errors: { 401: ["device_unknown"], 429: ["rate_limited"] },
  },
  "POST /api/v1/auth/token": {
    summary:
      "Exchanges a signed nonce for a bearer token that lasts 12 hours. Sign in again after a 401 and after the core restarts.",
    topic: "signIn",
    auth: "none",
    access: "public",
    body: AuthTokenRequest,
    result: AuthTokenResponse,
    errors: {
      401: ["device_unknown", "nonce_invalid", "signature_invalid"],
      429: ["rate_limited"],
    },
  },
  "POST /api/v1/pair/requests": {
    summary:
      "Another hub asks to be paired; a person then compares a six-digit code on both screens and accepts. An interface uses `POST /api/v1/pair` instead.",
    topic: "signIn",
    auth: "none",
    access: "public",
    body: PairRequestCreate,
    result: PairRequestCreated,
    errors: {
      400: ["key_invalid"],
      409: ["key_already_paired", "pairing_unavailable"],
      429: ["rate_limited", "pair_requests_full"],
    },
  },
  "POST /api/v1/pair/requests/:requestId/reveal": {
    summary:
      "The second step of hub-to-hub pairing: the requester reveals its nonce, which puts the request on the user's screen.",
    topic: "signIn",
    auth: "none",
    access: "public",
    params: PairRequestParams,
    body: PairRequestProof,
    result: PairRequestRevealed,
    errors: {
      403: ["pair_request_mismatch"],
      404: ["pair_request_not_found"],
      429: ["rate_limited"],
    },
  },
  "POST /api/v1/pair/requests/:requestId/status": {
    summary: "The requesting hub polls this until the user has accepted or declined.",
    topic: "signIn",
    auth: "none",
    access: "public",
    params: PairRequestParams,
    body: PairRequestProof,
    result: PairRequestStatus,
    errors: {
      403: ["pair_request_mismatch"],
      404: ["pair_request_not_found"],
      429: ["rate_limited"],
    },
  },
  "GET /api/v1/events": {
    summary:
      "The WebSocket with live events and conversations; see the socket section. The token goes in the first frame, not in a header.",
    topic: "live",
    auth: "none",
    access: "public",
    status: 101,
    raw: { response: "WebSocket upgrade." },
    errors: {},
  },
  "GET /api/v1/snapshot": {
    summary:
      "Everything the hub shows right now: projects, sessions, open requests, subagents and providers. Load it once, then follow the event socket from its `epoch` and `seq`.",
    topic: "live",
    auth: "device",
    access: "core",
    result: Snapshot,
    errors: {},
  },
  "POST /api/v1/command-outcomes": {
    summary:
      "Says what became of a command whose answer was lost. Ask it before sending a text again under a new `commandId`.",
    topic: "agents",
    auth: "device",
    access: "core",
    body: CommandOutcomeQuery,
    result: CommandOutcomeResult,
    errors: { 404: ["not_found"], 502: ["machine_unreachable"] },
    feature: CORE_CONTROL_FEATURE,
  },
  "GET /api/v1/sessions/:sessionId/conversation": {
    summary:
      "One page of a session's conversation, newest page first. Use it when a session is opened; live items then come over the socket.",
    topic: "conversations",
    auth: "device",
    access: "core",
    params: SessionParams,
    query: PageQuery.extend({
      after: text("An `itemId`: only what came after it. Not together with `before`.").optional(),
    }),
    result: ConversationPage,
    errors: {
      404: ["session_not_found", "transcript_missing"],
      ...PROVIDER_ERRORS,
      503: ["transcript_unavailable"],
    },
  },
  "GET /api/v1/sessions/:sessionId/conversation/outline": {
    summary:
      "The user's messages of a whole conversation, or with `q` the places where a text occurs. Use it for a table of contents or a search.",
    topic: "conversations",
    auth: "device",
    access: "core",
    params: SessionParams,
    query: z.object({
      q: text(
        `Search text, ${CONVERSATION_OUTLINE_LIMITS.queryMin} to ${CONVERSATION_OUTLINE_LIMITS.queryMax} characters after trimming.`,
      ).optional(),
    }),
    result: ConversationOutline,
    errors: {
      404: ["session_not_found", "transcript_missing"],
      ...PROVIDER_ERRORS,
      503: ["transcript_unavailable"],
    },
  },
  "GET /api/v1/sessions/:sessionId/subagents/:agentId/conversation": {
    summary: "One page of what a subagent did, newest page first.",
    topic: "conversations",
    auth: "device",
    access: "core",
    params: SessionParams.extend({ agentId: text("The subagent.") }),
    query: PageQuery,
    result: ConversationPage,
    errors: {
      404: ["session_not_found", "subagent_not_found"],
      ...PROVIDER_ERRORS,
      503: ["transcript_unavailable"],
    },
  },
  "GET /api/v1/sessions/:sessionId/commands": {
    summary:
      "The slash commands and skills the session offers, for autocomplete in the message field.",
    topic: "conversations",
    auth: "device",
    access: "core",
    params: SessionParams,
    result: SessionCommands,
    errors: { 404: ["session_not_found"], ...PROVIDER_ERRORS },
  },
  "GET /api/v1/sessions/:sessionId/context": {
    summary:
      "What fills the session's context window, by category. Offer it when the provider has the capability `context.categories`.",
    topic: "conversations",
    auth: "device",
    access: "core",
    params: SessionParams,
    result: SessionContextDetail,
    errors: { 404: ["session_not_found", "not_found"], ...PROVIDER_ERRORS },
  },
  "GET /api/v1/projects/:projectId/history": {
    summary:
      "The project's sessions that are not running, newest first. Use it to offer old sessions for continuing.",
    topic: "projects",
    auth: "device",
    access: "core",
    params: ProjectParams,
    query: z.object({
      limit: limit(HISTORY_LIMIT),
      cursor: text("The `nextCursor` of the previous page.").optional(),
    }),
    result: ProjectHistory,
    errors: { 404: ["project_not_found"], 503: ["history_unavailable"] },
  },
  "GET /api/v1/projects/:projectId/commands": {
    summary:
      "The slash commands and skills at a project's root, for autocomplete before a session exists.",
    topic: "projects",
    auth: "device",
    access: "core",
    params: ProjectParams,
    query: ListingQuery,
    result: SessionCommands,
    errors: { 404: ["project_not_found", "not_found"], ...PROVIDER_ERRORS },
  },
  "GET /api/v1/projects/:projectId/models": {
    summary: "The models and effort levels offered at a project's root, for a launch form.",
    topic: "projects",
    auth: "device",
    access: "core",
    params: ProjectParams,
    query: ListingQuery,
    result: ProjectModels,
    errors: { 404: ["project_not_found", "not_found"], ...PROVIDER_ERRORS },
  },
  "GET /api/v1/projects/:projectId/launch": {
    summary:
      "Which agents can be started in a project and which options each takes. Read it before showing a launch form.",
    topic: "projects",
    auth: "device",
    access: "core",
    params: ProjectParams,
    result: ProjectLaunch,
    errors: { 404: ["project_not_found"] },
  },
  "GET /api/v1/providers/:provider/usage": {
    summary: "The last usage limits a provider reported; 404 when it has none.",
    topic: "providers",
    auth: "device",
    access: "core",
    params: z.object({ provider: text("`ProviderInfo.id`.") }),
    result: UsageSnapshot,
    errors: { 404: ["not_found"] },
  },
  "GET /api/v1/attention": {
    summary:
      "Permission requests and questions, summaries only. The open ones are also in the snapshot; use `state=recent` for what was answered.",
    topic: "requests",
    auth: "device",
    access: "core",
    query: z.object({
      state: z.enum(["open", "recent"]).optional().describe("Default `open`."),
      limit: limit(ATTENTION_LIST_LIMIT),
    }),
    result: AttentionList,
    errors: {},
  },
  "GET /api/v1/attention/:attentionId": {
    summary:
      "What one request asks: the tool input, the questions and the suggestions. Read it before showing Allow and Deny; `detail` is null once the request is closed.",
    topic: "requests",
    auth: "device",
    access: "core",
    params: z.object({ attentionId: text("The request (`att_…`).") }),
    result: Attention,
    errors: { 404: ["attention_not_found"], 503: ["channel_failed"] },
  },
  "GET /api/v1/folders": {
    summary:
      "The folders inside one folder of the hub's computer, for choosing a new project's root.",
    topic: "projects",
    auth: "device",
    access: "core:projects",
    query: z.object({
      path: text("Absolute path; default the home folder.").optional(),
      hidden: flag("`1`: also folders whose name starts with a dot."),
    }),
    result: FolderListing,
    errors: {
      400: ["path_not_directory"],
      403: ["path_not_readable"],
      404: ["path_not_found"],
    },
  },
  "GET /api/v1/devices": {
    summary: "Every paired device, with the calling one marked `current`.",
    topic: "devices",
    auth: "device",
    access: "person",
    result: DevicesList,
    errors: {},
  },
  "GET /api/v1/pair/requests": {
    summary:
      "Pairing and rights requests of other hubs that wait for the user. `pairRequests.changed` carries the same list.",
    topic: "devices",
    auth: "device",
    access: "person",
    result: PairRequestList,
    errors: {},
  },
  "GET /api/v1/metrics/weekly": {
    summary: "The hub's figures for one ISO week: waits, answers, load and freshness.",
    topic: "updates",
    auth: "device",
    access: "person",
    query: z.object({ week: text("For example `2026-W49`; default this week.").optional() }),
    result: WeeklyMetrics,
    errors: {},
  },
  "GET /api/v1/metrics/trend": {
    summary: "A few figures for each of the last weeks, oldest first.",
    topic: "updates",
    auth: "device",
    access: "person",
    query: z.object({ weeks: text("1 to 52; default 8.").optional() }),
    result: TrendMetrics,
    errors: {},
  },
  "GET /api/v1/updates": {
    summary:
      "Whether a newer version of the hub is waiting. `updates.changed` carries the same value.",
    topic: "updates",
    auth: "device",
    access: "person",
    result: UpdateStatus,
    errors: {},
  },
  "GET /api/v1/push/key": {
    summary: "The hub's public key for a browser's Web Push subscription.",
    topic: "phone",
    auth: "device",
    access: "person",
    result: PushKey,
    errors: { 409: ["push_disabled"] },
  },
  "GET /api/v1/remote": {
    summary: "The address under which other devices of the user reach the hub, if any.",
    topic: "phone",
    auth: "device",
    access: "person",
    result: RemoteAccess,
    errors: {},
  },
  "GET /api/v1/machines": {
    summary:
      "The other computers this hub shows, and pairings that wait. `machines.changed` carries the same list.",
    topic: "machines",
    auth: "device",
    access: "person",
    result: MachineList,
    errors: {},
  },
  "GET /api/v1/links": {
    summary:
      "The computers this hub is linked to, without their addresses. Another hub uses it to learn what it can reach through this one.",
    topic: "machines",
    auth: "device",
    access: "core:gateway",
    result: LinkedComputers,
    errors: {},
    feature: CORE_GATEWAY_FEATURE,
  },
  "GET /api/v1/machines/discover": {
    summary: "Looks for hubs on the user's other computers in the private network.",
    topic: "machines",
    auth: "device",
    access: "person",
    result: MachineDiscovery,
    errors: {},
  },
  "GET /api/v1/machines/:id/folders": {
    summary: "Like `GET /api/v1/folders`, on another computer.",
    topic: "machines",
    auth: "device",
    access: "person",
    params: MachineParams,
    query: z.object({
      path: text("Absolute path on that computer; default its home folder.").optional(),
      hidden: flag("`1`: also folders whose name starts with a dot."),
    }),
    result: FolderListing,
    errors: {
      400: ["path_not_directory"],
      403: ["path_not_readable", "right_missing"],
      404: ["machine_not_found", "path_not_found"],
      409: ["machine_outdated", "hub_outdated"],
      422: ["unsupported"],
      502: ["machine_unreachable", "channel_failed"],
    },
  },
  "GET /api/v1/sessions/:sessionId/watchdog": {
    summary: "The log of what the subagent watchdog saw and did in a session, newest first.",
    topic: "subagents",
    auth: "device",
    access: "person",
    params: SessionParams,
    query: z.object({
      limit: text("1 to 500; default 100.").optional(),
      before: text("The `nextBefore` of the previous page.").optional(),
    }),
    result: WatchdogLogPage,
    errors: { 404: ["session_not_found"] },
  },
  "GET /api/v1/sessions/:sessionId/artifacts": {
    summary: "The files an agent shared for review in a session, newest first.",
    topic: "files",
    auth: "device",
    access: "core",
    params: SessionParams,
    result: ArtifactList,
    errors: { ...FAR, 404: ["session_not_found"], 503: ["transcript_unavailable"] },
  },
  "GET /api/v1/artifacts/:artifactId/content": {
    summary: "The current bytes of a shared file.",
    topic: "files",
    auth: "device",
    access: "core",
    params: z.object({ artifactId: text("The artifact (`art_…`).") }),
    query: z.object({
      download: flag("`1`: as an attachment."),
      sessionId: OwnerQuery.shape.sessionId,
    }),
    raw: {
      response:
        "The file, with its media type and a sandbox policy. `X-Agent-Hub-Changed: 1` when it differs from what was shared.",
    },
    errors: {
      ...FAR_BYTES,
      403: ["path_outside_project"],
      404: ["artifact_not_found", "artifact_missing", "session_not_found"],
      413: ["artifact_too_large"],
      503: ["transcript_unavailable"],
    },
  },
  "GET /api/v1/sessions/:sessionId/file": {
    summary: "A file of the session's project that the conversation mentions.",
    topic: "files",
    auth: "device",
    access: "core",
    params: SessionParams,
    query: z.object({
      path: text("Absolute, or relative to the session's folder; at most 4096 characters."),
      download: flag("`1`: as an attachment."),
    }),
    raw: { response: "The file, with its media type and a sandbox policy." },
    errors: {
      ...FAR_BYTES,
      403: ["path_outside_project"],
      404: ["session_not_found", "file_not_found"],
      413: ["artifact_too_large"],
      503: ["transcript_unavailable"],
    },
  },
  "POST /api/v1/uploads": {
    summary:
      "Uploads one file to attach to a message or a launch. The body is the file itself; pass the returned `uploadId` in `attachments`.",
    topic: "files",
    auth: "device",
    access: "core",
    query: z.object({
      sessionId: text("The session it is for; leave it out for a launch form.").optional(),
      projectId: text(
        "For a launch form: the project, so that the file is staged on its computer.",
      ).optional(),
    }),
    headers: {
      "x-upload-name": "The file's name, percent-encoded UTF-8.",
      "content-length": "Required.",
    },
    raw: { request: "The file's bytes, up to 200 MiB for a video and 50 MiB otherwise." },
    result: Upload,
    status: 201,
    errors: {
      404: ["session_not_found", "project_not_found"],
      408: ["bad_request"],
      409: ["upload_bound_elsewhere", "upload_expired", "machine_outdated"],
      411: ["length_required"],
      413: ["upload_too_large"],
      429: ["rate_limited"],
      502: ["machine_unreachable", "channel_failed", "transfer_interrupted"],
      507: ["upload_quota"],
    },
  },
  "DELETE /api/v1/uploads/:uploadId": {
    summary: "Drops an uploaded file that was not sent.",
    topic: "files",
    auth: "device",
    access: "core",
    params: UploadParams,
    query: OwnerQuery,
    status: 204,
    errors: {
      ...FAR,
      404: ["upload_not_found", "session_not_found", "project_not_found"],
      409: ["upload_sent", "machine_outdated"],
      429: ["rate_limited"],
    },
  },
  "GET /api/v1/uploads/:uploadId/content": {
    summary: "An uploaded image, for a thumbnail. Only images are served.",
    topic: "files",
    auth: "device",
    access: "core",
    params: UploadParams,
    query: OwnerQuery,
    raw: { response: "The image." },
    errors: {
      ...FAR_BYTES,
      404: ["upload_not_found", "session_not_found", "project_not_found"],
      409: ["upload_expired", "machine_outdated"],
    },
  },
} as const satisfies Record<string, RouteSpec>;
export type RouteKey = keyof typeof ROUTES;

/** Upload refusals of a command that carries `attachments`. */
const ATTACHMENT_ERRORS = {
  404: ["upload_not_found"],
  409: ["upload_expired", "upload_bound_elsewhere", "upload_sent"],
  413: ["upload_too_large"],
} as const;

const PATH_ERRORS = {
  400: ["path_not_found", "path_not_directory", "path_forbidden", "color_invalid"],
  409: ["path_already_registered", "path_overlaps"],
} as const;

const EXAMPLE = {
  sessionId: "5f0c2f6e-8a51-4a0e-9c1d-2b7f0f4f9a10",
  projectId: "prj_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  deviceId: "dev_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  attentionId: "att_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  agentId: "a1b2c3d4",
  machineId: "pc",
} as const;

export const COMMANDS = {
  [N.sessionsLaunch]: {
    summary:
      "Starts a new agent in a registered project with a first message. Use `GET /api/v1/projects/:projectId/launch` for the choices to offer.",
    topic: "agents",
    access: "core",
    body: C.SessionsLaunch,
    accepted: C.SessionsLaunchAccepted,
    example: { projectId: EXAMPLE.projectId, prompt: "Run the tests and fix what fails." },
    errors: {
      404: ["project_not_found", "upload_not_found", "not_found"],
      409: [
        "channel_busy",
        "host_limit_reached",
        "folder_trust_required",
        ...ATTACHMENT_ERRORS[409],
      ],
      413: ["upload_too_large"],
      422: ["unsupported"],
      502: ["launch_failed", "channel_failed", "machine_unreachable"],
    },
    largeBody: true,
  },
  [N.sessionsContinue]: {
    summary:
      "Resumes an asleep or ended session with a new message. Offer it when `session.steer.continue` is true.",
    topic: "agents",
    access: "core",
    body: C.SessionsContinue,
    accepted: C.SessionsContinueAccepted,
    example: { sessionId: EXAMPLE.sessionId, text: "Continue where you stopped." },
    errors: {
      404: ["session_not_found", "project_not_found", "transcript_unavailable", "upload_not_found"],
      409: ["session_live", "host_limit_reached", "channel_busy", ...ATTACHMENT_ERRORS[409]],
      413: ["upload_too_large"],
      422: ["unsupported"],
      502: ["launch_failed", "channel_failed", "machine_unreachable"],
      503: ["transcript_unavailable"],
    },
    largeBody: true,
  },
  [N.sessionsSendMessage]: {
    summary:
      "Sends the user's text to a running session. Offer it when `session.steer.message` is true.",
    topic: "agents",
    access: "core",
    body: C.SessionsSendMessage,
    accepted: C.SessionsSendMessageAccepted,
    example: { sessionId: EXAMPLE.sessionId, text: "Also update the changelog." },
    errors: {
      404: ["session_not_found", "upload_not_found"],
      409: ["session_not_live", "channel_busy", ...ATTACHMENT_ERRORS[409]],
      413: ["upload_too_large"],
      422: ["unsupported"],
      502: ["channel_failed", "machine_unreachable"],
    },
    largeBody: true,
  },
  [N.sessionsInterrupt]: {
    summary:
      "Stops the running turn; the session stays. Offer it when `session.steer.interrupt` is true.",
    topic: "agents",
    access: "core",
    body: C.SessionsInterrupt,
    accepted: C.SessionsInterruptAccepted,
    example: { sessionId: EXAMPLE.sessionId },
    errors: {
      404: ["session_not_found"],
      409: ["session_not_live", "session_not_working", "channel_busy"],
      422: ["unsupported"],
      502: ["channel_failed", "machine_unreachable"],
    },
  },
  [N.sessionsStop]: {
    summary:
      "Ends the process of a session the hub holds; the session falls asleep and can be continued. Offer it when `session.steer.stop` is true.",
    topic: "agents",
    access: "core",
    body: C.SessionsStop,
    accepted: C.SessionsStopAccepted,
    example: { sessionId: EXAMPLE.sessionId },
    errors: {
      404: ["session_not_found"],
      409: ["not_hub_held", "session_not_live", "channel_busy", "session_not_working"],
      422: ["unsupported"],
      502: ["channel_failed", "machine_unreachable"],
    },
  },
  [N.sessionsSetModel]: {
    summary:
      "Switches the model or the effort of a session without a turn. Offer it when `session.steer.model` or `.effort` is true.",
    topic: "agents",
    access: "core",
    body: C.SessionsSetModel,
    accepted: C.SessionsSetModelAccepted,
    example: { sessionId: EXAMPLE.sessionId, effort: "high" },
    errors: {
      404: ["session_not_found"],
      409: ["session_not_live", "channel_busy"],
      422: ["unsupported"],
      502: ["channel_failed", "machine_unreachable"],
    },
  },
  [N.sessionsSetPermissionMode]: {
    summary:
      "Switches the permission mode of a session without a turn. Offer it when `session.steer.permissionMode` is true.",
    topic: "agents",
    access: "core",
    body: C.SessionsSetPermissionMode,
    accepted: C.SessionsSetPermissionModeAccepted,
    example: { sessionId: EXAMPLE.sessionId, mode: "plan" },
    errors: {
      400: ["bad_request"],
      404: ["session_not_found"],
      409: ["session_not_live", "channel_busy"],
      422: ["unsupported"],
      502: ["channel_failed", "machine_unreachable"],
    },
  },
  [N.sessionsMarkSeen]: {
    summary:
      "Tells the hub the user has seen the session's latest answer. Call it while the conversation is on screen, or the session stays marked as new.",
    topic: "agents",
    access: "core",
    body: C.SessionsMarkSeen,
    accepted: C.SessionsMarkSeenAccepted,
    example: { sessionId: EXAMPLE.sessionId, turnEndAt: "2026-12-22T10:00:00.000Z" },
    errors: { 404: ["session_not_found"] },
  },
  [N.sessionsRename]: {
    summary: "Gives a session the user's own title; null takes it back.",
    topic: "agents",
    access: "person",
    body: C.SessionsRename,
    accepted: C.SessionsRenameAccepted,
    example: { sessionId: EXAMPLE.sessionId, title: "Release notes" },
    errors: { 400: ["title_invalid"], 404: ["session_not_found"] },
  },
  [N.sessionsRemove]: {
    summary:
      "Takes an idle, asleep or ended session off the hub's list. Nothing is deleted from the agent.",
    topic: "agents",
    access: "person",
    body: C.SessionsRemove,
    accepted: C.SessionsRemoveAccepted,
    example: { sessionId: EXAMPLE.sessionId },
    errors: { 404: ["session_not_found"], 409: ["session_active"] },
  },
  [N.sessionsRemoveAsleep]: {
    summary: "Takes every asleep and ended session of one project off the list.",
    topic: "agents",
    access: "person",
    body: C.SessionsRemoveAsleep,
    accepted: C.SessionsRemoveAsleepAccepted,
    example: { projectId: EXAMPLE.projectId },
    errors: { 404: ["project_not_found"] },
  },
  [N.sessionsRestore]: {
    summary: "Puts a removed session back on the list.",
    topic: "agents",
    access: "person",
    body: C.SessionsRestore,
    accepted: C.SessionsRestoreAccepted,
    example: { sessionId: EXAMPLE.sessionId },
    errors: { 404: ["session_not_found"] },
  },
  [N.attentionAnswer]: {
    summary:
      "Allows or denies a permission request, or answers a question. Send it only when the user pressed something; the first answer wins.",
    topic: "requests",
    access: "core",
    body: AttentionAnswer,
    accepted: AttentionAnswerAccepted,
    example: { attentionId: EXAMPLE.attentionId, behavior: "allow" },
    errors: {
      400: ["invalid_answers"],
      404: ["attention_not_found", "session_not_found"],
      409: ["already_resolved"],
      422: ["not_answerable", "unsupported"],
      502: ["channel_failed", "machine_unreachable"],
    },
  },
  [N.subagentsAskStatus]: {
    summary:
      "Asks the parent session how a silent background subagent is doing. Offer it when `subagent.ask.possible` is true.",
    topic: "subagents",
    access: "core",
    body: C.SubagentsAskStatus,
    accepted: C.SubagentsAskStatusAccepted,
    example: { sessionId: EXAMPLE.sessionId, agentId: EXAMPLE.agentId },
    errors: {
      404: ["subagent_not_found", "session_not_found"],
      409: ["session_not_live", "channel_busy"],
      422: ["ask_not_possible", "unsupported"],
      502: ["channel_failed", "machine_unreachable"],
    },
  },
  [N.subagentsMarkFalseAlarm]: {
    summary: 'Marks a "stuck" flag as a false alarm, or takes the mark back.',
    topic: "subagents",
    access: "core",
    body: C.SubagentsMarkFalseAlarm,
    accepted: C.SubagentsMarkFalseAlarmAccepted,
    example: {
      sessionId: EXAMPLE.sessionId,
      agentId: EXAMPLE.agentId,
      episodeId: "epi_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
      falseAlarm: true,
    },
    errors: {
      404: ["subagent_not_found", "session_not_found"],
      409: ["episode_not_flagged"],
      422: ["unsupported"],
      502: ["channel_failed", "machine_unreachable"],
    },
  },
  [N.projectsRegister]: {
    summary: "Adds a folder of the hub's computer as a project.",
    topic: "projects",
    access: "core:projects",
    body: C.ProjectsRegister,
    accepted: C.ProjectsRegisterAccepted,
    example: { path: "~/Projects/shop", name: "Shop" },
    errors: PATH_ERRORS,
  },
  [N.projectsUpdate]: {
    summary: "Changes a project's name, colour, shape or idle settings.",
    topic: "projects",
    access: "person",
    body: C.ProjectsUpdate,
    accepted: C.ProjectsUpdateAccepted,
    example: { projectId: EXAMPLE.projectId, name: "Shop (new)" },
    errors: {
      400: ["color_invalid", "ignored_folders_invalid", "sleep_sweep_invalid"],
      404: ["project_not_found"],
      422: ["unsupported"],
    },
  },
  [N.projectsSetActive]: {
    summary: "Switches a project's notifications on or off.",
    topic: "projects",
    access: "person",
    body: C.ProjectsSetActive,
    accepted: C.ProjectsSetActiveAccepted,
    example: { projectId: EXAMPLE.projectId, active: false },
    errors: { 404: ["project_not_found"] },
  },
  [N.projectsRemove]: {
    summary: "Removes a project from the hub. The folder and the agent's data stay as they are.",
    topic: "projects",
    access: "person",
    body: C.ProjectsRemove,
    accepted: C.ProjectsRemoveAccepted,
    example: { projectId: EXAMPLE.projectId },
    errors: { 404: ["project_not_found"], 422: ["unsupported"] },
  },
  [N.providersRefreshUsage]: {
    summary: "Asks a provider for fresh usage limits, at most once in 30 seconds.",
    topic: "providers",
    access: "core",
    body: C.ProvidersRefreshUsage,
    accepted: C.ProvidersRefreshUsageAccepted,
    example: { provider: "claude" },
    errors: { 404: ["not_found"], 422: ["unsupported"], 502: ["channel_failed"] },
  },
  [N.devicesCreatePairingCode]: {
    summary:
      "Makes a one-time code and link for pairing another device of the user. A linked hub with the right `gateway` may ask too: it gets a code for a person's device, valid 2 minutes, a few at a time, and `target` is this hub's own choice.",
    topic: "devices",
    access: "core:gateway",
    body: C.DevicesCreatePairingCode,
    accepted: C.DevicesCreatePairingCodeAccepted,
    example: { target: "remote", formFactor: "phone" },
    errors: { 400: ["remote_origin_unset"], 429: ["rate_limited"] },
  },
  [N.devicesRevoke]: {
    summary: "Ends a device's pairing. Another hub may revoke only itself.",
    topic: "devices",
    access: "core",
    body: C.DevicesRevoke,
    accepted: C.DevicesRevokeAccepted,
    example: { deviceId: EXAMPLE.deviceId },
    errors: { 404: ["device_not_found"] },
  },
  [N.devicesAnswerPairRequest]: {
    summary: "Accepts or declines another hub's pairing request after the codes were compared.",
    topic: "devices",
    access: "person",
    body: C.DevicesAnswerPairRequest,
    accepted: C.DevicesAnswerPairRequestAccepted,
    example: { requestId: "pr_01J9Z3K5V7X8Y9Z0A1B2C3D4E5", accept: true },
    errors: { 404: ["pair_request_not_found"], 409: ["key_already_paired"] },
  },
  [N.devicesRequestRights]: {
    summary: "Another hub asks the user for more rights here. An interface does not call it.",
    topic: "devices",
    access: "core",
    body: C.DevicesRequestRights,
    accepted: C.DevicesRequestRightsAccepted,
    example: { rights: ["projects"] },
    errors: { 409: ["pairing_unavailable"], 429: ["rate_limited"] },
  },
  [N.devicesSetRights]: {
    summary: "Sets what a paired hub may do besides reading and steering agents.",
    topic: "devices",
    access: "person",
    body: C.DevicesSetRights,
    accepted: C.DevicesSetRightsAccepted,
    example: { deviceId: EXAMPLE.deviceId, rights: ["projects"] },
    errors: { 404: ["device_not_found"] },
  },
  [N.machinesPair]: {
    summary:
      "Connects another computer's hub, by its address (the user confirms there) or by a pairing link from it.",
    topic: "machines",
    access: "person",
    body: C.MachinesPair,
    accepted: C.MachinesPairAccepted,
    example: { origin: "https://pc.example.ts.net:47843", label: "PC" },
    errors: {
      400: ["machine_link_invalid", "machine_address_invalid"],
      404: ["machine_pairing_not_found"],
      409: [
        "machine_is_self",
        "machine_known",
        "machine_outdated",
        "hub_outdated",
        "machine_pairing_refused",
      ],
      403: ["pair_request_mismatch"],
      429: ["pair_requests_full"],
      502: ["machine_unreachable"],
    },
  },
  [N.machinesCancelPairing]: {
    summary: "Stops a pairing that is waiting, or drops one that failed.",
    topic: "machines",
    access: "person",
    body: C.MachinesCancelPairing,
    accepted: C.MachinesCancelPairingAccepted,
    example: { pairingId: "mp_01J9Z3K5V7X8Y9Z0A1B2C3D4E5" },
    errors: { 404: ["machine_pairing_not_found"] },
  },
  [N.machinesRename]: {
    summary: "Changes the name under which another computer is shown.",
    topic: "machines",
    access: "person",
    body: C.MachinesRename,
    accepted: C.MachinesRenameAccepted,
    example: { id: EXAMPLE.machineId, label: "Office PC" },
    errors: { 404: ["machine_not_found"] },
  },
  [N.machinesReconnect]: {
    summary: "Tries the link to another computer again now.",
    topic: "machines",
    access: "person",
    body: C.MachinesReconnect,
    accepted: C.MachinesReconnectAccepted,
    example: { id: EXAMPLE.machineId },
    errors: { 404: ["machine_not_found"] },
  },
  [N.machinesRemove]: {
    summary: "Disconnects another computer.",
    topic: "machines",
    access: "person",
    body: C.MachinesRemove,
    accepted: C.MachinesRemoveAccepted,
    example: { id: EXAMPLE.machineId },
    errors: { 404: ["machine_not_found"] },
  },
  [N.machinesRegisterProject]: {
    summary:
      "Adds a folder of another computer as a project there. Needs the right `projects` on that computer.",
    topic: "machines",
    access: "person",
    body: C.MachinesRegisterProject,
    accepted: C.MachinesRegisterProjectAccepted,
    example: { id: EXAMPLE.machineId, path: "~/Projects/shop" },
    errors: {
      ...PATH_ERRORS,
      403: ["right_missing"],
      404: ["machine_not_found"],
      409: [...PATH_ERRORS[409], "machine_outdated", "hub_outdated"],
      422: ["unsupported"],
      502: ["machine_unreachable", "channel_failed"],
    },
  },
  [N.machinesRequestRights]: {
    summary: "Asks the user of another computer to allow adding projects there.",
    topic: "machines",
    access: "person",
    body: C.MachinesRequestRights,
    accepted: C.MachinesRequestRightsAccepted,
    example: { id: EXAMPLE.machineId, rights: ["projects"] },
    errors: {
      404: ["machine_not_found"],
      409: ["machine_outdated", "hub_outdated", "pairing_unavailable"],
      422: ["unsupported"],
      429: ["rate_limited"],
      502: ["machine_unreachable", "channel_failed"],
    },
  },
  [N.machinesOpen]: {
    summary:
      "Says where to open the page of another computer, with a one-time code that pairs this browser there when that hub allows it.",
    topic: "machines",
    access: "person",
    body: C.MachinesOpen,
    accepted: C.MachinesOpenAccepted,
    example: { id: EXAMPLE.machineId, path: "/" },
    errors: { 404: ["machine_not_found"], 409: ["machine_unreachable"] },
  },
  [N.remoteEnable]: {
    summary:
      "Gives the hub an address in the user's private network. Only from a browser on the hub's own computer.",
    topic: "phone",
    access: "person",
    body: C.RemoteEnable,
    accepted: C.RemoteEnableAccepted,
    example: {},
    errors: { 403: ["local_only"], 409: ["remote_unavailable"] },
  },
  [N.remoteDisable]: {
    summary: "Takes that address away again. Only from the hub's own computer.",
    topic: "phone",
    access: "person",
    body: C.RemoteDisable,
    accepted: C.RemoteDisableAccepted,
    example: {},
    errors: { 403: ["local_only"], 409: ["remote_unavailable"] },
  },
  [N.pushSubscribe]: {
    summary: "Stores this device's Web Push subscription, so that requests notify it.",
    topic: "phone",
    access: "person",
    body: C.PushSubscribe,
    accepted: C.PushSubscribeAccepted,
    example: {
      subscription: {
        endpoint: "https://web.push.apple.com/QOa1",
        keys: { p256dh: "BNc…", auth: "tBH…" },
      },
    },
    errors: { 400: ["push_endpoint_invalid"], 409: ["push_disabled"] },
  },
  [N.pushUnsubscribe]: {
    summary: "Deletes this device's push subscription.",
    topic: "phone",
    access: "person",
    body: C.PushUnsubscribe,
    accepted: C.PushUnsubscribeAccepted,
    example: {},
    errors: {},
  },
  [N.pushTest]: {
    summary: "Sends one test notification to this device.",
    topic: "phone",
    access: "person",
    body: C.PushTest,
    accepted: C.PushTestAccepted,
    example: {},
    errors: { 409: ["push_disabled", "push_not_subscribed"] },
  },
  [N.updatesCheck]: {
    summary: "Looks for a newer version of the hub now.",
    topic: "updates",
    access: "person",
    body: C.UpdatesCheck,
    accepted: C.UpdatesCheckAccepted,
    example: {},
    errors: { 422: ["unsupported"] },
  },
  [N.updatesInstall]: {
    summary:
      "Installs the version that is `ready`; the hub restarts. Ask the user first, and show `offer.settingsPlan` when it changes settings.",
    topic: "updates",
    access: "person",
    body: C.UpdatesInstall,
    accepted: C.UpdatesInstallAccepted,
    example: { version: "0.4.0" },
    errors: {
      409: ["update_changed", "update_settings_consent", "update_busy"],
      422: ["unsupported"],
    },
  },
  [N.updatesConfigure]: {
    summary:
      "Turns on or off installing a downloaded version by itself while nobody uses the hub. Ask the user first.",
    topic: "updates",
    access: "person",
    body: C.UpdatesConfigure,
    accepted: C.UpdatesConfigureAccepted,
    example: { autoInstall: true },
    errors: { 422: ["unsupported"] },
  },
  [N.hubConfigure]: {
    summary:
      "Sets this computer's name, shown here and at linked hubs; empty means the system's host name. Ask the user first.",
    topic: "updates",
    access: "person",
    body: C.HubConfigure,
    accepted: C.HubConfigureAccepted,
    example: { deviceName: "Workstation" },
    errors: {},
  },
  [N.updatesRollback]: {
    summary: "Goes back to the previous version of the hub. Ask the user first.",
    topic: "updates",
    access: "person",
    body: C.UpdatesRollback,
    accepted: C.UpdatesRollbackAccepted,
    example: { version: "0.3.0" },
    errors: {
      409: ["update_changed", "update_settings_consent", "update_data_loss", "update_busy"],
      422: ["unsupported"],
    },
  },
} as const satisfies Record<C.CommandName, CommandSpec>;

export const EVENTS = {
  [EventTypes.sessionAdded]: {
    summary: "A session appeared on the list, or came back to it.",
    topic: "live",
    access: "core",
    data: SessionAddedData,
  },
  [EventTypes.sessionUpdated]: {
    summary: "Something about a session changed; the whole session is sent, so replace it.",
    topic: "live",
    access: "core",
    data: SessionUpdatedData,
  },
  [EventTypes.sessionRemoved]: {
    summary: "A session left the list.",
    topic: "live",
    access: "core",
    data: SessionRemovedData,
  },
  [EventTypes.projectRegistered]: {
    summary: "A project was added.",
    topic: "projects",
    access: "core",
    data: ProjectRegisteredData,
  },
  [EventTypes.projectUpdated]: {
    summary: "A project changed; the whole project is sent.",
    topic: "projects",
    access: "core",
    data: ProjectUpdatedData,
  },
  [EventTypes.projectRemoved]: {
    summary: "A project was removed, after one `session.removed` for each of its sessions.",
    topic: "projects",
    access: "core",
    data: ProjectRemovedData,
  },
  [EventTypes.healthUpdated]: {
    summary: "The health of one of the hub's sources changed.",
    topic: "live",
    access: "core",
    data: HealthUpdatedData,
  },
  [EventTypes.attentionOpened]: {
    summary:
      "An agent waits for the user. Summary only: read `GET /api/v1/attention/:attentionId` for what it asks.",
    topic: "requests",
    access: "core",
    data: AttentionEventData,
  },
  [EventTypes.attentionUpdated]: {
    summary: "An open request changed, for example whether the hub can answer it.",
    topic: "requests",
    access: "core",
    data: AttentionEventData,
  },
  [EventTypes.attentionResolved]: {
    summary: "A request was answered or went away; take it off the screen.",
    topic: "requests",
    access: "core",
    data: AttentionEventData,
  },
  [EventTypes.subagentUpdated]: {
    summary: "A subagent appeared, changed or finished; the whole summary is sent.",
    topic: "subagents",
    access: "core",
    data: SubagentEventData,
  },
  [EventTypes.watchdogLogged]: {
    summary: "A new row in a session's watchdog log.",
    topic: "subagents",
    access: "person",
    data: WatchdogLoggedEventData,
  },
  [EventTypes.sessionCommandsChanged]: {
    summary: "A session's list of slash commands changed; read it again if it is on screen.",
    topic: "conversations",
    access: "core",
    data: SessionCommandsChangedEventData,
  },
  [EventTypes.artifactShared]: {
    summary: "An agent shared a file for review.",
    topic: "files",
    access: "person",
    data: ArtifactEventData,
  },
  [EventTypes.artifactUpdated]: {
    summary: "A shared file changed or is gone.",
    topic: "files",
    access: "person",
    data: ArtifactEventData,
  },
  [EventTypes.providerUpdated]: {
    summary: "A provider's state, capabilities, texts or notices changed.",
    topic: "providers",
    access: "core",
    data: ProviderUpdatedData,
  },
  [EventTypes.providerUsage]: {
    summary: "A provider's usage limits changed.",
    topic: "providers",
    access: "core",
    data: ProviderUsageData,
  },
  [EventTypes.devicePaired]: {
    summary: "A device was paired.",
    topic: "devices",
    access: "person",
    data: DevicePairedData,
  },
  [EventTypes.deviceUpdated]: {
    summary: "A device changed: its notifications or rights.",
    topic: "devices",
    access: "person",
    data: DeviceUpdatedData,
  },
  [EventTypes.deviceRevoked]: {
    summary: "A device's pairing ended.",
    topic: "devices",
    access: "person",
    data: DeviceRevokedData,
  },
  [EventTypes.pairRequestsChanged]: {
    summary: "The pairing and rights requests that wait for the user changed; the whole list.",
    topic: "devices",
    access: "person",
    data: PairRequestList,
  },
  [EventTypes.machinesChanged]: {
    summary: "The other computers or their pairings changed; the whole list.",
    topic: "machines",
    access: "person",
    data: MachineList,
  },
  [EventTypes.hubUpdated]: {
    summary: "This computer's name changed.",
    topic: "live",
    access: "core",
    data: HubUpdatedData,
  },
  [EventTypes.updatesChanged]: {
    summary: "The state of the hub's own update changed.",
    topic: "updates",
    access: "person",
    data: UpdatesChangedData,
  },
} as const satisfies Record<EventType, EventSpec>;

const PingFrame = z.object({ op: z.literal("ping") });
const PongFrame = z.object({ op: z.literal("pong") });

/** The event socket, `GET /api/v1/events`. Every frame is one JSON text message. */
export const SOCKET = {
  path: "/api/v1/events",
  summary:
    "Send `auth` first; the core answers `ready`, then the events you missed, then live ones. On `resync`, or a gap in `seq`, load the snapshot again. Answer `ping` with `pong`.",
  frames: {
    auth: {
      from: "client",
      summary:
        "The first frame. `resume` is the `epoch` and `seq` of the snapshot or of the last event you handled.",
      schema: AuthFrame,
    },
    "client.ping": { from: "client", summary: "Asks the core for a `pong`.", schema: PingFrame },
    "client.pong": {
      from: "client",
      summary: "The answer to the core's `ping`; it also keeps the socket open.",
      schema: PongFrame,
    },
    subscribe: {
      from: "client",
      summary:
        "Asks for the live conversation of one session. After a reconnect give the last `itemId` you hold in `after`.",
      schema: SubscribeFrame,
    },
    unsubscribe: {
      from: "client",
      summary: "Ends that subscription.",
      schema: UnsubscribeFrame,
    },
    ready: {
      from: "server",
      summary: "The token was accepted; `replayed` events follow.",
      schema: ReadyFrame,
    },
    resync: {
      from: "server",
      summary: "Events were lost or the hub re-read its sources: load the snapshot again.",
      schema: ResyncFrame,
    },
    event: {
      from: "server",
      summary:
        "One event. It has no `op`: tell it apart by `type`. `seq` grows by one; `data` depends on `type` (see Events). Ignore types you do not know.",
      schema: EventEnvelope,
    },
    "server.ping": { from: "server", summary: "Answer with `pong`.", schema: PingFrame },
    "server.pong": { from: "server", summary: "The answer to your `ping`.", schema: PongFrame },
    conversation: {
      from: "server",
      summary:
        "New items of a subscribed conversation. With `reset: true`, load the conversation page again.",
      schema: ConversationFrame,
    },
    subscription: {
      from: "server",
      summary: "Whether a subscription is active, ended or refused.",
      schema: SubscriptionFrame,
    },
  },
  closeCodes: {
    1001: "The hub is stopping, or the address was turned off: connect again later.",
    1009: "A frame you sent was larger than allowed.",
    [CloseCodes.unauthenticated]: "No valid token, or it reached its end: sign in again.",
    [CloseCodes.revoked]: "The device was revoked: pair again.",
    [CloseCodes.timeout]: "No `auth` frame in time, or nothing was heard from you for too long.",
    [CloseCodes.slowConsumer]: "You read too slowly: connect again and resume.",
  },
  limits: {
    authTimeoutMs: 5_000,
    pingIntervalMs: 25_000,
    silenceTimeoutMs: 60_000,
    maxSubscriptions: MAX_SUBSCRIPTIONS_PER_SOCKET,
    maxBufferedBytes: 1024 * 1024,
    maxIncomingFrameBytes: 64 * 1024,
  },
} as const satisfies {
  path: string;
  summary: string;
  frames: Record<string, FrameSpec>;
  closeCodes: Record<number, string>;
  limits: Record<string, number>;
};

/**
 * FB-116: the road through this hub, `ANY /api/v1/via/:coreId/*` (HTTP and the event socket).
 * It is no route of its own: everything after `:coreId` is a route of the computer behind, with
 * that computer's answers. Only the gateway's own part is described here.
 */
export const GATEWAY_ROAD = {
  path: "/api/v1/via/:coreId/*",
  summary:
    "Carries a request, or the event socket, to a computer this hub is linked to (`GET /api/v1/links`). The rest of the path starts with `/api/` and is that computer's own route. `Authorization` is for that computer and is passed on untouched; the header below says who asks this hub. Redirects are not followed.",
  topic: "machines",
  access: "core:gateway",
  feature: CORE_GATEWAY_FEATURE,
  headers: {
    [GATEWAY_TOKEN_HEADER]:
      "Your token for this hub, without `Bearer`. For a road through several hubs (`…/via/B/api/v1/via/C/…`) one token per step, comma-separated, in order; each hub takes the first and drops it.",
  },
  /** Refusals of the gateway itself. Its 401 and 403 carry `details.at` = `gateway`. */
  errors: {
    400: ["gateway_road_refused"],
    401: ["unauthenticated", "token_expired", "device_unknown"],
    403: ["role_forbidden", "right_missing"],
    404: ["gateway_computer_unknown"],
    413: ["gateway_too_large"],
    429: ["gateway_busy"],
    502: ["gateway_unreachable", "gateway_redirect"],
    504: ["gateway_timeout"],
  },
  /** Close codes the gateway adds; their reason starts with `gateway:`. Others are passed on. */
  closeCodes: {
    1001: "The computer was unlinked from the gateway, the gateway is stopping or its address was turned off.",
    1009: "A frame of the computer behind was larger than the gateway carries.",
    [CloseCodes.unauthenticated]: "Your token for the gateway ran out.",
    [CloseCodes.revoked]: "The gateway revoked your device or took the right `gateway` back.",
    [CloseCodes.slowConsumer]: "One side reads too slowly.",
  },
  limits: {
    maxSteps: GATEWAY_MAX_STEPS,
    /** Per calling device. */
    maxOpenRequests: 64,
    maxOpenSockets: 8,
    /** The largest body any route takes (an upload of a video). */
    maxBodyBytes: UPLOAD_LIMITS.videoBytes,
    maxFrameBytes: 8 * 1024 * 1024,
    maxBufferedBytes: 4 * 1024 * 1024,
    connectTimeoutMs: 10_000,
    /** From the end of the request body to the answer's headers. */
    answerTimeoutMs: 120_000,
  },
} as const satisfies {
  path: string;
  summary: string;
  topic: Topic;
  access: ApiAccess;
  feature: string;
  headers: Record<string, string>;
  errors: ApiErrors;
  closeCodes: Record<number, string>;
  limits: Record<string, number>;
};

function merge(into: Map<number, Set<ErrorCode>>, errors: ApiErrors): void {
  for (const [status, codes] of Object.entries(errors)) {
    const set = into.get(Number(status)) ?? new Set<ErrorCode>();
    for (const code of codes ?? []) set.add(code);
    into.set(Number(status), set);
  }
}

/** Every declared error of a route or command, the common ones included, by status. */
export function declaredErrors(
  entry: { auth?: "none" | "device"; access: ApiAccess; errors: ApiErrors },
  kind: "route" | "command",
): Map<number, Set<ErrorCode>> {
  const found = new Map<number, Set<ErrorCode>>();
  merge(found, COMMON_ERRORS.any);
  if (kind === "command" || entry.auth === "device") merge(found, COMMON_ERRORS.device);
  if (kind === "command") merge(found, COMMON_ERRORS.command);
  if (entry.access === "core:projects" || entry.access === "core:gateway")
    merge(found, COMMON_ERRORS.right);
  merge(found, entry.errors);
  return new Map([...found].sort(([a], [b]) => a - b));
}
