import { MESSAGE_TEXT_MAX, type Session } from "@agent-hub/contract";
import { type FormEvent, useState } from "react";
import { t } from "../i18n/uk.ts";
import { takeOverFailureText } from "../pages/continueFailure.ts";
import { LEGACY_PROVIDER, providerText, type WebProvider } from "../providers/capabilities.ts";
import { navigate } from "../router.ts";

/** "Continue in hub" is offered only while the core's `steer.takeOver` says so (INV-1). */
export function canTakeOver(session: Pick<Session, "steer"> | undefined): boolean {
  return session?.steer.takeOver === true;
}

/** The session row's action opens the conversation at `?takeover=1`: the confirm step starts open. */
export const TAKE_OVER_QUERY = "takeover=1";

/** The path of a session's conversation with the take-over confirm step open. */
export function takeOverHref(path: string): string {
  return `${path}?${TAKE_OVER_QUERY}`;
}

/** The current URL asks for the confirm step to start open. */
export function takeOverRequested(): boolean {
  return typeof window !== "undefined" && window.location.search.slice(1) === TAKE_OVER_QUERY;
}

/**
 * Reads `?takeover=1` once, when the control mounts, and removes it from the URL (`path` is the
 * conversation's own path), so Cancel, a failure or a reload never reopens the confirm step.
 */
export function useTakeOverRequest(path: string): boolean {
  const [requested] = useState(() => {
    const value = takeOverRequested();
    if (value && typeof window !== "undefined")
      queueMicrotask(() => navigate(path, { replace: true }));
    return value;
  });
  return requested;
}

/** The confirm form: the first message is required (a continue is accepted once its turn starts). */
export function TakeOverForm({
  text,
  busy,
  error,
  onText,
  onSubmit,
  onCancel,
  provider = LEGACY_PROVIDER,
}: {
  /** The session's provider: its texts word the explanation and the progress line (FB-49). */
  provider?: WebProvider;
  text: string;
  busy: boolean;
  error: string | null;
  onText: (text: string) => void;
  onSubmit: (event: FormEvent) => void;
  onCancel: () => void;
}) {
  const progress = providerText(provider, "take_over.progress") ?? t("takeOver.progress");
  return (
    <form
      className="composer take-over-form"
      onSubmit={onSubmit}
      aria-label={providerText(provider, "take_over.form") ?? t("takeOver.form")}
    >
      <p className="muted small">
        {providerText(provider, "take_over.explain") ?? t("takeOver.explain")}
      </p>
      <textarea
        rows={3}
        value={text}
        maxLength={MESSAGE_TEXT_MAX}
        disabled={busy}
        placeholder={t("takeOver.placeholder")}
        aria-label={t("takeOver.messageLabel")}
        onChange={(e) => onText(e.target.value)}
      />
      <div className="composer-actions">
        <button type="submit" disabled={busy || text.trim().length === 0}>
          {busy ? progress : t("takeOver.confirm")}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          {t("takeOver.cancel")}
        </button>
      </div>
      {busy && (
        <p className="muted small" role="status">
          {progress}
        </p>
      )}
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/**
 * "Продовжити в хабі" (FB-7 part 2): a button that opens a confirm step with the first message;
 * confirming posts `sessions.continue` with `takeOver`. Renders nothing unless `steer.takeOver`.
 * The button is disabled while the take-over runs, a refusal shows its text and the core's code,
 * and success hands the continued session's id to `onDone`.
 */
export function TakeOverControl({
  session,
  onTakeOver,
  onDone,
  initialOpen = false,
  provider = LEGACY_PROVIDER,
}: {
  session: Pick<Session, "steer">;
  /** The session's provider (FB-49): its texts word the confirm step and its failures. */
  provider?: WebProvider;
  onTakeOver: (text: string) => Promise<{ sessionId: string }>;
  onDone?: (sessionId: string) => void;
  /** The session row's action opens the conversation with the confirm step already open. */
  initialOpen?: boolean;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!canTakeOver(session) && !busy && error === null) return null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || text.trim().length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const { sessionId } = await onTakeOver(text);
      setText("");
      setOpen(false);
      onDone?.(sessionId);
    } catch (failure) {
      setError(takeOverFailureText(failure, provider));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button type="button" className="take-over" onClick={() => setOpen(true)}>
        {t("takeOver.action")}
      </button>
    );
  }
  return (
    <TakeOverForm
      provider={provider}
      text={text}
      busy={busy}
      error={error}
      onText={setText}
      onSubmit={(event) => void submit(event)}
      onCancel={() => {
        setOpen(false);
        setError(null);
      }}
    />
  );
}
