import {
  CONVERSATION_OUTLINE_LIMITS,
  type ConversationOutline,
  type ConversationOutlineEntry,
} from "@agent-hub/contract";
import {
  type FormEvent,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { formatShortDateTime } from "../i18n/format.ts";
import { t } from "../i18n/uk.ts";
import { anchorPositions, neighbourAnchor, searchable } from "./conversation-scroll.ts";
import { NO_MARK, type SearchMark, splitMatches } from "./search-mark.ts";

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

const MARK_CLASS = {
  plain: "search-mark",
  strong: ["search-mark", "search-mark-current"].join(" "),
};

function when(at: string | null): string {
  if (at === null) return "";
  return formatShortDateTime(at);
}

/** The entries of the "My messages" list or the search results, newest first. */
export function OutlineList({
  entries,
  more,
  emptyText,
  moreText,
  onPick,
  query = null,
  current = null,
  assistantName,
}: {
  /** FB-49: the agent's name from its provider's texts; absent = the generic word. */
  assistantName?: string | undefined;
  /** FB-42: the search text to mark in each snippet (null = no marks). */
  query?: string | null;
  /** FB-42: the match jumped to; its marks are the strong ones. */
  current?: string | null;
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
                {entry.kind === "user_text" ? t("nav.you") : (assistantName ?? t("nav.assistant"))}{" "}
                {when(entry.at)}
              </span>
              <span className="outline-text">
                {query === null
                  ? entry.text
                  : splitMatches(entry.text, query).map((part, at) =>
                      part.match ? (
                        <mark
                          // biome-ignore lint/suspicious/noArrayIndexKey: parts are static per render
                          key={at}
                          className={
                            entry.itemId === current ? MARK_CLASS.strong : MARK_CLASS.plain
                          }
                        >
                          {part.text}
                        </mark>
                      ) : (
                        // biome-ignore lint/suspicious/noArrayIndexKey: parts are static per render
                        <Fragment key={at}>{part.text}</Fragment>
                      ),
                    )}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {more && <p className="muted small">{moreText ?? t("nav.moreMatches")}</p>}
    </>
  );
}

/** The key event of the `/` shortcut, as far as it matters (a DOM `KeyboardEvent` fits). */
export interface ShortcutEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  target: unknown;
}

function typesText(target: unknown): boolean {
  if (typeof target !== "object" || target === null) return false;
  const node = target as { tagName?: unknown; isContentEditable?: unknown };
  if (node.isContentEditable === true) return true;
  return node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.tagName === "SELECT";
}

/** `/` opens the tools panel unless a modifier is held or focus is in a text field. */
export function isToolsShortcut(event: ShortcutEvent): boolean {
  if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return false;
  return !typesText(event.target);
}

/**
 * Anchors and search of one conversation (FB-17, FB-22): row 2 of the conversation header holds
 * `leading` (the short status), Previous / Next user message and the "Tools" toggle. The panel
 * it opens holds the text search, the "My messages" list and `extra`, all over the whole
 * transcript through the outline route, so they reach pages not loaded yet. Picking an entry
 * calls `onJump` and closes the panel.
 */
