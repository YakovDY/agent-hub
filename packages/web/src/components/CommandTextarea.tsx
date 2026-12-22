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
 * Replaces `token` with the chosen command. It goes through the browser's own edit command
 * (`insertText` on the selected range) so native undo (Cmd/Ctrl+Z) brings the typed text back;
 * where that is not available the text is set from React state and `false` is returned.
 */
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
  area.focus();
  area.setSelectionRange(token.start, token.end);
  let native = false;
  try {
    native =
      typeof document.execCommand === "function" &&
      document.execCommand("insertText", false, inserted) &&
      area.value === result.text;
  } catch {
    native = false;
  }
  return { ...result, native };
}

/**
 * The composer's textarea. With a `source`, a command word at the caret (a `/` at the start of
 * the text or after whitespace, no whitespace or second `/` up to the caret; FB-100) opens a
 * listbox of the session's matching commands (ARIA combobox and listbox pattern): ↑/↓ move,
 * Enter or Tab replace that word with `/name `, Esc closes it for that word, a click inserts.
 * Away from the start of the message, commands that run only at the start are not offered.
 * Without a `source` it is a plain textarea.
 */
export function CommandTextarea({
  value,
  onChange,
  placeholder,
  source,
  hideTerminalOnly = false,
  initialActive = 0,
  rows = 3,
  id,
  readOnly = false,
}: {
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
  initialActive?: number;
}) {
  const listId = useId();
  const [active, setActive] = useState(initialActive);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [sel, setSel] = useState({ start: -1, end: -1 });
  const [focused, setFocused] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const pendingCaret = useRef<number | null>(null);

  const token = source && focused && !readOnly ? commandToken(value, sel.start, sel.end) : null;
  const tokenKey = token ? `${token.start}:${value.slice(token.start, token.end)}` : null;
  const wanted = token !== null && dismissedKey !== tokenKey;
  const { commands, loading } = useSessionCommands(source, token !== null);
  const matches = token
    ? offeredCommands(commands, token.query, hideTerminalOnly, isAtMessageStart(value, token))
    : [];
  const open = wanted && matches.length > 0;
  const index = Math.min(active, Math.max(matches.length - 1, 0));
  const optionId = (n: number) => `${listId}-${n}`;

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

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Not while an input method composes (its Enter confirms the text), nor Shift+Enter (newline).
    if (!open || event.nativeEvent.isComposing || (event.key === "Enter" && event.shiftKey)) return;
    const action = menuKey({ count: matches.length, index }, event.key, event.shiftKey);
    if (action === null) return;
    event.preventDefault();
    if (action.kind === "move") setActive(action.index);
    else if (action.kind === "close") setDismissedKey(tokenKey);
    else pick(matches[action.index]);
  }

  const common = {
    rows,
    ...(id === undefined ? {} : { id }),
    value,
    placeholder,
    ...(readOnly ? { readOnly: true } : {}),
    onChange: (event: { target: { value: string } }) => onChange(event.target.value),
  };
  if (!source) return <textarea {...common} />;
  return (
    <div className="command-wrap">
      <textarea
        {...common}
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
        // The ARIA 1.2 combobox pattern on the composer's own text field.
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? optionId(index) : undefined}
      />
      {open && (
        <CommandMenu
          id={listId}
          matches={matches}
          index={index}
          optionId={optionId}
          onPick={pick}
        />
      )}
      {wanted && loading && commands.length === 0 && (
        <p className="command-status muted small" role="status">
          {t("composer.commandsLoading")}
        </p>
      )}
    </div>
  );
}
