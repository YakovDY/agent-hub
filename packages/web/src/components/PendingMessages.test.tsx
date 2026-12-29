/** FB-120: the waiting block in the conversation both the desktop panel and /m/ draw. */
import type { ConversationItem } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/uk.ts";
import { ConversationView } from "../pages/ConversationPage.tsx";
import type { ConversationState, ConversationStore } from "../state/conversation.ts";
import { PENDING_SHOW_MS, pendingMessages } from "../state/pending-messages.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function item(itemId: string, text: string): ConversationItem {
  return {
    itemId,
    kind: "user_text",
    at: "2026-12-01T10:00:00.000Z",
    agentId: null,
    parentToolUseId: null,
    cut: false,
    text,
  };
}

function view(
  sessionId: string,
  items: ConversationItem[] = [],
  extra: { phase?: ConversationState["phase"]; agentId?: string; phone?: boolean } = {},
): string {
  const state: ConversationState = {
    sessionId,
    agentId: extra.agentId ?? null,
    items,
    olderCursor: null,
    live: true,
    removed: false,
    session: null,
    truncated: false,
    phase: extra.phase ?? "ready",
    error: null,
    loadingEarlier: false,
    stream: { status: "active", reason: null },
  };
  return renderToStaticMarkup(
    <ConversationView
      store={{} as ConversationStore}
      state={state}
      sessionId={sessionId}
      agentId={extra.agentId ?? null}
      rosterSession={{ live: true, state: "working" }}
      // The desktop header shows the status chip itself; /m/ leaves it in this row.
      statusInHeader={!extra.phone}
    />,
  );
}

function send(sessionId: string, id: string, text: string, files: string[] = []) {
  pendingMessages.add(sessionId, { agentMessageId: id, text, files });
  vi.advanceTimersByTime(PENDING_SHOW_MS);
}

describe.each([
  ["desktop", false],
  ["phone", true],
])("messages waiting to be read, %s", (name, phone) => {
  const session = `render-${name}`;

  it("draws them in order under the last item, with their files and the mark", () => {
    send(session, `${name}-1`, "first waiting", ["notes.txt"]);
    send(session, `${name}-2`, "second waiting");
    const html = view(session, [item("x:0", "already there")], { phone });
    const at = (text: string) => html.indexOf(text);
    expect(at("already there")).toBeGreaterThan(-1);
    expect(at("first waiting")).toBeGreaterThan(at("already there"));
    expect(at("second waiting")).toBeGreaterThan(at("first waiting"));
    expect(html).toContain("notes.txt");
    expect(html).toContain(t("conversation.pending.waiting"));
    // No jump or ↑↓ stop counts them.
    expect(html.match(/data-item-id/g)).toHaveLength(1);
    expect(html.match(/data-kind="user_text"/g)).toHaveLength(1);
  });

  it("says so in words when it is not visible after the turn, with no clock", () => {
    send(`${session}-unseen`, `${name}-3`, "lost from sight");
    pendingMessages.markUnseen(`${session}-unseen`, [`${name}-3`]);
    const html = view(`${session}-unseen`, [], { phone });
    expect(html).toContain(t("conversation.pending.unseen"));
    expect(html).not.toContain(t("conversation.pending.waiting"));
    expect(html).not.toContain("read-mark-waiting");
    expect(html).not.toContain(t("conversation.empty"));
  });
});

describe("nothing is drawn", () => {
  it("beside its item, before the page is read, in another session or in a trace", () => {
    send("quiet", "q-1", "hidden text");
    expect(view("quiet", [item("q-1:0", "read by now")])).not.toContain("hidden text");
    expect(view("quiet", [], { phase: "loading" })).not.toContain("hidden text");
    expect(view("other")).not.toContain("hidden text");
    expect(view("quiet", [], { agentId: "a1" })).not.toContain("hidden text");
    expect(view("quiet")).toContain("hidden text");
  });
});
