import { readEventData } from "@agent-hub/client/internal";
import {
  type EventEnvelope,
  EventTypes,
  type SessionCommand,
  type SessionCommands,
  SessionCommandsChangedEventData,
} from "@agent-hub/contract";
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { t } from "../i18n/uk.ts";
import {
  applyCommand,
  type CommandToken,
  commandToken,
  isAtMessageStart,
  menuKey,
  offeredCommands,
} from "./command-complete.ts";
import { CommandsLoader } from "./commands-loader.ts";
import { Layer } from "./ModelEffortPicker.tsx";
import { offeredSuggestion, suggestionKey } from "./suggestion.ts";
import { usePlacement } from "./use-placement.ts";

/** Where a composer gets its session's commands (FB-24). */
export interface CommandsSource {
  sessionId: string;
  load: () => Promise<SessionCommands>;
  /** The event socket: `session.commands.changed` refetches an already loaded list. */
  socket?: { onEvent(listener: (event: EventEnvelope) => void): () => void };
}

/** Whether `event` says this session's command list changed. */
export function isCommandsChanged(event: EventEnvelope, sessionId: string): boolean {
  if (event.type !== EventTypes.sessionCommandsChanged) return false;
  return readEventData(SessionCommandsChangedEventData, event.data)?.sessionId === sessionId;
}

/**
 * The session's command list, fetched once when first `wanted` (the first `/` typed) and again
 * on `session.commands.changed`; memory only. A failed read, or a `none` answer, leaves the list empty and is
 * tried again the next time the menu is wanted.
 */
