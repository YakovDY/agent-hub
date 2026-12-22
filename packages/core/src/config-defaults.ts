import { DEFAULT_UPDATE_SOURCE } from "@agent-hub/platform/update-fetch";

/**
 * FB-49 (AD-117): what the core knows about the default provider without touching its code. The
 * boundary test (AD-115, P6) allows this file to name Claude; nothing else in the core may.
 */

/** The package a legacy or missing `config.json` connects first. */
export const CLAUDE_PACKAGE = "@agent-hub/provider-claude";

/**
 * Top-level `config.json` keys that belong to the Claude provider. A legacy config is lifted into
 * `providerOptions.claude` by these names, and a v2 config's `providerOptions.claude` is lowered
 * back onto them. Temporary until P4 reads `legacyConfigKeys` from the package's own metadata.
 */
export const CLAUDE_LEGACY_KEYS: readonly string[] = [
  "hookPort",
  "claudeBin",
  "pollBusyMs",
  "pollIdleMs",
  "pollDebounceMs",
  "pollMinGapMs",
  "pollTimeoutMs",
  "swttch",
  "maxHosts",
  "launchTimeoutMs",
  "hostCommandTimeoutMs",
  "allowBypassLaunch",
  "sessionHostEntry",
  "hostIdleStopMin",
  "devMcpServers",
  "pluginAnswerFallback",
  "attentionMatchWaitMs",
  "attentionMaxHeld",
  "reconcilePollTimeoutMs",
  "hookGraceMs",
  "endTombstoneMs",
];

/** FB-83: the package that shows another hub; one instance per file in `<home>/machines/`. */
export const REMOTE_PACKAGE = "@agent-hub/provider-remote-core";

/** The provider id of that package; reserved for it (`docs/providers.md`). */
export const CLAUDE_PROVIDER_ID = "claude";

/**
 * FB-49 P6 (AD-117): `agent-hub install` writes the explicit form. A config without
 * `configVersion: 2` gets `configVersion: 2` and `providers` = the Claude package first, then
 * the entries it already lists. Every other key stays where it is (the legacy Claude keys keep
 * working at the top level; the core lowers `providerOptions.claude` onto them). A config that
 * is already version 2 is returned unchanged (`changed: false`).
 */
export function explicitProviderConfig(raw: Record<string, unknown>): {
  config: Record<string, unknown>;
  changed: boolean;
} {
  if (raw.configVersion === 2) return { config: raw, changed: false };
  if (Array.isArray(raw.providers) && raw.providers.some((entry) => typeof entry !== "string")) {
    return { config: raw, changed: false }; // invalid: leave it for the config check to refuse
  }
  const listed = Array.isArray(raw.providers) ? (raw.providers as string[]) : [];
  const providers = [...new Set([CLAUDE_PACKAGE, ...listed])];
  // In version 2 the top-level Claude keys are no longer lifted, so the gateway (timeouts) reads
  // them from `providerOptions.claude`: copy them there, the top-level copies keep working.
  const options =
    typeof raw.providerOptions === "object" && raw.providerOptions !== null
      ? (raw.providerOptions as Record<string, unknown>)
      : {};
  const written =
    typeof options.claude === "object" && options.claude !== null
      ? (options.claude as Record<string, unknown>)
      : {};
  const lifted: Record<string, unknown> = {};
  for (const key of CLAUDE_LEGACY_KEYS) if (Object.hasOwn(raw, key)) lifted[key] = raw[key];
  const claude = { ...lifted, ...written };
  return {
    config: {
      ...raw,
      configVersion: 2,
      providers,
      ...(Object.keys(claude).length > 0 ? { providerOptions: { ...options, claude } } : {}),
    },
    changed: true,
  };
}

/**
 * FB-64: where the hub looks for its own updates by default: the latest GitHub release of the
 * repository, read over plain HTTPS with no sign-in (one constant, in the platform's fetch code).
 * `updates.source` in `config.json` replaces it.
 */
export const UPDATE_SOURCE = DEFAULT_UPDATE_SOURCE;
