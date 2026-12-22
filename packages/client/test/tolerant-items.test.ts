import { ConversationPage } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { tolerantItems } from "../src/tolerant-items.ts";

const base = { at: null, agentId: null, parentToolUseId: null, cut: false };

describe("tolerantItems", () => {
  it("turns an item kind this client does not know into an unrecognized item, not a failed parse", () => {
    const page = {
      sessionId: "s",
      agentId: null,
      items: [
        { ...base, itemId: "1:0", kind: "assistant_text", text: "hi" },
        { ...base, itemId: "2:0", kind: "from_the_future", extra: 1 },
      ],
      olderCursor: null,
      headItemId: "2:0",
      live: true,
      truncated: false,
    };
    expect(ConversationPage.safeParse(page).success).toBe(false);
    const parsed = ConversationPage.parse(tolerantItems(page));
    expect(parsed.items.map((i) => i.kind)).toEqual(["assistant_text", "unrecognized"]);
    expect(parsed.items[1]?.raw).toEqual({ type: "item", subtype: "from_the_future" });
  });

  it("leaves everything else alone", () => {
    expect(tolerantItems(null)).toBeNull();
    expect(tolerantItems({ op: "ping" })).toEqual({ op: "ping" });
  });
});
