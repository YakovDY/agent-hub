import { readFileSync } from "node:fs";
import { DEFAULT_UPDATE_SOURCE } from "@agent-hub/platform/update-fetch";
import { declaredProviders } from "./providers/runtime/resolve.ts";

/**
 * FB-49 (AD-117), FB-94: what the core knows about the providers it connects by itself. It is data:
 * `agentHub.defaultProviders` of the core's package.json names the packages, and each package's own
 * metadata says its id and the top-level config keys its options replace.
 */

export interface DefaultProvider {
  specifier: string;
  /** The package's declared id; null when it declares none or cannot be found. */
  id: string | null;
  /** Top-level `config.json` keys that are lifted into `providerOptions.<id>`. */
  legacyConfigKeys: readonly string[];
}

/** The packages a legacy or missing `config.json` connects first. */
export function readDefaultProviders(
  packageJsonUrl: URL = new URL("../package.json", import.meta.url),
): DefaultProvider[] {
  const pkg = JSON.parse(readFileSync(packageJsonUrl, "utf8")) as {
    agentHub?: { defaultProviders?: string[] };
  };
  return (pkg.agentHub?.defaultProviders ?? []).map((specifier) => {
    const meta = declaredProviders([specifier])[0]?.meta;
    return { specifier, id: meta?.id ?? null, legacyConfigKeys: meta?.legacyConfigKeys ?? [] };
  });
}

let cached: DefaultProvider[] | null = null;

export function defaultProviders(): readonly DefaultProvider[] {
  cached ??= readDefaultProviders();
  return cached;
}

/** The default packages' specifiers: what `agent-hub` connects and sets up by itself. */
export function defaultPackages(): string[] {
  return defaultProviders().map((item) => item.specifier);
}

/** FB-83: the package that shows another hub; one instance per file in `<home>/machines/`. */
export const REMOTE_PACKAGE = "@agent-hub/provider-remote-core";

/**
 * FB-49 P6 (AD-117): `agent-hub install` writes the explicit form. A config without
 * `configVersion: 2` gets `configVersion: 2` and `providers` = the default packages first, then
 * the entries it already lists. Every other key stays where it is (the legacy keys keep working
 * at the top level; the core lowers `providerOptions.<id>` onto them). A config that is already
 * version 2 is returned unchanged (`changed: false`).
 */
export function explicitProviderConfig(
  raw: Record<string, unknown>,
  defaults: readonly DefaultProvider[] = defaultProviders(),
): {
  config: Record<string, unknown>;
  changed: boolean;
} {
  if (raw.configVersion === 2) return { config: raw, changed: false };
  if (Array.isArray(raw.providers) && raw.providers.some((entry) => typeof entry !== "string")) {
    return { config: raw, changed: false }; // invalid: leave it for the config check to refuse
  }
  const listed = Array.isArray(raw.providers) ? (raw.providers as string[]) : [];
  const providers = [...new Set([...defaults.map((item) => item.specifier), ...listed])];
  // In version 2 the top-level keys are no longer lifted, so the gateway (timeouts) reads them
  // from `providerOptions.<id>`: copy them there, the top-level copies keep working.
  const options =
    typeof raw.providerOptions === "object" && raw.providerOptions !== null
      ? (raw.providerOptions as Record<string, unknown>)
      : {};
  const added: Record<string, unknown> = {};
  for (const { id, legacyConfigKeys } of defaults) {
    if (id === null) continue;
    const written =
      typeof options[id] === "object" && options[id] !== null
        ? (options[id] as Record<string, unknown>)
        : {};
    const lifted: Record<string, unknown> = {};
    for (const key of legacyConfigKeys) if (Object.hasOwn(raw, key)) lifted[key] = raw[key];
    const merged = { ...lifted, ...written };
    if (Object.keys(merged).length > 0) added[id] = merged;
  }
  return {
    config: {
      ...raw,
      configVersion: 2,
      providers,
      ...(Object.keys(added).length > 0 ? { providerOptions: { ...options, ...added } } : {}),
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
