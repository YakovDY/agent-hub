import type { Session } from "@agent-hub/contract";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { renameSession } from "../api/sessions.ts";
import { session as authSession } from "../auth/session.ts";
import { type PlainKey, t } from "../i18n/uk.ts";
import { LEGACY_PROVIDER, providerText, type WebProvider } from "../providers/capabilities.ts";

/** The longest hub title the core accepts (`sessions.rename`). */
export const RENAME_MAX = 120;

const RENAME_CODE_TEXT: Record<string, PlainKey> = {
  title_invalid: "errors.rename.title_invalid",
  session_not_found: "errors.rename.session_not_found",
};

/** What a failed rename means to the user; the core's code is always shown. */
export function renameFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    const key = Object.hasOwn(RENAME_CODE_TEXT, error.code)
      ? RENAME_CODE_TEXT[error.code]
      : undefined;
    return t("errors.withCode", { text: t(key ?? "errors.coreRefused"), code: error.code });
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.generic");
}

/**
 * FB-57: the inline rename field of a session (sidebar row and conversation header). Prefilled
 * with the current title; Enter saves, Escape cancels; an empty value clears the hub title
 * (Claude's applies again), and "Повернути назву Claude" does the same while a hub title is
 * set. `onSave(null)` clears. The title shown everywhere follows the core's `session.updated`.
 */
export function RenameForm({
  initial,
  hasHubTitle,
  onSave,
  onClose,
  className,
  provider = LEGACY_PROVIDER,
}: {
  /** The session's provider (FB-49): its `rename.restore` text labels the restore action. */
  provider?: WebProvider;
  initial: string;
  hasHubTitle: boolean;
  onSave: (title: string | null) => Promise<void>;
  onClose: () => void;
  className?: string;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(title: string | null) {
    const next = title === null || title.trim() === "" ? null : title.trim();
    if (next === null && !hasHubTitle) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave(next);
      onClose();
    } catch (failure) {
      setError(renameFailureText(failure));
      setBusy(false);
    }
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  }

  return (
    <form
      className={`rename-form${className ? ` ${className}` : ""}`}
      onSubmit={(event) => {
        event.preventDefault();
        void save(value);
      }}
    >
      <input
        type="text"
        className="rename-input"
        spellCheck={true}
        value={value}
        maxLength={RENAME_MAX}
        disabled={busy}
        // biome-ignore lint/a11y/noAutofocus: the field opens on the user's own click.
        autoFocus
        aria-label={t("rename.inputLabel")}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={keyDown}
        onFocus={(event) => event.target.select()}
      />
      <button type="submit" className="rename-save" disabled={busy}>
        {t("rename.save")}
      </button>
      <button type="button" className="rename-cancel" disabled={busy} onClick={onClose}>
        {t("rename.cancel")}
      </button>
      {hasHubTitle && (
        <button
          type="button"
          className="rename-restore"
          disabled={busy}
          onClick={() => void save(null)}
        >
          {providerText(provider, "rename.restore") ?? t("rename.restore")}
        </button>
      )}
      {error && (
        <span className="error small" role="alert">
          {error}
        </span>
      )}
    </form>
  );
}

/** `sessions.rename` with this device's token; the title changes on the core's event. */
export function renameFromUi(target: Pick<Session, "sessionId">, title: string | null) {
  return authSession.authed((token) => renameSession(token, target.sessionId, title));
}

/**
 * The conversation header's title that a double click, F2 or Enter turns into the rename field (FB-57, FB-69), desktop and `/m/`.
 * `heading` is what the title shows now; the field opens prefilled with the session's own title.
 */
export function RenameableHeading({
  session,
  heading,
  titleAttr,
  editing: controlled,
  onEditingChange,
  provider,
}: {
  provider?: WebProvider;
  session: Pick<Session, "sessionId" | "title" | "hubTitle">;
  heading: string;
  titleAttr?: string;
  /** FB-70: the parent owns the editing state (the tools panel's "Перейменувати" opens it too). */
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const editing = controlled ?? own;
  const setEditing = (next: boolean) => {
    setOwn(next);
    onEditingChange?.(next);
  };
  const heading$ = useRef<HTMLHeadingElement>(null);
  const wasEditing = useRef(false);
  // Closing the field (Esc, Cancel, a saved name) returns focus to the heading.
  useEffect(() => {
    if (wasEditing.current && !editing) heading$.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  if (editing) {
    return (
      <RenameForm
        className="rename-heading"
        {...(provider ? { provider } : {})}
        initial={session.title ?? ""}
        hasHubTitle={Boolean(session.hubTitle)}
        onSave={(title) => renameFromUi(session, title)}
        onClose={() => setEditing(false)}
      />
    );
  }
  return (
    <h2
      ref={heading$}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the heading opens the field on a double click (touch: double tap) or F2/Enter.
      tabIndex={0}
      title={`${titleAttr ?? heading}\n${t("rename.dblHint")}`}
      onDoubleClick={() => setEditing(true)}
      onKeyDown={(event) => {
        if (event.key === "F2" || event.key === "Enter") {
          event.preventDefault();
          setEditing(true);
        }
      }}
    >
      {heading}
    </h2>
  );
}
