import { z } from "zod";
import { Time } from "./common.ts";
import { CoreOs } from "./folders.ts";

/**
 * FB-49 (additive): shapes the web sees about agent providers, and the ones the provider plugin
 * protocol v2 (`@agent-hub/contract/provider/v2`) shares with the API. They live here once;
 * v2 imports them. This file must not import `sessions.ts` (which imports `SessionContext`).
 */

/** Plugin-level capabilities (AD-100). Absent key = false; `sessions` is the only required one. */
export const ProviderCapabilities = z.object({
  sessions: z.literal(true),
  subagents: z
    .object({
      watchdog: z.object({ signs: z.array(z.enum(["event", "output", "cpu"])) }).optional(),
      /**
       * FB-83: the agent runs its own watchdog and sends its verdicts (`subagent.report`); the
       * hub clocks nothing. Never together with `watchdog`.
       */
      reported: z.literal(true).optional(),
    })
    .refine((subagents) => subagents.watchdog === undefined || subagents.reported === undefined, {
      message: "watchdog and reported exclude each other",
    })
    .optional(),
  conversation: z
    .object({
      outline: z.boolean().optional(),
      subagentTraces: z.boolean().optional(),
      live: z.boolean().optional(),
    })
    .optional(),
  /** Non-live sessions per project; needed for "continue from history". */
  history: z.boolean().optional(),
  launch: z.boolean().optional(),
  continue: z.boolean().optional(),
  message: z.boolean().optional(),
  interrupt: z.boolean().optional(),
  stop: z.boolean().optional(),
  takeOver: z.boolean().optional(),
  attention: z
    .object({ permission: z.boolean().optional(), question: z.boolean().optional() })
    .optional(),
  /** Composer autocomplete. */
  commands: z.boolean().optional(),
  models: z
    .object({ effort: z.boolean().optional(), switchRunning: z.boolean().optional() })
    .optional(),
  /** FB-110: the permission mode of a session, switched with `sessions.setPermissionMode`. */
  permissionMode: z.object({ switchRunning: z.boolean().optional() }).optional(),
  uploads: z.object({ images: z.boolean().optional(), files: z.boolean().optional() }).optional(),
  artifacts: z.boolean().optional(),
  usage: z.boolean().optional(),
  /** Context-window fill ring (AD-118). */
  context: z.object({ categories: z.boolean().optional() }).optional(),
  /** FB-115: the agent proposes the user's next message (`Session.suggestion`). */
  suggestions: z.boolean().optional(),
  activity: z
    .object({ toolErrors: z.boolean().optional(), background: z.boolean().optional() })
    .optional(),
  /** `doctor` and FB-64 drift checks. */
  diagnose: z.boolean().optional(),
});
export type ProviderCapabilities = z.infer<typeof ProviderCapabilities>;

/** Key of a text in a plugin's catalogue (AD-114). */
export const TextCode = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/);
export type TextCode = z.infer<typeof TextCode>;

/** Longest string a plugin may put in a text or a usage field (AD-106). */
export const PROVIDER_TEXT_MAX = 160;
const ShortText = z.string().max(PROVIDER_TEXT_MAX);

/** The plugin's catalogue: reason codes, notices, option labels. At most 500 entries. */
export const TextCatalogue = z
  .record(TextCode, z.object({ en: ShortText, uk: ShortText.optional() }))
  .refine((texts) => Object.keys(texts).length <= 500, { message: "at most 500 texts" });
export type TextCatalogue = z.infer<typeof TextCatalogue>;

/** An active plugin message (health toast); words come from the catalogue under `code`. */
export const ProviderNotice = z.object({
  code: TextCode,
  tone: z.enum(["info", "warn", "error"]),
  args: z.record(z.string(), z.string()).optional(),
});
export type ProviderNotice = z.infer<typeof ProviderNotice>;

export const ProviderState = z.enum(["starting", "on", "restarting", "off"]);
export type ProviderState = z.infer<typeof ProviderState>;

/**
 * FB-83: the state of the link to another hub. `outdated`: that hub lacks a required feature;
 * `main_outdated`: it needs a newer version of this one; `unpaired`: it no longer accepts our key.
 */
export const MachineLink = z.enum([
  "online",
  "connecting",
  "offline",
  "outdated",
  "main_outdated",
  "unpaired",
]);
export type MachineLink = z.infer<typeof MachineLink>;

/** FB-83: what a link plugin reports (`link.changed`), in this hub's clock. */
export const MachineLinkStatus = z.object({
  /** FB-126: the computer's own name as its hub tells it; absent from an older hub. */
  deviceName: z.string().min(1).max(64).optional(),
  /** FB-126: the user set `deviceName` there; else it is the system's host name. */
  deviceNameCustom: z.boolean().optional(),
  link: MachineLink,
  /** When the link got into this state; for `connecting` and `offline`, when it was lost. */
  since: Time,
  /** The last time the other hub was heard; null: not since this hub started. */
  lastSeenAt: Time.nullable(),
  version: z.string().max(64).nullable(),
  os: CoreOs.nullable(),
  /** FB-104: what the other core says it can do (`Meta.features`); absent: not known. */
  features: z.array(z.string().max(64)).max(32).optional(),
  /**
   * FB-116: the road in use, as the core ids of the computers it goes through; empty: direct.
   * Absent: not known.
   */
  roadCores: z.array(z.string().max(64)).max(3).optional(),
  /** FB-116: the other hub's own `Meta.remoteOrigin`; null: it has none; absent: not known. */
  remoteOrigin: z.string().max(512).nullable().optional(),
});
export type MachineLinkStatus = z.infer<typeof MachineLinkStatus>;

