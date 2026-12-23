/**
 * What to show for an agent provider: decide by its declared capabilities, never by its name, and
 * label its things with its own texts.
 */
import type { ProviderCapabilities, ProviderInfo } from "@agent-hub/contract";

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
  | Nested<"permissionMode">
  | Nested<"uploads">
  | Nested<"context">
  | Nested<"activity">;

/** The provider of anything that names none (an absent `provider` field). */
export const DEFAULT_PROVIDER_ID = "claude";

/** A provider with no capability but `sessions` and no texts: what an unknown provider id gets. */
export const BARE_PROVIDER: ProviderInfo = {
  id: "",
  name: "",
  version: "",
  state: "on",
  capabilities: { sessions: true },
  texts: {},
  notices: [],
};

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

/**
 * The provider of a session (or anything with a `provider` field): an absent field is the default
 * provider, never merely the first of the list; an id that is not in the list gets `fallback`, a
 * provider that can do nothing.
 */
export function providerOf<P extends ProviderInfo = ProviderInfo>(
  providers: readonly P[] | null | undefined,
  target: { provider?: string | undefined } | null | undefined,
  fallback: P = BARE_PROVIDER as P,
): P {
  const id = target?.provider ?? DEFAULT_PROVIDER_ID;
  return providers?.find((provider) => provider.id === id) ?? fallback;
}

/**
 * A text of the provider's catalogue in `locale` (`en` when it has none, or no `locale` is
 * given), with `{name}` placeholders filled from `args`. Null when the provider has no text
 * under the code.
 */
export function providerText(
  provider: ProviderInfo | undefined,
  code: string,
  options: { locale?: string; args?: Readonly<Record<string, string>> | undefined } = {},
): string | null {
  if (provider === undefined || !Object.hasOwn(provider.texts, code)) return null;
  const entry: Readonly<Record<string, unknown>> = provider.texts[code] ?? {};
  const { locale = "en", args } = options;
  const chosen = Object.hasOwn(entry, locale) ? entry[locale] : undefined;
  const text = chosen ?? entry.en;
  if (typeof text !== "string") return null;
  if (args === undefined) return text;
  return text.replace(/\{(\w+)\}/g, (whole, key: string) =>
    Object.hasOwn(args, key) ? (args[key] as string) : whole,
  );
}
