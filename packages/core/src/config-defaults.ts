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
  const listed = Array.isArray(raw.providers)
    ? raw.providers.filter((entry): entry is string => typeof entry === "string")
    : [];
  const providers = [...new Set([CLAUDE_PACKAGE, ...listed])];
  return { config: { ...raw, configVersion: 2, providers }, changed: true };
}