export function ConversationNav({
  loadOutline,
  onJump,
  getPositions,
  headItemId,
  headAt = null,
  disabled = false,
  start,
  leading,
  actions,
  extra,
  describeError = () => t("nav.outlineError"),
  onHighlight,
  outline = true,
  assistantName,
}: {
  /** FB-49: the provider declares `conversation.outline`; without it no steps, search or lists. */
  outline?: boolean;
  /** FB-49: the agent's name for the outline lists (the provider's `assistant.name`). */
  assistantName?: string | undefined;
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
  /** FB-70: shown first in the row (the desktop header's tabs). */
  start?: ReactNode;
  /** Shown at the start of the row (the short status). */
  leading?: ReactNode;
  /** FB-70: shown between the step pair and the tools toggle (the phone's Interrupt). */
  actions?: ReactNode;
  /** Shown inside the opened panel, under the lists. */
  extra?: ReactNode;
  describeError?: (error: unknown) => string;
  /** FB-42: the text to mark in the messages and the match jumped to; `NO_MARK` when the search is closed. */
  onHighlight?: (mark: SearchMark) => void;
}) {
  const [panel, setPanel] = useState<Panel>(null);
  const [opened, setOpened] = useState(false);
  const panelId = `conv-tools-${useId()}`;
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<OutlineView | null>(null);
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  /** The search match last jumped to (its marks are the strong ones). */
  const [current, setCurrent] = useState<string | null>(null);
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
    if (query !== null) setCurrent(null);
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
    if (result === "missing") setNotice(t("nav.gone"));
  }

  async function pick(itemId: string) {
    cancelSearch();
    setNotice(null);
    if (panel === "search") {
      // The panel stays open so the matches stay marked and Previous / Next match keep working.
      setCurrent(itemId);
    } else {
      setPanel(null);
      setOpened(false);
    }
    await jump(itemId);
  }

  const matches = panel === "search" && view?.status === "ready" ? view.entries : [];
  const matchIndex = current === null ? -1 : matches.findIndex((e) => e.itemId === current);

  async function stepMatch(direction: 1 | -1) {
    const at = matchIndex < 0 ? (direction === 1 ? 0 : matches.length - 1) : matchIndex + direction;
    const entry = matches[at];
    if (entry !== undefined) await pick(entry.itemId);
  }

  const marked = opened && panel === "search" && view?.status === "ready" ? view.query : null;
  const latestHighlight = useRef(onHighlight);
  latestHighlight.current = onHighlight;
  useEffect(() => {
    latestHighlight.current?.(marked === null ? NO_MARK : { query: marked, current });
  }, [marked, current]);

  /** Opens the tools panel and puts the cursor in the search field. */
  function openTools() {
    setOpened(true);
    // After the panel is shown (it is hidden while closed).
    requestAnimationFrame(() => searchInput.current?.focus());
  }

  function closeTools() {
    cancelSearch();
    setOpened(false);
    setCurrent(null);
    toggle.current?.focus();
  }

  const latestOpen = useRef(openTools);
  latestOpen.current = openTools;

  // `/` in the conversation panel, outside a text field, opens the tools (not the browser's ⌘F).
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!isToolsShortcut(event)) return;
      const scope = root.current?.closest(".conversation-panel");
      if (!scope || !(event.target instanceof Node)) return;
      // Focus on <body> (after a click on text or a hidden result button) counts as in the panel.
      if (event.target !== document.body && !scope.contains(event.target)) return;
      event.preventDefault();
      latestOpen.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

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
      setNotice(direction === "previous" ? t("nav.noEarlier") : t("nav.noLater"));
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
    <form className="conversation-search" aria-label={t("nav.searchForm")} onSubmit={submit}>
      <input
        type="search"
        value={text}
        placeholder={t("nav.searchPlaceholder")}
        aria-label={t("nav.searchLabel")}
        maxLength={200}
        disabled={disabled}
        ref={searchInput}
        onChange={(event) => setText(event.target.value)}
      />
    </form>
  );
  const matchNav = matches.length > 0 && (
    <span className="match-nav">
      <button
        type="button"
        className="nav-step"
        onClick={() => void stepMatch(-1)}
        disabled={matchIndex <= 0 && matchIndex !== -1}
        aria-label={t("nav.prevMatch")}
        title={t("nav.prevMatch")}
      >
        {t("nav.prev")}
      </button>
      <button
        type="button"
        className="nav-step"
        onClick={() => void stepMatch(1)}
        disabled={matchIndex === matches.length - 1}
        aria-label={t("nav.nextMatch")}
        title={t("nav.nextMatch")}
      >
        {t("nav.next")}
      </button>
      <span className="muted small" aria-live="polite">
        {t("nav.matchCount", { i: matchIndex + 1, n: matches.length })}
      </span>
    </span>
  );
  const mine = (
    <button
      type="button"
      aria-expanded={panel === "mine"}
      disabled={disabled}
      onClick={() => void togglePanel()}
    >
      {t("nav.mine")}
    </button>
  );
  const results = panel !== null && view !== null && (
    <div className="outline-panel" aria-live="polite">
      {view.status === "loading" && <p className="muted small">{t("common.loading")}</p>}
      {view.status === "failed" && (
        <p className="error small" role="alert">
          {view.error}
        </p>
      )}
      {view.status === "ready" && (
        <OutlineList
          entries={view.entries}
          more={view.more}
          emptyText={panel === "search" ? t("nav.nothingFound") : t("nav.noneYet")}
          moreText={
            panel === "search"
              ? undefined
              : t("nav.onlyLatest", { n: CONVERSATION_OUTLINE_LIMITS.userEntries })
          }
          onPick={(itemId) => void pick(itemId)}
          query={panel === "search" ? view.query : null}
          current={current}
          assistantName={assistantName}
        />
      )}
    </div>
  );

  return (
    <div className="conversation-nav conversation-nav-compact" ref={root}>
      <div className="conversation-nav-bar">
        {start}
        {leading}
        {outline && (
          // biome-ignore lint/a11y/useSemanticElements: a joined button pair, not a form fieldset
          <span className="btn-group" role="group" aria-label={t("nav.stepGroup")}>
            <button
              type="button"
              className="nav-step"
              disabled={disabled}
              onClick={() => void step("previous")}
              aria-label={t("nav.prevLabel")}
              title={t("nav.prevLabel")}
            >
              {t("nav.prev")}
            </button>
            <button
              type="button"
              className="nav-step"
              disabled={disabled}
              onClick={() => void step("next")}
              aria-label={t("nav.nextLabel")}
              title={t("nav.nextLabel")}
            >
              {t("nav.next")}
            </button>
          </span>
        )}
        {actions}
        <button
          type="button"
          ref={toggle}
          className="nav-tools"
          aria-expanded={opened}
          aria-controls={panelId}
          title={t("nav.toolsTitle")}
          onClick={() => {
            if (opened) closeTools();
            else {
              cancelSearch();
              openTools();
            }
          }}
        >
          <span className="nav-tools-label">{t("nav.tools")}</span>
          <span className="nav-tools-icon" aria-hidden="true">
            {t("nav.toolsIcon")}
          </span>
          <span className="nav-tools-box" aria-hidden="true" />
        </button>
      </div>
      {notice && <p className="muted small">{notice}</p>}
      <section
        id={panelId}
        aria-label={t("nav.toolsRegion")}
        className="conversation-nav-open"
        hidden={!opened}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          closeTools();
        }}
      >
        {outline && (
          <div className="conversation-search-bar">
            {search}
            {matchNav}
            {mine}
          </div>
        )}
        {outline && results}
        {extra}
      </section>
    </div>
  );
}
