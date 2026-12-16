import { useRoster } from "../app-state.ts";
import { effectiveProviders, type WebProvider } from "./capabilities.ts";

/** The providers the UI works with (the snapshot's, or the legacy Claude provider). */
export function useProviders(): readonly WebProvider[] {
  return effectiveProviders(useRoster().providers);
}
