import type { ProviderCapabilities, ProviderInfo } from "@agent-hub/contract";
import { LEGACY_CLAUDE, LEGACY_PROVIDER_ID } from "./legacy-claude.ts";

/**
 * FB-49 P7 (AD-100, AD-114, AD-115): every decision the web takes about an agent provider lives in
 * this folder. A provider is the source of data and logic; the web shows an element only when the
 * provider declares the capability and labels agent-specific things from the provider's texts.
 */

/** A provider as the web holds it; `legacy` marks the one synthesised for a core without providers. */
export type WebProvider = ProviderInfo & { legacy: boolean };

type Keys<T> = Exclude<keyof T, symbol | number>;
type Nested<K extends keyof ProviderCapabilities> =
  NonNullable<ProviderCapabilities[K]> extends {
    [key: string]: unknown;
  }
    ? `${K}.${Keys<NonNullable<ProviderCapabilities[K]>>}`
    : never;

/** Every capability key and every nested key (`uploads`, `uploads.images`, ...). */
export type CapabilityPath =
  | Keys<ProviderCapabilities>
  | Nested<"subagents">
  | Nested<"conversation">
  | Nested<"attention">
  | Nested<"models">
  | Nested<"uploads">
  | Nested<"context">
  | Nested<"activity">;

/** A provider with no capability but `sessions` and no texts: what an unknown provider id gets. */
export const BARE_PROVIDER: WebProvider = {
  id: "",
  name: "",
  version: "",
  state: "on",
  capabilities: { sessions: true },
  texts: {},
  notices: [],
  legacy: false,
};

export const LEGACY_PROVIDER: WebProvider = { ...LEGACY_CLAUDE, legacy: true };

/** Whether the provider declares the capability: a `true` flag, or a present object. */
export function can(provider: ProviderInfo | undefined, path: CapabilityPath): boolean {
  if (provider === undefined) return false;
  let value: unknown = provider.capabilities;
  for (const part of path.split(".")) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, part)) return false;
    value = (value as Record<string, unknown>)[part];
  }
  return value === true || (typeof value === "object" && value !== null);
}

const wrapped = new WeakMap<readonly ProviderInfo[], readonly WebProvider[]>();
const LEGACY_LIST: readonly WebProvider[] = [LEGACY_PROVIDER];

/** The providers the UI works with: the snapshot's, or the one legacy Claude when it had none. */
export function effectiveProviders(
  providers: readonly ProviderInfo[] | null | undefined,
): readonly WebProvider[] {
  if (providers === null || providers === undefined) return LEGACY_LIST;
  let list = wrapped.get(providers);
  if (list === undefined) {
    list = providers.map((provider) => ({ ...provider, legacy: false }));
    wrapped.set(providers, list);
  }
  return list;
}

/**
 * The provider of a session (or anything with a `provider` field): an absent field is the default
 * (Claude) provider, never merely the first of the list; an id not in the list is the bare
 * provider (FB-49 P14).
 */
export function providerOf(
  providers: readonly WebProvider[],
  target: { provider?: string | undefined } | null | undefined,
): WebProvider {
  const id = target?.provider ?? LEGACY_PROVIDER_ID;
  return providers.find((provider) => provider.id === id) ?? BARE_PROVIDER;
}

/**
 * The agent's name to show next to a session or request: only while more than one agent provider
 * is on (with one agent a name is noise), else undefined. An absent `providers` is one agent.
 */
export function agentNameShown(
  providers: readonly WebProvider[] | undefined,
  provider: WebProvider,
): string | undefined {
  // FB-83: another computer is named by its own label, never as one more agent.
  if (providers === undefined || provider.machine !== undefined) return undefined;
  const on = providers.filter((p) => p.state === "on" && p.machine === undefined);
  return on.length > 1 ? provider.name : undefined;
}

/**
 * The provider id a session id names: the part before the first `:` (the core prefixes every
 * plugin's ids), else the default provider's (its ids carry no prefix).
 */
export function providerIdOfSessionId(sessionId: string): string {
  const colon = sessionId.indexOf(":");
  return colon > 0 ? sessionId.slice(0, colon) : LEGACY_PROVIDER_ID;
}

/**
 * The provider of a session the page shows: the roster's, else (a history-only session) the one
 * its id names. A prefix of a provider that is not connected is the bare provider, never another one.
 */
export function providerOfSession(
  providers: readonly WebProvider[],
  rosterSession: { provider?: string | undefined } | null | undefined,
  sessionId: string,
): WebProvider {
  if (rosterSession) return providerOf(providers, rosterSession);
  return providerOf(providers, { provider: providerIdOfSessionId(sessionId) });
}

/** The provider with this id, if the roster has one. */
export function providerById(
  providers: readonly WebProvider[],
  id: string,
): WebProvider | undefined {
  return providers.find((provider) => provider.id === id);
}

/**
 * A text of the provider's catalogue: `uk`, then `en`; `{name}` placeholders are filled from
 * `args`. Null when the provider has no text under the code.
 */
export function providerText(
  provider: ProviderInfo | undefined,
  code: string,
  args?: Readonly<Record<string, string>>,
): string | null {
  if (provider === undefined || !Object.hasOwn(provider.texts, code)) return null;
  const entry = provider.texts[code];
  const text = entry?.uk ?? entry?.en;
  if (text === undefined) return null;
  if (args === undefined) return text;
  return text.replace(/\{(\w+)\}/g, (whole, key: string) =>
    Object.hasOwn(args, key) ? (args[key] as string) : whole,
  );
}

/** Providers a project could be launched with: connected and able to launch. */
export function launchProviders(providers: readonly WebProvider[]): readonly WebProvider[] {
  return providers.filter((provider) => provider.state === "on" && can(provider, "launch"));
}

/** Providers that can list a project's non-live sessions. */
export function historyProviders(providers: readonly WebProvider[]): readonly WebProvider[] {
  return providers.filter((provider) => provider.state === "on" && can(provider, "history"));
}

/**
 * The provider id to put in a request's `provider` / `?provider=`: undefined for the legacy
 * provider (a core without providers must see today's requests) and for no provider.
 */
export function requestProviderId(provider: WebProvider | undefined): string | undefined {
  return provider === undefined || provider.legacy ? undefined : provider.id;
}

/** The provider takes images but not other files: the attach control narrows to `image/*`. */
export function uploadsImagesOnly(provider: ProviderInfo | undefined): boolean {
  return can(provider, "uploads.images") && !can(provider, "uploads.files");
}

/** The images among `files` (an images-only provider takes nothing else). */
export function onlyImages(files: readonly File[]): File[] {
  return files.filter((file) => file.type.startsWith("image/"));
}