/** FB-83: `ProviderInfo.machine`: the provider is another hub, under the user's name for it. */
export const ProviderMachine = MachineLinkStatus.extend({ label: z.string().min(1).max(64) });
export type ProviderMachine = z.infer<typeof ProviderMachine>;

/** `Snapshot.providers[]`: only what the web needs to decide and label (AD-111). */
export const ProviderInfo = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string(),
  state: ProviderState,
  capabilities: ProviderCapabilities,
  texts: TextCatalogue,
  notices: z.array(ProviderNotice),
  /** FB-83: present when the provider is another hub's agents; absent for a local provider. */
  machine: ProviderMachine.optional(),
});
export type ProviderInfo = z.infer<typeof ProviderInfo>;

/** A launch option the web renders as a field. Only `choice` exists; new kinds are additive. */
export const OptionDescriptor = z.discriminatedUnion("kind", [
  z.object({
    id: z.string().min(1).max(64),
    kind: z.literal("choice"),
    labelCode: TextCode,
    helpCode: TextCode.optional(),
    choices: z.array(
      z.object({ value: z.string(), labelCode: TextCode, helpCode: TextCode.optional() }),
    ),
    /** Null: "as the agent's own settings". */
    default: z.string().nullable(),
  }),
]);
export type OptionDescriptor = z.infer<typeof OptionDescriptor>;

const UsageTone = z.enum(["ok", "warn", "critical"]);

export const UsageRow = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), label: ShortText, value: ShortText }),
  z.object({
    kind: z.literal("bar"),
    label: ShortText,
    usedPct: z.number().min(0).max(100),
    valueText: ShortText.optional(),
    resetsAt: Time.optional(),
    tone: UsageTone.optional(),
  }),
  z.object({ kind: z.literal("note"), text: ShortText }),
]);
export type UsageRow = z.infer<typeof UsageRow>;

/**
 * AD-113: a plugin's usage limits, already localised. `indicator` is optional: an account-only
 * snapshot shows nothing in the chat (rule "nothing, hidden"). `valuePct` is the share LEFT.
 */
export const UsageSnapshot = z.object({
  indicator: z
    .object({
      valuePct: z.number().min(0).max(100),
      label: z.string().max(12).optional(),
      tone: UsageTone,
    })
    .optional(),
  panel: z.object({
    title: ShortText,
    sections: z
      .array(z.object({ title: ShortText.optional(), rows: z.array(UsageRow).max(12) }))
      .max(6),
  }),
  fetchedAt: Time,
  refreshable: z.boolean(),
  nextRefreshAt: Time.optional(),
});
export type UsageSnapshot = z.infer<typeof UsageSnapshot>;

/** AD-118: context-window fill of a session. Memory only in the core, never stored. */
export const SessionContext = z.object({
  usedTokens: z.number().int().min(0),
  limitTokens: z.number().int().min(0),
  pct: z.number().min(0).max(100),
  /** Estimated from a transcript instead of asked from the agent. */
  approximate: z.boolean(),
  at: Time,
});
export type SessionContext = z.infer<typeof SessionContext>;

/** FB-115: the longest proposed message a plugin may report. */
export const SESSION_SUGGESTION_MAX = 1000;

/**
 * FB-115: the message the agent expects next from the user, for the composer to offer. It is
 * text of the conversation: memory only in the core, never stored or logged.
 */
export const SessionSuggestion = z.object({
  text: z.string().trim().min(1).max(SESSION_SUGGESTION_MAX),
  at: Time,
});
export type SessionSuggestion = z.infer<typeof SessionSuggestion>;

export const ContextCategory = z.object({
  id: z.string().min(1).max(64),
  label: ShortText,
  tokens: z.number().int().min(0),
  kind: z.enum(["used", "free", "buffer"]),
});
export type ContextCategory = z.infer<typeof ContextCategory>;

/** `GET /api/v1/sessions/{id}/context`. */
export const SessionContextDetail = z.object({ categories: z.array(ContextCategory) });
export type SessionContextDetail = z.infer<typeof SessionContextDetail>;

/** One agent a project could be launched with (AD-111). */
export const LaunchCandidate = z.object({
  provider: z.string(),
  available: z.boolean(),
  reasonCode: z.string().nullable().optional(),
  /** The root holds one of the plugin's `projectMarkers`; ranks only, never hides. */
  markersMatch: z.boolean(),
  options: z.array(OptionDescriptor),
  /** FB-95: a launch may fail for this reason (`signed_out`); warns, never blocks. Open enum. */
  warningCode: z.string().nullable().optional(),
  /** FB-95: the first launch here needs `trustFolder: true` (the user was asked). */
  trustRequired: z.boolean().optional(),
});
export type LaunchCandidate = z.infer<typeof LaunchCandidate>;

/** `GET /api/v1/projects/{projectId}/launch`. */
export const ProjectLaunch = z.object({ providers: z.array(LaunchCandidate) });
export type ProjectLaunch = z.infer<typeof ProjectLaunch>;

/** `provider.updated`: state, capabilities, texts or notices of one provider changed. */
export const ProviderUpdatedData = z.object({ provider: ProviderInfo });
export type ProviderUpdatedData = z.infer<typeof ProviderUpdatedData>;

/** `provider.usage`: the provider's latest usage snapshot (null: none any more). Sequenced, no content. */
export const ProviderUsageData = z.object({
  provider: z.string(),
  usage: UsageSnapshot.nullable(),
});
export type ProviderUsageData = z.infer<typeof ProviderUsageData>;
