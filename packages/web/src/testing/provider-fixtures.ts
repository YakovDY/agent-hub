import type { ProviderInfo } from "@agent-hub/contract";
import { LEGACY_CLAUDE } from "../providers/legacy-claude.ts";

/** A provider with `sessions` and nothing else: every capability-gated element is hidden. */
export const BARE_INFO: ProviderInfo = {
  id: "bare",
  name: "Bare",
  version: "1.0.0",
  state: "on",
  capabilities: { sessions: true },
  texts: {},
  notices: [],
};

/** A provider with every capability (the legacy catalogue under another name). */
export const FULL_INFO: ProviderInfo = {
  ...LEGACY_CLAUDE,
  id: "alpha",
  name: "Alpha",
  version: "1.0.0",
  texts: {
    ...LEGACY_CLAUDE.texts,
    "assistant.name": { en: "Alpha", uk: "Альфа" },
    "no-hooks": { en: "No hooks" },
    "no-hooks.body": { en: "Run `alpha setup` first.", uk: "Запустіть `alpha setup`." },
  },
};