export function useSessionCommands(
  source: CommandsSource | undefined,
  wanted: boolean,
): { commands: SessionCommand[]; loading: boolean } {
  const [commands, setCommands] = useState<SessionCommand[]>([]);
  const [loading, setLoading] = useState(false);
  const current = useRef(source);
  current.current = source;
  const sessionId = source?.sessionId;
  const loader = useRef<CommandsLoader | null>(null);
  if (loader.current === null) {
    loader.current = new CommandsLoader(() => current.current?.load() ?? null, {
      commands: setCommands,
      loading: setLoading,
    });
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new session starts over
  useEffect(() => {
    loader.current?.reset();
  }, [sessionId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the loader reads refs
  useEffect(() => {
    if (wanted && source) loader.current?.want();
  }, [wanted, sessionId]);

  const socket = source?.socket;
  useEffect(() => {
    if (!socket || sessionId === undefined) return;
    return socket.onEvent((event) => {
      if (isCommandsChanged(event, sessionId)) loader.current?.changed();
    });
  }, [socket, sessionId]);

  return { commands, loading };
}

/** One menu entry's text parts; the description is cut to one line by CSS. */
export function CommandOption({
  command,
  id,
  active,
  onPick,
}: {
  command: SessionCommand;
  id: string;
  active: boolean;
  onPick: () => void;
}) {
  return (
    <div
      id={id}
      role="option"
      tabIndex={-1}
      aria-selected={active}
      className={active ? "command-option active" : "command-option"}
      // Keeps the focus in the textarea; the pick happens before it could blur.
      onMouseDown={(event) => {
        event.preventDefault();
        onPick();
      }}
    >
      <span className="command-name">/{command.name}</span>
      {command.argumentHint !== undefined && (
        <span className="command-hint">{command.argumentHint}</span>
      )}
      {command.description !== "" && <span className="command-desc">{command.description}</span>}
    </div>
  );
}

/** The listbox of matching commands (presentational). */
export function CommandMenu({
  id,
  matches,
  index,
  optionId,
  onPick,
}: {
  id: string;
  matches: readonly SessionCommand[];
  index: number;
  optionId: (n: number) => string;
  onPick: (command: SessionCommand) => void;
}) {
  return (
    <div id={id} role="listbox" className="command-menu" aria-label={t("composer.commands")}>
      {matches.map((command, n) => (
        <CommandOption
          key={command.name}
          command={command}
          id={optionId(n)}
          active={n === index}
          onPick={() => onPick(command)}
        />
      ))}
    </div>
  );
}

/**
 * Puts `inserted` in place of `start`…`end` through the browser's own edit command (`insertText`
 * on the selected range), so native undo (Cmd/Ctrl+Z) brings the typed text back. `false` where
 * that is not available: the caller then sets the text from React state.
 */
function insertNative(
  area: HTMLTextAreaElement,
  start: number,
  end: number,
  inserted: string,
): boolean {
  const expected = area.value.slice(0, start) + inserted + area.value.slice(end);
  area.focus();
  area.setSelectionRange(start, end);
  try {
    return (
      typeof document.execCommand === "function" &&
      document.execCommand("insertText", false, inserted) &&
      area.value === expected
    );
  } catch {
    return false;
  }
}

/** Replaces `token` with the chosen command (see `insertNative`). */
function insertCommand(
  area: HTMLTextAreaElement,
  token: Pick<CommandToken, "start" | "end">,
  command: SessionCommand,
): { text: string; caret: number; native: boolean } {
  const result = applyCommand(area.value, token, command);
  const inserted = result.text.slice(
    token.start,
    result.text.length - (area.value.length - token.end),
  );
  return { ...result, native: insertNative(area, token.start, token.end, inserted) };
}

/** FB-115: the Tab key's arrow to a stop, drawn like the composer's other icons. */
const TAKE_ICON = (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
    <path
      d="M3.5 12h13M11.5 7l5 5-5 5M20.5 6v12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/**
 * The composer's textarea. With a `source`, a command word at the caret (a `/` at the start of
 * the text or after whitespace, no whitespace or second `/` up to the caret; FB-100) opens a
 * listbox of the session's matching commands (ARIA combobox and listbox pattern): ↑/↓ move,
 * Enter or Tab replace that word with `/name `, Esc closes it for that word, a click inserts.
 * Away from the start of the message, commands that run only at the start are not offered.
 * Without a `source` it is a plain textarea.
 *
 * FB-115: with a `suggestion` and an empty, writable field, the suggestion is the placeholder:
 * Tab or → (or the button in the field's corner) insert it without sending, Esc dismisses it.
 * A caller that passes the prop, even as null, keeps the wrapper, so the field is not remounted
 * (and keeps focus and undo) when a suggestion comes or goes.
 */
export function CommandTextarea({
  value,
  onChange,
  placeholder,
  source,
  hideTerminalOnly = false,
  menuSide = "up",
  initialActive = 0,
  rows = 3,
  id,
  readOnly = false,
  suggestion,
  onDismissSuggestion,
}: {
  /** FB-115: the message the agent proposes next. */
  suggestion?: string | null | undefined;
  /** The suggestion is not to be offered again: Esc, or it was taken. */
  onDismissSuggestion?: (() => void) | undefined;
  /** FB-83 R5: the text of an unsettled command: shown, not changed. */
  readOnly?: boolean;
  /** The textarea's id, for an outer `<label htmlFor>`. */
  id?: string;
  rows?: number;
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  source?: CommandsSource | undefined;
  /** The phone hides commands that need the terminal. */
  hideTerminalOnly?: boolean;
  /** Where the command list opens when there is room: above a composer, below a form's field. */
  menuSide?: "up" | "down";
  initialActive?: number;
}) {
  const listId = useId();
  const [active, setActive] = useState(initialActive);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [sel, setSel] = useState({ start: -1, end: -1 });
  const [focused, setFocused] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);

  const token = source && focused && !readOnly ? commandToken(value, sel.start, sel.end) : null;
  const tokenKey = token ? `${token.start}:${value.slice(token.start, token.end)}` : null;
  const wanted = token !== null && dismissedKey !== tokenKey;
  const { commands, loading } = useSessionCommands(source, token !== null);
  const matches = token
    ? offeredCommands(commands, token.query, hideTerminalOnly, isAtMessageStart(value, token))
    : [];
  const open = wanted && matches.length > 0;
  // FB-127: in the top-level layer, so no panel cuts the list and it stays inside the window.
  const place = usePlacement({ open, anchor: wrap, layer, width: "anchor", direction: menuSide });
  const index = Math.min(active, Math.max(matches.length - 1, 0));
  const optionId = (n: number) => `${listId}-${n}`;
  const offered = offeredSuggestion(suggestion, value, readOnly);

  function syncSelection() {
    const node = area.current;
    if (!node) return;
    setSel((prev) =>
      prev.start === node.selectionStart && prev.end === node.selectionEnd
        ? prev
        : { start: node.selectionStart, end: node.selectionEnd },
    );
  }

  // A value set from outside (a restored draft, a cleared composer, the fallback insert) moves
  // the caret without an event: read it again, and place the caret a fallback insert asked for.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the text changes
  useLayoutEffect(() => {
    const node = area.current;
    if (!node) return;
    if (pendingCaret.current !== null) {
      node.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
    syncSelection();
  }, [value]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new word starts at the top
  useEffect(() => {
    setActive(0);
  }, [token?.start, token?.query]);

  useEffect(() => {
    if (!open) return;
    const node = document.getElementById(optionId(index));
    node?.scrollIntoView?.({ block: "nearest" });
  });

  function pick(command: SessionCommand | undefined) {
    const node = area.current;
    if (!command || !node || !token) return;
    const done = insertCommand(node, token, command);
    if (done.native) {
      // `insertText` already fired the input event; only the caret may differ (a space reused).
      node.setSelectionRange(done.caret, done.caret);
    } else {
      pendingCaret.current = done.caret;
      onChange(done.text);
    }
    setDismissedKey(null);
    setSel({ start: done.caret, end: done.caret });
  }

  function take() {
    const node = area.current;
    if (!node || offered === null) return;
    if (!insertNative(node, 0, node.value.length, offered)) {
      pendingCaret.current = offered.length;
      onChange(offered);
    }
    setSel({ start: offered.length, end: offered.length });
    onDismissSuggestion?.();
  }

  /** The open menu's keys; `true` when it used this one. */
  function menuKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    // Not while an input method composes (its Enter confirms the text), nor Shift+Enter (newline).
    if (!open || event.nativeEvent.isComposing || (event.key === "Enter" && event.shiftKey)) {
      return false;
    }
    const action = menuKey({ count: matches.length, index }, event.key, event.shiftKey);
    if (action === null) return false;
    event.preventDefault();
    if (action.kind === "move") setActive(action.index);
    else if (action.kind === "close") setDismissedKey(tokenKey);
    else pick(matches[action.index]);
    return true;
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // The command menu has priority over the suggestion.
    if (menuKeyDown(event) || offered === null) return;
    const action = suggestionKey({
      key: event.key,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      isComposing: event.nativeEvent.isComposing,
    });
    if (action === "take") {
      event.preventDefault();
      take();
    } else if (action === "dismiss" && onDismissSuggestion) {
      // Not also the meadow's Esc, which cancels pending sends.
      event.stopPropagation();
      event.preventDefault();
      onDismissSuggestion();
    }
  }

  const common = {
    rows,
    ...(id === undefined ? {} : { id }),
    value,
    placeholder,
    // FB-130: prose to an agent; the browser marks its spelling.
    spellCheck: true,
    ...(readOnly ? { readOnly: true } : {}),
    onChange: (event: { target: { value: string } }) => onChange(event.target.value),
  };
  if (!source && suggestion === undefined) return <textarea {...common} />;
  return (
    <div className={offered === null ? "command-wrap" : "command-wrap suggesting"} ref={wrap}>
      <textarea
        {...common}
        {...(offered === null
          ? {}
          : // The field keeps its name while the placeholder is the suggestion.
            { placeholder: offered, ...(id === undefined ? { "aria-label": placeholder } : {}) })}
        ref={area}
        onKeyDown={onKeyDown}
        onKeyUp={syncSelection}
        onClick={syncSelection}
        onSelect={syncSelection}
        onFocus={() => {
          setFocused(true);
          syncSelection();
        }}
        onBlur={() => setFocused(false)}
        {...(source
          ? {
              // The ARIA 1.2 combobox pattern on the composer's own text field.
              role: "combobox",
              "aria-autocomplete": "list" as const,
              "aria-expanded": open,
              "aria-haspopup": "listbox" as const,
              "aria-controls": open ? listId : undefined,
              "aria-activedescendant": open ? optionId(index) : undefined,
            }
          : {})}
      />
      {offered !== null && (
        <button
          type="button"
          className="icon-btn has-tip suggestion-take"
          aria-label={t("composer.suggestionTake")}
          data-tip={t("composer.suggestionTakeTip")}
          // Keeps the focus where it is until the click puts it in the textarea.
          onMouseDown={(event) => event.preventDefault()}
          onClick={take}
        >
          {TAKE_ICON}
        </button>
      )}
      {open && (
        <Layer>
          <div className="command-layer" ref={layer} style={place.style}>
            <CommandMenu
              id={listId}
              matches={matches}
              index={index}
              optionId={optionId}
              onPick={pick}
            />
          </div>
        </Layer>
      )}
      {wanted && loading && commands.length === 0 && (
        <p className="command-status muted small" role="status">
          {t("composer.commandsLoading")}
        </p>
      )}
    </div>
  );
}
