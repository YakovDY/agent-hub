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
