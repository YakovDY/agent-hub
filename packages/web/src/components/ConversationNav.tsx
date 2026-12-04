import {
  CONVERSATION_OUTLINE_LIMITS,
  type ConversationOutline,
  type ConversationOutlineEntry,
} from "@agent-hub/contract";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { anchorPositions, neighbourAnchor, searchable } from "./conversation-scroll.ts";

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
  moreText,
  onPick,
}: {
  entries: readonly ConversationOutlineEntry[];
  more: boolean;
  emptyText: string;
  /** What to say when `more` is true (default: the search hint). */
  moreText?: string;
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
      {more && (
        <p className="muted small">{moreText ?? "More matches exist; narrow the search."}</p>
      )}
    </>
  );
}

/**
 * Anchors and search of one conversation (FB-17): previous / next user message, a "My messages"
 * list (read when opened) and a text search, all over the whole transcript through the outline
 * route, so they reach pages not loaded yet. Picking an entry calls `onJump`. `compact` (the
 * phone) keeps one row, `leading` + Prev + Next + Find, and opens search, the list and `extra`
 * from the Find button.
 */
export function ConversationNav({
  loadOutline,
  onJump,
  getPositions,
  headItemId,
  headAt = null,
  disabled = false,
  compact = false,
  leading,
  extra,
  describeError = () => "The outline could not be read.",
}: {
  loadOutline: (q?: string) => Promise<ConversationOutline>;
  onJump: (itemId: string) => Promise<JumpResult>;
  /** The user messages in the DOM, the scroll position and the view height (null before mount). */
  getPositions: () => { tops: Map<string, number>; scrollTop: number; height: number } | null;
  /** The newest item held: a changed head means the cached outline is out of date. */
  headItemId: string | null;
  /** That item's time, to place an outline entry that is not held (older or newer). */
  headAt?: string | null;
  /** Nothing to navigate yet (the first page has not loaded). */
  disabled?: boolean;
  compact?: boolean;
  /** Compact only: shown at the start of the row (the status). */
  leading?: ReactNode;
  /** Compact only: shown inside the opened block. */
  extra?: ReactNode;
  describeError?: (error: unknown) => string;
}) {
  const [panel, setPanel] = useState<Panel>(null);
  const [opened, setOpened] = useState(false);
  const [view, setView] = useState<OutlineView | null>(null);
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The user-message outline and the head it was read at, for previous / next. */
  const cache = useRef<{
    entries: ConversationOutlineEntry[];
    head: string | null;
  } | null>(null);
  /** The anchor last jumped to: previous / next move from it while it is in view. */
  const jumped = useRef<string | null>(null);

  function cancelSearch() {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }

  /** Reads the outline into the panel: the user's messages (`null`) or the matches of a text. */
  async function read(query: string | null): Promise<void> {
    const mine = ++seq.current;
    setView({ query, status: "loading", entries: [], more: false, error: null });
    try {
      const outline = await loadOutline(query ?? undefined);
      if (query === null) cache.current = { entries: outline.entries, head: headItemId };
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
    const cancel = () => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    };
    cancel();
    if (!searchable(text)) {
      setPanel((now) => (now === "search" ? null : now));
      return;
    }
    timer.current = setTimeout(() => {
      timer.current = null;
      setPanel("search");
      void latestRead.current(text.trim());
    }, DEBOUNCE_MS);
    return cancel;
  }, [text]);

  async function jump(itemId: string) {
    jumped.current = itemId;
    const result = await onJump(itemId);
    if (result === "missing") setNotice("That message is no longer in the conversation.");
  }

  async function pick(itemId: string) {
    cancelSearch();
    setNotice(null);
    setPanel(null);
    if (compact) setOpened(false);
    await jump(itemId);
  }

  async function togglePanel() {
    cancelSearch();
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
    let entries = cache.current?.entries;
    if (!entries || cache.current?.head !== headItemId) {
      try {
        entries = (await loadOutline()).entries;
        cache.current = { entries, head: headItemId };
      } catch (error) {
        setNotice(describeError(error));
        return;
      }
    }
    const now = getPositions();
    if (!now) return;
    const positions = anchorPositions(entries, now.tops, headAt);
    const target = neighbourAnchor(
      entries.map((e) => e.itemId),
      positions,
      { scrollTop: now.scrollTop, height: now.height },
      direction,
      jumped.current,
    );
    if (target === null) {
      setNotice(
        direction === "previous" ? "No earlier message of yours." : "No later message of yours.",
      );
      return;
    }
    await jump(target);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    cancelSearch();
    if (!searchable(text)) return;
    setPanel("search");
    void read(text.trim());
  }

  const search = (
    <form className="conversation-search" aria-label="Search" onSubmit={submit}>
      <input
        type="search"
        value={text}
        placeholder="Search the conversation"
        aria-label="Search the conversation"
        maxLength={200}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
      />
    </form>
  );
  const mine = (
    <button
      type="button"
      aria-expanded={panel === "mine"}
      disabled={disabled}
      onClick={() => void togglePanel()}
    >
      My messages
    </button>
  );
  const results = panel !== null && view !== null && (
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
          moreText={
            panel === "search"
              ? undefined
              : `Only your latest ${CONVERSATION_OUTLINE_LIMITS.userEntries} messages are listed.`
          }
          onPick={(itemId) => void pick(itemId)}
        />
      )}
    </div>
  );

  return (
    <div className={compact ? "conversation-nav conversation-nav-compact" : "conversation-nav"}>
      <div className="conversation-nav-bar">
        {compact && leading}
        <button
          type="button"
          disabled={disabled}
          onClick={() => void step("previous")}
          aria-label="Previous message of yours"
        >
          ↑ Prev
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => void step("next")}
          aria-label="Next message of yours"
        >
          ↓ Next
        </button>
        {compact ? (
          <button
            type="button"
            aria-expanded={opened}
            onClick={() => {
              cancelSearch();
              setOpened((now) => !now);
            }}
          >
            Find
          </button>
        ) : (
          <>
            {mine}
            {search}
          </>
        )}
      </div>
      {notice && <p className="muted small">{notice}</p>}
      {compact && opened && (
        <div className="conversation-nav-open">
          {search}
          {mine}
          {results}
          {extra}
        </div>
      )}
      {!compact && results}
    </div>
  );
}
