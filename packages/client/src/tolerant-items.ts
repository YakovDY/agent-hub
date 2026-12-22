import { ConversationItemKind, ConversationPage } from "@agent-hub/contract";
import type { Schema } from "./tolerant.ts";

/**
 * A page or frame of conversation items from a core newer than this client: an item whose `kind`
 * this client does not know (FB-85 added `question`) becomes an `unrecognized` item instead of
 * failing the whole parse. Anything that is not a list of items is returned untouched.
 */
export function tolerantItems(json: unknown): unknown {
  if (typeof json !== "object" || json === null) return json;
  const items = (json as { items?: unknown }).items;
  if (!Array.isArray(items)) return json;
  const known = new Set<string>(ConversationItemKind.options);
  return {
    ...json,
    items: items.map((item) => {
      if (typeof item !== "object" || item === null) return item;
      const kind = (item as { kind?: unknown }).kind;
      if (typeof kind !== "string" || known.has(kind)) return item;
      const { itemId, at, agentId, parentToolUseId } = item as Record<string, unknown>;
      return {
        itemId,
        at,
        agentId,
        parentToolUseId,
        kind: "unrecognized",
        cut: false,
        raw: { type: "item", subtype: kind.slice(0, 64) },
      };
    }),
  };
}

/** The schema of a conversation page, tolerant of item kinds a newer core adds. */
export const ConversationPageSchema: Schema<ConversationPage> = {
  prepare: tolerantItems,
  safeParse: (value) => ConversationPage.safeParse(value),
  parse: (value) => ConversationPage.parse(tolerantItems(value)),
};
