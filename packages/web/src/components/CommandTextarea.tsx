import {
  type EventEnvelope,
  EventTypes,
  type SessionCommand,
  type SessionCommands,
  SessionCommandsChangedEventData,
} from "@agent-hub/contract";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { t } from "../i18n/uk.ts";
import { commandQuery, insertedText, matchCommands, menuKey } from "./command-complete.ts";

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
  const parsed = SessionCommandsChangedEventData.safeParse(event.data);
  return parsed.success && parsed.data.sessionId === sessionId;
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
  const loaded = useRef(false);
  const inFlight = useRef(0);
  const current = useRef(source);
  current.current = source;
  const sessionId = source?.sessionId;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new session starts over
  useEffect(() => {
    loaded.current = false;
    setCommands([]);
  }, [sessionId]);

  function fetchNow() {
    const active = current.current;
    if (!active) return;
    inFlight.current += 1;
    const mine = inFlight.current;
    setLoading(true);
    active.load().then(
      (answer) => {
        if (mine !== inFlight.current) return;
        // FB-84: a `none` answer is a failed listing; it is not kept, the next `/` asks again.
        loaded.current = answer.source !== "none";
        setCommands(answer.commands);
        setLoading(false);
      },
      () => {
        if (mine !== inFlight.current) return;
        loaded.current = false;
        setLoading(false);
      },
    );
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: fetchNow only reads refs
  useEffect(() => {
    if (wanted && !loaded.current && source) fetchNow();
  }, [wanted, sessionId]);

  const socket = source?.socket;
  // biome-ignore lint/correctness/useExhaustiveDependencies: fetchNow only reads refs
  useEffect(() => {
    if (!socket || sessionId === undefined) return;
    return socket.onEvent((event) => {
      if (loaded.current && isCommandsChanged(event, sessionId)) fetchNow();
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
 * The composer's textarea. With a `source`, a message that starts with `/` (no whitespace yet)
 * opens a listbox of the session's matching commands (ARIA combobox and listbox pattern):
 * ↑/↓ move, Enter or Tab insert `/name ` , Esc closes, a click inserts. Without a `source` it is
 * a plain textarea.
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
}: {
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
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const query = source ? commandQuery(value) : null;
  const wanted = query !== null && dismissedFor !== value;
  const { commands, loading } = useSessionCommands(source, query !== null);
  const matches = query === null ? [] : matchCommands(commands, query, hideTerminalOnly);
  const open = wanted && matches.length > 0;
  const index = Math.min(active, Math.max(matches.length - 1, 0));
  const optionId = (n: number) => `${listId}-${n}`;
  const area = useRef<HTMLTextAreaElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new query starts at the top
  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const node = document.getElementById(optionId(index));
    node?.scrollIntoView?.({ block: "nearest" });
  });

  function pick(command: SessionCommand | undefined) {
    if (!command) return;
    onChange(insertedText(command));
    setDismissedFor(null);
    area.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Not while an input method composes (its Enter confirms the text), nor Shift+Enter (newline).
    if (!open || event.nativeEvent.isComposing || (event.key === "Enter" && event.shiftKey)) return;
    const action = menuKey({ count: matches.length, index }, event.key, event.shiftKey);
    if (action === null) return;
    event.preventDefault();
    if (action.kind === "move") setActive(action.index);
    else if (action.kind === "close") setDismissedFor(value);
    else pick(matches[action.index]);
  }

  const common = {
    rows,
    ...(id === undefined ? {} : { id }),
    value,
    placeholder,
    onChange: (event: { target: { value: string } }) => onChange(event.target.value),
  };
  if (!source) return <textarea {...common} />;
  return (
    <div className="command-wrap">
      <textarea
        {...common}
        ref={area}
        onKeyDown={onKeyDown}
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
