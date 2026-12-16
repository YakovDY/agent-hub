import { useRoster } from "../app-state.ts";
import { effectiveProviders, providerOf, type WebProvider } from "./capabilities.ts";

/** The providers the UI works with (the snapshot's, or the legacy Claude provider). */
export function useProviders(): readonly WebProvider[] {
  return effectiveProviders(useRoster().providers);
}

/** The provider of one session (or anything with a `provider` field). */
export function useProviderOf(
  target: { provider?: string | undefined } | null | undefined,
): WebProvider {
  return providerOf(useProviders(), target);
}
