import { MESSAGE_TEXT_MAX, type SessionHistoryItem } from "@agent-hub/contract";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { fetchHistory } from "../api/history.ts";
import { continueSession, restoreSession } from "../api/sessions.ts";
import { useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { DropButton, type DropItem } from "../components/DropButton.tsx";
import { sessionGlyph, titleLabel, useNow } from "../components/SessionRow.tsx";
import { SettingsCard } from "../components/SettingsCard.tsx";
import { formatDateTime, formatDayHeading, formatDayMonth, formatTime } from "../i18n/format.ts";
import { openLabel, t } from "../i18n/uk.ts";
import {
  BARE_PROVIDER,
  can,
  historyProviders,
  LEGACY_PROVIDER,
  launchProviders,
  providerOf,
  providerText,
  type WebProvider,
} from "../providers/capabilities.ts";
import { useProviders } from "../providers/use-providers.ts";
import { launchPath, linkTo, navigate, sessionPath } from "../router.ts";
import {
  continueAndOpen,
  continueFailureText,
  restoreAndOpen,
  runRestoreAction,
} from "./continueFailure.ts";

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

/**
 * What a failed history read means to the user; the core's code is always shown. `provider` is
 * the project's one history provider (its `error.history_unavailable` text), else generic.
 */
export function historyFailureText(
  error: unknown,
  provider: WebProvider = LEGACY_PROVIDER,
): string {
  if (error instanceof ApiError) {
    if (error.code === "project_not_found") {
      return t("errors.withCode", {
        text: t("errors.history.project_not_found"),
        code: error.code,
      });
    }
    if (error.code === "history_unavailable") {
      return t("errors.withCode", {
        text:
          providerText(provider, "error.history_unavailable") ??
          t("errors.history.history_unavailable"),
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

/** The state filter of the toolbar. */
export type HistoryFilter = "all" | "asleep" | "ended";

/** Local calendar day of `iso` as `YYYY-M-D` (the grouping key). */
function dayKey(at: Date): string {
  return `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`;
}

/** "Сьогодні", "Вчора", else "пн, 12 груд." (local time). */
export function dayLabel(iso: string, now: number): string {
  const at = new Date(iso);
  const today = new Date(now);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (dayKey(at) === dayKey(today)) return t("history.today");
  if (dayKey(at) === dayKey(yesterday)) return t("history.yesterday");
  return formatDayHeading(at);
}

/** A row's time: the clock for today and yesterday, "12 груд." for older days. */
export function rowTime(iso: string, now: number): string {
  const label = dayLabel(iso, now);
  return label === t("history.today") || label === t("history.yesterday")
    ? formatTime(iso)
    : formatDayMonth(iso);
}

export interface DayGroup {
  key: string;
  label: string;
  items: SessionHistoryItem[];
}

/** Consecutive items of the same local day, in the order given (newest first). */
export function groupByDay(items: readonly SessionHistoryItem[], now: number): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const item of items) {
    const key = dayKey(new Date(item.lastActivityAt));
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, label: dayLabel(item.lastActivityAt, now), items: [item] });
  }
  return groups;
}

/** The loaded items narrowed by state and by a title or folder search (case-insensitive). */
export function filterHistory(
  items: readonly SessionHistoryItem[],
  filter: HistoryFilter,
  query: string,
  projectName?: string,
): SessionHistoryItem[] {
  const needle = query.trim().toLowerCase();
  return items.filter((item) => {
    if (filter !== "all" && item.state !== filter) return false;
    if (needle === "") return true;
    const title = titleLabel(item.title, item.sessionId, projectName).toLowerCase();
    return title.includes(needle) || item.relativeCwd.toLowerCase().includes(needle);
  });
}

/**
 * "Continue" on a history item (E02 story 4): an inline composer under the row; sending it
 * posts `sessions.continue` with exactly that text (the caller navigates to the session on
 * success). A refusal shows its text and the core's code; Esc and "Скасувати" close it.
 */
export function HistoryContinue({
  item,
  onContinue,
  onCancel,
  projectName,
}: {
  item: SessionHistoryItem;
  onContinue: (sessionId: string, text: string) => Promise<unknown>;
  onCancel: () => void;
  projectName?: string;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const label = titleLabel(item.title, item.sessionId, projectName);

  useEffect(() => {
    input.current?.focus();
  }, []);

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
    <div className="history-continue">
      <form
        className="history-continue-form"
        onSubmit={(e) => void submit(e)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
      >
        <input
          ref={input}
          type="text"
          value={text}
          maxLength={MESSAGE_TEXT_MAX}
          placeholder={t("history.continuePlaceholder")}
          aria-label={t("history.continueMessageLabel", { name: label })}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          type="submit"
          className="btn btn-primary btn-sm"
          disabled={busy || text.trim().length === 0}
        >
          {busy ? t("history.continuing") : t("history.continue")}
        </button>
        <button type="button" className="btn-ghost" onClick={onCancel}>
          {t("history.cancel")}
        </button>
      </form>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * FB-90: the "⋯" menu of a history row. A removed session offers "Повернути в список"; one
 * that still runs (`live`) has it instead of "Продовжити…" (a continue is refused as live).
 */
export function historyMenu(
  item: SessionHistoryItem,
  href: string,
  actions: { onContinue?: () => void; onRestore?: () => void },
): DropItem[] {
  const menu: DropItem[] = [{ label: t("history.open"), href, onClick: linkTo(href) }];
  if (actions.onContinue && item.live !== true) {
    menu.push({ label: t("history.continueMenu"), onClick: actions.onContinue });
  }
  if (actions.onRestore && item.removed) {
    menu.push({ label: t("history.restore"), onClick: actions.onRestore });
  }
  return menu;
}

function HistoryRow({
  item,
  now,
  projectName,
  continuing,
  onToggleContinue,
  onContinue,
  onRestore,
  sessionHref,
  agentName,
}: {
  /** FB-49 P14: the row's agent, shown only while several agents are connected. */
  agentName?: string | undefined;
  item: SessionHistoryItem;
  sessionHref: (sessionId: string) => string;
  now: number;
  projectName?: string;
  continuing: boolean;
  onToggleContinue: (open: boolean) => void;
  onContinue?: (sessionId: string, text: string) => Promise<unknown>;
  onRestore?: (sessionId: string) => Promise<unknown>;
}) {
  const [restoreError, setRestoreError] = useState(false);
  const name = titleLabel(item.title, item.sessionId, projectName);
  const folder = item.relativeCwd === "" ? "./" : item.relativeCwd;
  const tooltip = item.relativeCwd === "" ? name : `${name}\n${item.relativeCwd}`;
  const href = sessionHref(item.sessionId);
  const glyph = item.origin === null ? null : sessionGlyph({ holder: "none", origin: item.origin });
  const menu = historyMenu(item, href, {
    onContinue: onContinue ? () => onToggleContinue(true) : undefined,
    onRestore: onRestore
      ? () => runRestoreAction(() => onRestore(item.sessionId), setRestoreError)
      : undefined,
  });
  return (
    <li
      className={`session history-row${continuing ? " selected" : ""}`}
      data-session-id={item.sessionId}
      data-state={item.state}
    >
      <span className="session-main">
        <a className="session-title" href={href} onClick={linkTo(href)} title={tooltip}>
          {name}
        </a>
      </span>
      <DropButton
        className="row-menu"
        items={menu}
        menuLabel={t("session.moreActions", { name })}
      />
      <span className="session-meta">
        <span className={`state-chip state-${item.state}`}>{openLabel("state", item.state)}</span>
        {agentName !== undefined && agentName !== "" && (
          <span className="tag agent-tag">{agentName}</span>
        )}
        {item.removed && <span className="tag removed">{t("history.removed")}</span>}
        {item.live === true && (
          <span className="tag" title={t("history.stillRunsHint")}>
            {t("history.stillRuns")}
          </span>
        )}
        <span className="path">
          {folder}
          {item.gitBranch ? ` · ${item.gitBranch}` : ""}
        </span>
        <time
          className="history-time"
          dateTime={item.lastActivityAt}
          title={absoluteTime(item.lastActivityAt)}
        >
          {rowTime(item.lastActivityAt, now)}
        </time>
        {glyph && (
          <span className="origin" role="img" title={glyph.label} aria-label={glyph.label}>
            {glyph.glyph}
          </span>
        )}
      </span>
      {restoreError && (
        <p className="error small" role="alert">
          {t("history.restoreFailed")}
        </p>
      )}
      {continuing && onContinue && (
        <div className="history-continue-slot">
          <HistoryContinue
            item={item}
            projectName={projectName}
            onContinue={onContinue}
            onCancel={() => onToggleContinue(false)}
          />
        </div>
      )}
    </li>
  );
}

/**
 * The history list as the core sent it, in day groups with sticky headers: each row is the
 * FB-70 session row (title = link to the conversation, "⋯" menu with Open and Continue…, state
 * chip, folder and branch, time). "Continue…" opens an inline composer under the row. The next
 * page loads by itself when the end comes within 200 px; the button stays as the fallback.
 * Agent-supplied strings render as text only.
 */
export function HistoryList({
  items,
  now,
  hasMore,
  loading,
  onLoadMore,
  onContinue,
  onRestore,
  projectName,
  providers,
  sessionHref = sessionPath,
}: {
  /**
   * FB-49 P14: the connected providers. With more than one, each row names its agent; a row of a
   * provider without `continue` offers no continue. Absent: one agent, nothing shown, as before.
   */
  providers?: readonly WebProvider[];
  /** FB-81: where a row links (the phone's `/m/s/:id`). */
  sessionHref?: (sessionId: string) => string;
  items: readonly SessionHistoryItem[];
  now: number;
  hasMore: boolean;
  loading: boolean;
  onLoadMore: () => void;
  onContinue?: (sessionId: string, text: string) => Promise<unknown>;
  /** FB-90: "Повернути в список" of a removed session. */
  onRestore?: (sessionId: string) => Promise<unknown>;
  /** For the title fallback `<project> · <short id>` (FB-5). */
  projectName?: string;
}) {
  const [continuing, setContinuing] = useState<string | null>(null);
  const groups = useMemo(() => groupByDay(items, now), [items, now]);
  const sentinel = useRef<HTMLDivElement>(null);
  const more = useRef({ hasMore, loading, onLoadMore });
  more.current = { hasMore, loading, onLoadMore };

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-observing after each page makes the observer report a sentinel that is still in view.
  useEffect(() => {
    const node = sentinel.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const { hasMore: more_, loading: busy, onLoadMore: load } = more.current;
        if (entries.some((entry) => entry.isIntersecting) && more_ && !busy) load();
      },
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loading, items.length]);

  return (
    <>
      {groups.map((group) => (
        <section key={group.key} className="history-group" aria-label={group.label}>
          <h3 className="history-day">{group.label}</h3>
          <ul className="history">
            {group.items.map((item) => (
              <HistoryRow
                key={item.sessionId}
                item={item}
                now={now}
                projectName={projectName}
                continuing={continuing === item.sessionId}
                onToggleContinue={(open) => setContinuing(open ? item.sessionId : null)}
                onContinue={
                  providers === undefined || can(providerOf(providers, item), "continue")
                    ? onContinue
                    : undefined
                }
                onRestore={onRestore}
                sessionHref={sessionHref}
                agentName={
                  providers !== undefined && providers.filter((p) => p.state === "on").length > 1
                    ? providerOf(providers, item).name
                    : undefined
                }
              />
            ))}
          </ul>
        </section>
      ))}
      {hasMore && (
        <div className="card-foot history-more" ref={sentinel}>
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

const FILTERS: readonly HistoryFilter[] = ["all", "asleep", "ended"];

function Skeleton() {
  return (
    <div className="history-skeleton" aria-busy="true">
      {[0, 1, 2].map((n) => (
        <div key={n} className="history-skeleton-row">
          <span className="bar bar-title" />
          <span className="bar bar-meta" />
        </div>
      ))}
    </div>
  );
}

/**
 * `/projects/:projectId/history`: the core's pages of not-live sessions, newest first. FB-81: the
 * phone shell (`/m/history/:projectId`) passes its own home, session and launch paths.
 */
export function HistoryPage({
  projectId,
  home = "/",
  sessionHref = sessionPath,
  launchHref = launchPath,
}: {
  projectId: string;
  /** Where "back" goes. */
  home?: string;
  /** Where a row (and a continued session) opens. */
  sessionHref?: (sessionId: string) => string;
  /** Where "Запустити агента" goes from an empty history. */
  launchHref?: (projectId: string) => string;
}) {
  const { projects } = useRoster();
  const providers = useProviders();
  const sources = historyProviders(providers);
  // Words of a failure: the sole history provider's, else the generic ones.
  const failureProvider = useRef<WebProvider>(BARE_PROVIDER);
  failureProvider.current = sources.length === 1 ? (sources[0] as WebProvider) : BARE_PROVIDER;
  const canLaunch = launchProviders(providers).length > 0;
  const now = useNow(15_000);
  const [state, setState] = useState<HistoryState>(EMPTY);
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [query, setQuery] = useState("");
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
        setState((s) => ({
          ...s,
          loading: false,
          error: historyFailureText(failure, failureProvider.current),
        }));
      }
    },
    [projectId],
  );

  useEffect(() => {
    setState(EMPTY);
    setFilter("all");
    setQuery("");
    void load(null);
  }, [load]);

  const project = projects.find((p) => p.projectId === projectId);
  const shown = useMemo(
    () => filterHistory(state.items, filter, query, project?.name),
    [state.items, filter, query, project?.name],
  );
  const narrowed = filter !== "all" || query.trim() !== "";
  const hasMore = state.nextCursor !== null;
  const note =
    state.loaded && !hasMore && state.items.length > 0
      ? t("history.count", { n: state.items.length })
      : undefined;
  const firstLoad = !state.loaded && state.loading;
  const empty = state.loaded && state.items.length === 0;

  function reset() {
    setFilter("all");
    setQuery("");
  }

  return (
    <section className="settings-stack history-page">
      <header className="history-page-head">
        <a
          className="btn btn-icon"
          href={home}
          onClick={linkTo(home)}
          aria-label={t("history.back")}
          title={t("history.back")}
        >
          ←
        </a>
        <h1>{t("history.heading")}</h1>
      </header>
      <SettingsCard title={project?.name ?? t("history.heading")} note={note} flush>
        <div className="history-tools">
          <span className="seg" role="radiogroup" aria-label={t("history.filter.label")}>
            {FILTERS.map((value) => (
              // biome-ignore lint/a11y/useSemanticElements: a button with the WAI-ARIA radio pattern
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={filter === value}
                onClick={() => setFilter(value)}
              >
                {t(`history.filter.${value}`)}
              </button>
            ))}
          </span>
          <input
            type="search"
            className="history-search"
            value={query}
            placeholder={t("history.search.placeholder")}
            aria-label={t("history.search.label")}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        {narrowed && state.items.length > 0 && (
          <p className="history-hint small muted" role="status" aria-live="polite">
            {t("history.found", { n: shown.length })}
            {hasMore && (
              <>
                {" · "}
                {t("history.searchHint", { n: state.items.length })}
                {" · "}
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={state.loading}
                  onClick={() => void load(state.nextCursor)}
                >
                  {t("history.loadMore")}
                </button>
              </>
            )}
          </p>
        )}
        {state.error && (
          <div className="settings-pad">
            <p className="error" role="alert">
              {state.error}{" "}
              <button
                type="button"
                className="btn-ghost"
                onClick={() => void load(state.nextCursor)}
              >
                {t("history.retry")}
              </button>
            </p>
          </div>
        )}
        {firstLoad && <Skeleton />}
        {empty && (
          <div className="settings-pad history-empty">
            <p className="muted">{t("history.empty")}</p>
            {canLaunch && (
              <a
                className="btn-ghost"
                href={launchHref(projectId)}
                onClick={linkTo(launchHref(projectId))}
              >
                {t("history.launchAgent")}
              </a>
            )}
          </div>
        )}
        {state.items.length > 0 && narrowed && shown.length === 0 && !hasMore && (
          <div className="settings-pad history-empty">
            <p className="muted">{t("history.noMatch")}</p>
            <button type="button" className="btn-ghost" onClick={reset}>
              {t("history.resetFilter")}
            </button>
          </div>
        )}
        <HistoryList
          items={shown}
          projectName={project?.name}
          providers={providers}
          sessionHref={sessionHref}
          now={now}
          hasMore={hasMore}
          loading={state.loading}
          onLoadMore={() => void load(state.nextCursor)}
          onRestore={(sessionId) =>
            restoreAndOpen(
              () => session.authed((token) => restoreSession(token, sessionId)),
              () => navigate(sessionHref(sessionId)),
            )
          }
          onContinue={(sessionId, text) =>
            continueAndOpen(
              () => session.authed((token) => continueSession(token, { sessionId, text })),
              (id) => navigate(sessionHref(id)),
            )
          }
        />
      </SettingsCard>
    </section>
  );
}
