import { MESSAGE_TEXT_MAX, type SessionHistoryItem } from "@agent-hub/contract";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { fetchHistory } from "../api/history.ts";
import { continueSession } from "../api/sessions.ts";
import { useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { relativeSince, titleLabel, useNow } from "../components/SessionRow.tsx";
import { SettingsCard } from "../components/SettingsCard.tsx";
import { formatDateTime } from "../i18n/format.ts";
import { openLabel, t } from "../i18n/uk.ts";
import { linkTo, navigate, sessionPath } from "../router.ts";
import { continueAndOpen, continueFailureText } from "./continueFailure.ts";

const HISTORY_ROUTE = /^\/projects\/([^/]+)\/history\/?$/;

/** The `projectId` of a `/projects/:projectId/history` path, else null. */
export function parseHistoryPath(path: string): string | null {
  const match = HISTORY_ROUTE.exec(path);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/** What a failed history read means to the user; the core's code is always shown. */
export function historyFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "project_not_found") {
      return t("errors.withCode", {
        text: t("errors.history.project_not_found"),
        code: error.code,
      });
    }
    if (error.code === "history_unavailable") {
      return t("errors.withCode", {
        text: t("errors.history.history_unavailable"),
        code: error.code,
      });
    }
    return t("errors.withCode", { text: t("errors.coreRefused"), code: error.code });
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.generic");
}

/** Local date and time, e.g. "1 груд. 2026 р., 10:00". */
export function absoluteTime(iso: string): string {
  return formatDateTime(iso);
}

/**
 * "Continue" on a history item (E02 story 4): opens an inline text field; sending it posts
 * `sessions.continue` with exactly that text (the caller navigates to the session on success).
 * A refusal shows its text and the core's code.
 */
