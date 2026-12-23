import {
  can,
  providerOf as libProviderOf,
  providerText as libProviderText,
} from "@agent-hub/client";
import { BARE_PROVIDER as LIB_BARE_PROVIDER } from "@agent-hub/client/internal";
import type { ProviderInfo } from "@agent-hub/contract";
import { LEGACY_CLAUDE, LEGACY_PROVIDER_ID } from "./legacy-claude.ts";

/**
 * FB-49 P7 (AD-100, AD-114, AD-115): every decision the web takes about an agent provider lives in
 * this folder. A provider is the source of data and logic; the web shows an element only when the
 * provider declares the capability and labels agent-specific things from the provider's texts.
 */

export { type CapabilityPath, can } from "@agent-hub/client";

/** A provider as the web holds it; `legacy` marks the one synthesised for a core without providers. */
export type WebProvider = ProviderInfo & { legacy: boolean };

/** The library's bare provider as the web holds one. */
export const BARE_PROVIDER: WebProvider = { ...LIB_BARE_PROVIDER, legacy: false };

export const LEGACY_PROVIDER: WebProvider = { ...LEGACY_CLAUDE, legacy: true };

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

/** `providerOf` of the library, with the web's bare provider for an unknown id. */
export function providerOf(
  providers: readonly WebProvider[],
  target: { provider?: string | undefined } | null | undefined,
): WebProvider {
  return libProviderOf(providers, target, BARE_PROVIDER);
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

/** A provider's entry of a list that names it in `provider`, as the launch answer does. */
export function entryOfProvider<T extends { provider: string }>(
  entries: readonly T[],
  id: string,
): T | undefined {
  return entries.find((entry) => entry.provider === id);
}

/** A text of the provider's catalogue in the web's language: `uk`, then `en`. */
export function providerText(
  provider: ProviderInfo | undefined,
  code: string,
  args?: Readonly<Record<string, string>>,
): string | null {
  return libProviderText(provider, code, { locale: "uk", args });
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
