import type { ConversationOutline, ConversationOutlineEntry } from "@agent-hub/contract";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { neighbourAnchor, searchable } from "./conversation-scroll.ts";

/** What a jump ended with (`LoadUntilResult` of the store, as far as the nav cares). */
export type JumpResult = "held" | "missing" | "failed" | "stale";

type Panel = "mine" | "search" | null;

interface OutlineView {
  /** What was asked: `null` = the user's messages, else the search text. */
  query: string | null;
  status: "loading" | "ready" | "failed";
  entries: readonly ConversationOutlineEntry[];
  more: boolean;
  error: string | null;
}

const DEBOUNCE_MS = 300;

function when(at: string | null): string {
  if (at === null) return "";
  return new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** The entries of the "My messages" list or the search results, newest first. */
export function OutlineList({
  entries,
  more,
  emptyText,
  onPick,
}: {
  entries: readonly ConversationOutlineEntry[];
  more: boolean;
  emptyText: string;
  onPick: (itemId: string) => void;
}) {
  if (entries.length === 0) return <p className="muted small">{emptyText}</p>;
  return (
    <>
      <ul className="outline-list">
        {entries.map((entry) => (
          <li key={entry.itemId}>
            <button
              type="button"
              className="outline-entry"
              data-kind={entry.kind}
              onClick={() => onPick(entry.itemId)}
            >
              <span className="outline-meta muted small">
                {entry.kind === "user_text" ? "You" : "Claude"} {when(entry.at)}
              </span>
              <span className="outline-text">{entry.text}</span>
            </button>
          </li>
        ))}
      </ul>
      {more && <p className="muted small">More matches exist; narrow the search.</p>}
    </>
  );
}

/**
 * Anchors and search of one conversation (FB-17): previous / next user message, a "My messages"
 * list (read when opened) and a text search, all over the whole transcript through the outline
 * route, so they reach pages not loaded yet. Picking an entry calls `onJump`.
 */
export function ConversationNav({
  loadOutline,
  onJump,
  getPositions,
  headItemId,
  describeError = () => "The outline could not be read.",
}: {
  loadOutline: (q?: string) => Promise<ConversationOutline>;
  onJump: (itemId: string) => Promise<JumpResult>;
  /** The user messages in the DOM and the scroll position (null before the area mounts). */
  getPositions: () => { tops: Map<string, number>; scrollTop: number } | null;
  /** The newest item held: a changed head means the cached outline is out of date. */
  headItemId: string | null;
  describeError?: (error: unknown) => string;
}) {
  const [panel, setPanel] = useState<Panel>(null);
  const [view, setView] = useState<OutlineView | null>(null);
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const seq = useRef(0);
  /** The user-message outline and the head it was read at, for previous / next. */
  const cache = useRef<{ ids: string[]; head: string | null } | null>(null);

  /** Reads the outline into the panel: the user's messages (`null`) or the matches of a text. */
  async function read(query: string | null): Promise<void> {
    const mine = ++seq.current;
    setView({ query, status: "loading", entries: [], more: false, error: null });
    try {
      const outline = await loadOutline(query ?? undefined);
      if (query === null) {
        cache.current = { ids: outline.entries.map((e) => e.itemId), head: headItemId };
      }
      if (mine !== seq.current) return;
      setView({
        query,
        status: "ready",
        // The user's messages arrive oldest first, matches newest first: show newest first.
        entries: query === null ? [...outline.entries].reverse() : outline.entries,
        more: outline.more,
        error: null,
      });
    } catch (error) {
      if (mine !== seq.current) return;
      setView({ query, status: "failed", entries: [], more: false, error: describeError(error) });
    }
  }

  const latestRead = useRef(read);
  latestRead.current = read;

  // Search as the user types, after a pause; shorter than 2 characters sends nothing.
  useEffect(() => {
    if (!searchable(text)) {
      setPanel((now) => (now === "search" ? null : now));
      return;
    }
    const timer = setTimeout(() => {
      setPanel("search");
      void latestRead.current(text.trim());
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text]);

  async function pick(itemId: string) {
    setNotice(null);
    setPanel(null);
    const result = await onJump(itemId);
    if (result === "missing") setNotice("That message is no longer in the conversation.");
  }

  async function togglePanel() {
    setNotice(null);
    if (panel === "mine") {
      setPanel(null);
      return;
    }
    setPanel("mine");
    await read(null);
  }

  async function step(direction: "previous" | "next") {
    setNotice(null);
    let ids = cache.current?.ids;
    if (!ids || cache.current?.head !== headItemId) {
      try {
        const outline = await loadOutline();
        ids = outline.entries.map((e) => e.itemId);
        cache.current = { ids, head: headItemId };
      } catch (error) {
        setNotice(describeError(error));
        return;
      }
    }
    const positions = getPositions();
    if (!positions) return;
    const target = neighbourAnchor(ids, positions.tops, positions.scrollTop, direction);
    if (target === null) {
      setNotice(
        direction === "previous" ? "No earlier message of yours." : "No later message of yours.",
      );
      return;
    }
    const result = await onJump(target);
    if (result === "missing") setNotice("That message is no longer in the conversation.");
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!searchable(text)) return;
    setPanel("search");
    void read(text.trim());
  }

  return (
    <div className="conversation-nav">
      <div className="conversation-nav-bar">
        <button
          type="button"
          onClick={() => void step("previous")}
          aria-label="Previous message of yours"
        >
          ↑ Prev
        </button>
        <button type="button" onClick={() => void step("next")} aria-label="Next message of yours">
          ↓ Next
        </button>
        <button type="button" aria-expanded={panel === "mine"} onClick={() => void togglePanel()}>
          My messages
        </button>
        <form className="conversation-search" aria-label="Search" onSubmit={submit}>
          <input
            type="search"
            value={text}
            placeholder="Search the conversation"
            aria-label="Search the conversation"
            maxLength={200}
            onChange={(event) => setText(event.target.value)}
          />
        </form>
      </div>
      {notice && <p className="muted small">{notice}</p>}
      {panel !== null && view !== null && (
        <div className="outline-panel" aria-live="polite">
          {view.status === "loading" && <p className="muted small">Loading…</p>}
          {view.status === "failed" && (
            <p className="error small" role="alert">
              {view.error}
            </p>
          )}
          {view.status === "ready" && (
            <OutlineList
              entries={view.entries}
              more={view.more}
              emptyText={panel === "search" ? "Nothing found." : "No messages of yours yet."}
              onPick={(itemId) => void pick(itemId)}
            />
          )}
        </div>
      )}
    </div>
  );
}