export function HistoryContinue({
  item,
  onContinue,
  projectName,
}: {
  item: SessionHistoryItem;
  onContinue: (sessionId: string, text: string) => Promise<unknown>;
  projectName?: string;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = titleLabel(item.title, item.sessionId, projectName);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || text.trim().length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await onContinue(item.sessionId, text);
      setText("");
    } catch (failure) {
      setError(continueFailureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="history-continue">
      <summary className="small" aria-label={t("history.continueLabel", { name: label })}>
        {t("history.continue")}
      </summary>
      <form className="history-continue-form" onSubmit={(e) => void submit(e)}>
        <input
          type="text"
          value={text}
          maxLength={MESSAGE_TEXT_MAX}
          placeholder={t("history.continuePlaceholder")}
          aria-label={t("history.continueMessageLabel", { name: label })}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" disabled={busy || text.trim().length === 0}>
          {busy ? t("history.continuing") : t("history.continue")}
        </button>
      </form>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
    </details>
  );
}

/**
 * The history list as the core sent it: title (else short id), an "Open" link to its
 * conversation, "Continue" (when `onContinue` is given), relative cwd, last activity relative
 * and absolute, state, a "removed" tag; "load more" while there is a next page.
 * Agent-supplied strings render as text only.
 */
export function HistoryList({
  items,
  now,
  hasMore,
  loading,
  onLoadMore,
  onContinue,
  projectName,
}: {
  items: readonly SessionHistoryItem[];
  now: number;
  hasMore: boolean;
  loading: boolean;
  onLoadMore: () => void;
  onContinue?: (sessionId: string, text: string) => Promise<unknown>;
  /** For the title fallback `<project> · <short id>` (FB-5). */
  projectName?: string;
}) {
  return (
    <>
      <ul className="history">
        {items.map((item) => (
          <li
            key={item.sessionId}
            className="history-item"
            data-session-id={item.sessionId}
            data-state={item.state}
          >
            <span className="session-title">
              {titleLabel(item.title, item.sessionId, projectName)}
            </span>
            <a
              className="small row-action"
              href={sessionPath(item.sessionId)}
              onClick={linkTo(sessionPath(item.sessionId))}
              aria-label={t("history.openLabel", {
                name: titleLabel(item.title, item.sessionId, projectName),
              })}
            >
              {t("history.open")}
            </a>
            {onContinue && (
              <HistoryContinue item={item} onContinue={onContinue} projectName={projectName} />
            )}
            <span className="session-meta">
              <span className={`state-chip state-${item.state}`}>
                {openLabel("state", item.state)}
              </span>
              {item.removed && <span className="tag removed">{t("history.removed")}</span>}{" "}
              <span className="path">{item.relativeCwd === "" ? "./" : item.relativeCwd}</span>
              {item.gitBranch ? ` · ${item.gitBranch}` : ""}
            </span>
            <span className="session-meta">
              <time dateTime={item.lastActivityAt}>
                {t("history.ago", { since: relativeSince(item.lastActivityAt, now) })} ·{" "}
                {absoluteTime(item.lastActivityAt)}
              </time>
            </span>
          </li>
        ))}
      </ul>
      {hasMore && (
        <div className="card-foot history-more">
          <button type="button" className="btn" disabled={loading} onClick={onLoadMore}>
            {loading ? t("common.loading") : t("history.loadMore")}
          </button>
        </div>
      )}
    </>
  );
}

interface HistoryState {
  items: SessionHistoryItem[];
  nextCursor: string | null;
  loading: boolean;
  error: string | null;
  loaded: boolean;
}

const EMPTY: HistoryState = {
  items: [],
  nextCursor: null,
  loading: true,
  error: null,
  loaded: false,
};

/** `/projects/:projectId/history`: the core's pages of not-live sessions, newest first. */
export function HistoryPage({ projectId }: { projectId: string }) {
  const { projects } = useRoster();
  const now = useNow(15_000);
  const [state, setState] = useState<HistoryState>(EMPTY);
  // A page answered after the user moved to another project is dropped.
  const current = useRef(projectId);
  current.current = projectId;

  const load = useCallback(
    async (cursor: string | null) => {
      setState((s) => ({ ...s, loading: true, error: null }));
      try {
        const page = await session.authed((token) => fetchHistory(token, projectId, { cursor }));
        if (current.current !== projectId) return;
        setState((s) => ({
          items: cursor === null ? page.items : [...s.items, ...page.items],
          nextCursor: page.nextCursor,
          loading: false,
          error: null,
          loaded: true,
        }));
      } catch (failure) {
        if (current.current !== projectId) return;
        setState((s) => ({ ...s, loading: false, error: historyFailureText(failure) }));
      }
    },
    [projectId],
  );

  useEffect(() => {
    setState(EMPTY);
    void load(null);
  }, [load]);

  const project = projects.find((p) => p.projectId === projectId);
  const heading = `${t("history.heading")}${project ? ` · ${project.name}` : ""}`;
  return (
    <section className="settings-stack">
      <p className="settings-nav">
        <a className="btn btn-sm" href="/" onClick={linkTo("/")}>
          {t("history.back")}
        </a>
      </p>
      <SettingsCard title={heading} flush>
        {(state.error ||
          (!state.loaded && state.loading) ||
          (state.loaded && state.items.length === 0)) && (
          <div className="settings-pad">
            {state.error && (
              <p className="error" role="alert">
                {state.error}
              </p>
            )}
            {!state.loaded && state.loading && <p className="muted">{t("common.loading")}</p>}
            {state.loaded && state.items.length === 0 && (
              <p className="muted">{t("history.empty")}</p>
            )}
          </div>
        )}
        <HistoryList
          items={state.items}
          projectName={project?.name}
          now={now}
          hasMore={state.nextCursor !== null}
          loading={state.loading}
          onLoadMore={() => void load(state.nextCursor)}
          onContinue={(sessionId, text) =>
            continueAndOpen(
              () => session.authed((token) => continueSession(token, { sessionId, text })),
              (id) => navigate(sessionPath(id)),
            )
          }
        />
      </SettingsCard>
    </section>
  );
}
