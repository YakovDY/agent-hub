import {
  MESSAGE_TEXT_MAX,
  type ProviderMachine,
  type SessionHistoryItem,
} from "@agent-hub/contract";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { fetchHistory } from "../api/history.ts";
import { continueSession, restoreSession } from "../api/sessions.ts";
import { useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { DropButton, type DropItem } from "../components/DropButton.tsx";
import { OutcomeNotice } from "../components/OutcomeNotice.tsx";
import { carriedSettings } from "../components/permission-mode-model.ts";
import { sessionGlyph, titleLabel, useNow } from "../components/SessionRow.tsx";
import { SettingsCard } from "../components/SettingsCard.tsx";
import { formatDateTime, formatDayHeading, formatDayMonth, formatTime } from "../i18n/format.ts";
import { openLabel, t } from "../i18n/uk.ts";
import {
  agentNameShown,
  BARE_PROVIDER,
  can,
  historyProviders,
  LEGACY_PROVIDER,
  launchProviders,
  providerOf,
  providerText,
  type WebProvider,
} from "../providers/capabilities.ts";
import {
  machineAway,
  machineStateText,
  projectMachine,
  projectTitle,
  providersForProject,
} from "../providers/machines.ts";
import { useProviders } from "../providers/use-providers.ts";
import { launchPath, linkTo, navigate, sessionPath } from "../router.ts";
import { loadDraft } from "../state/drafts.ts";
import { modePicks } from "../state/mode-picks.ts";
import { sessionIdOf } from "../state/outcomes.ts";
import { useDraftSaver } from "../state/use-draft-saver.ts";
import { outcomes, useOutcome } from "../state/use-outcome.ts";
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
  machine,
  away = false,
  sessionHref = sessionPath,
}: {
  /** Where a continue found out later opens (the phone has its own path). */
  sessionHref?: (sessionId: string) => string;
  /** The computer cannot be reached: nothing is sent to it. */
  away?: boolean;
  /** FB-83 R5: set for another computer's session: the continue is tracked. */
  machine?: ProviderMachine | undefined;
  item: SessionHistoryItem;
  onContinue: (sessionId: string, text: string, commandId?: string) => Promise<unknown>;
  onCancel: () => void;
  projectName?: string;
}) {
  const key = machine === undefined ? null : historyKey(item.sessionId);
  const [text, setText] = useState(() => (key === null ? "" : (loadDraft(key)?.text ?? "")));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const discard = useDraftSaver(key ?? undefined, text, []);
  const outcome = useOutcome(key, machine, {
    onDelivered: (response, sent) => {
      if (sent === text) {
        discard();
        setText("");
      }
      const id = sessionIdOf(response);
      if (id !== null) navigate(sessionHref(id));
    },
    onRejected: (failure) => setError(continueFailureText(failure)),
  });
  const input = useRef<HTMLInputElement>(null);
  const label = titleLabel(item.title, item.sessionId, projectName);

  useEffect(() => {
    input.current?.focus();
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || outcome.held || text.trim().length === 0) return;
    setBusy(true);
    setError(null);
    try {
      if (key === null) {
        await onContinue(item.sessionId, text);
      } else {
        // The caller opens the session on success, so the last write must not bring it back.
        discard();
        const sent = await outcomes.send(key, text, (id) => onContinue(item.sessionId, text, id));
        if (!sent.delivered) return;
      }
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
            if (!outcome.held) onCancel();
          }
        }}
      >
        <input
          ref={input}
          type="text"
          spellCheck={true}
          value={text}
          maxLength={MESSAGE_TEXT_MAX}
          placeholder={t("history.continuePlaceholder")}
          aria-label={t("history.continueMessageLabel", { name: label })}
          readOnly={outcome.held}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          type="submit"
          className="btn btn-primary btn-sm"
          disabled={busy || outcome.held || away || text.trim().length === 0}
        >
          {busy ? t("history.continuing") : t("history.continue")}
        </button>
        <button type="button" className="btn-ghost" disabled={outcome.held} onClick={onCancel}>
          {t("history.cancel")}
        </button>
      </form>
      <OutcomeNotice
        state={outcome.state}
        machine={machine}
        text={text}
        onDrop={outcome.drop}
        onDismiss={outcome.dismiss}
      />
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The draft of a history row's continue: one line, apart from the conversation's composer. */
export function historyKey(sessionId: string): string {
  return `history:${sessionId}`;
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
  machine,
  offered = true,
}: {
  machine?: ProviderMachine | undefined;
  /** The agent can continue now; a pending continue shows its text either way. */
  offered?: boolean;
  /** FB-49 P14: the row's agent, shown only while several agents are connected. */
  agentName?: string | undefined;
  item: SessionHistoryItem;
  sessionHref: (sessionId: string) => string;
  now: number;
  projectName?: string;
  continuing: boolean;
  onToggleContinue: (open: boolean) => void;
  onContinue?: (sessionId: string, text: string, commandId?: string) => Promise<unknown>;
  onRestore?: (sessionId: string) => Promise<unknown>;
}) {
  const [restoreError, setRestoreError] = useState(false);
  const name = titleLabel(item.title, item.sessionId, projectName);
  const folder = item.relativeCwd === "" ? "./" : item.relativeCwd;
  const tooltip = item.relativeCwd === "" ? name : `${name}\n${item.relativeCwd}`;
  const href = sessionHref(item.sessionId);
  // FB-83 R5: a row with an unsettled continue shows its text also after a reload, and a
  // computer that is away offers none.
  const key = historyKey(item.sessionId);
  // "Скасувати" closes the row's form; its text and the word about it come back when reopened.
  const [closed, setClosed] = useState(false);
  const kept = machine !== undefined && !closed && outcomes.get(key) !== null;
  const away = machine !== undefined && machineStateText(machine, now) !== null;
  const glyph = item.origin === null ? null : sessionGlyph({ holder: "none", origin: item.origin });
  const menu = historyMenu(item, href, {
    onContinue:
      onContinue && offered && !away
        ? () => {
            setClosed(false);
            onToggleContinue(true);
          }
        : undefined,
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
      {((continuing && offered) || kept) && onContinue && (!away || kept) && (
        <div className="history-continue-slot">
          <HistoryContinue
            item={item}
            machine={machine}
            away={away || !offered}
            projectName={projectName}
            onContinue={onContinue}
            sessionHref={sessionHref}
            onCancel={() => {
              setClosed(true);
              onToggleContinue(false);
            }}
          />
        </div>
      )}
    </li>
  );
}

/**
 * FB-49 P14: what a history row shows of its agent: the name (only while several agents are
 * connected) and whether "continue" is offered (the agent declares `continue`). An absent
 * `providers` is one agent, as before.
 */
export function rowAgent(
  providers: readonly WebProvider[] | undefined,
  item: SessionHistoryItem,
): { name: string | undefined; canContinue: boolean } {
  if (providers === undefined) return { name: undefined, canContinue: true };
  const provider = providerOf(providers, item);
  return {
    name: agentNameShown(providers, provider),
    canContinue: can(provider, "continue"),
  };
}

/** Whether a later page was read with other sources than the first one (reload from page 1). */
export function sourcesChanged(cursor: string | null, key: string, held: string): boolean {
  return cursor !== null && key !== held;
}

/** The two lines of an incomplete list: agents that failed and agents still being read. */
export function incompleteNotice(
  providers: readonly WebProvider[],
  incomplete: readonly string[],
  loading: readonly string[],
): { failed: string | null; reading: string | null } {
  const names = (ids: readonly string[]) =>
    ids
      .map((id) => {
        const provider = providerOf(providers, { provider: id });
        const name = provider.machine?.label ?? provider.name;
        return name === "" ? id : name;
      })
      .join(", ");
  const reading = incomplete.filter((id) => loading.includes(id));
  const failed = incomplete.filter((id) => !loading.includes(id));
  return {
    failed: failed.length > 0 ? t("history.incompleteFailed", { names: names(failed) }) : null,
    reading: reading.length > 0 ? t("history.incompleteLoading", { names: names(reading) }) : null,
  };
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
  onContinue?: (sessionId: string, text: string, commandId?: string) => Promise<unknown>;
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
                onContinue={onContinue}
                offered={rowAgent(providers, item).canContinue}
                onRestore={onRestore}
                sessionHref={sessionHref}
                agentName={rowAgent(providers, item).name}
                machine={providers ? providerOf(providers, item).machine : undefined}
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
  /** FB-49 P14: agents whose sessions are missing (failed), and those still being read. */
  incomplete: string[];
  loadingSources: string[];
  items: SessionHistoryItem[];
  nextCursor: string | null;
  loading: boolean;
  error: string | null;
  loaded: boolean;
}

const EMPTY: HistoryState = {
  incomplete: [],
  loadingSources: [],
  items: [],
  nextCursor: null,
  loading: true,
  error: null,
  loaded: false,
};

/** The one automatic re-read of a first page that still lacked a source. */
export const LOADING_RETRY_MS = 2500;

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
  const { projects, sessions } = useRoster();
  const providers = useProviders();
  const project = projects.find((p) => p.projectId === projectId);
  // FB-83: a computer's project has that computer's history.
  const machine = projectMachine(providers, project);
  const served = providersForProject(providers, project);
  const sources = historyProviders(served);
  // Words of a failure: the sole history provider's, else the generic ones.
  const failureProvider = useRef<WebProvider>(BARE_PROVIDER);
  failureProvider.current = sources.length === 1 ? (sources[0] as WebProvider) : BARE_PROVIDER;
  const canLaunch = !machineAway(machine, Date.now()) && launchProviders(served).length > 0;
  const now = useNow(15_000);
  const [state, setState] = useState<HistoryState>(EMPTY);
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [query, setQuery] = useState("");
  // A page answered after the user moved to another project is dropped.
  const current = useRef(projectId);
  current.current = projectId;

  // FB-49 P14: the sources a page was read with. A later page that was read with other sources
  // (one finished or failed meanwhile) would silently lack or repeat items: reload from page 1.
  const sourcesKey = useRef("");
  const reloads = useRef(0);
  const loadingRetried = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(
    async (cursor: string | null): Promise<void> => {
      setState((s) => ({ ...s, loading: true, error: null }));
      try {
        const page = await session.authed((token) => fetchHistory(token, projectId, { cursor }));
        if (current.current !== projectId) return;
        const key = JSON.stringify([page.incomplete ?? [], page.loading ?? []]);
        if (sourcesChanged(cursor, key, sourcesKey.current) && reloads.current < 3) {
          reloads.current += 1;
          await load(null);
          return;
        }
        if (cursor === null) sourcesKey.current = key;
        setState((s) => ({
          incomplete: cursor === null ? (page.incomplete ?? []) : s.incomplete,
          loadingSources: cursor === null ? (page.loading ?? []) : s.loadingSources,
          items: cursor === null ? page.items : [...s.items, ...page.items],
          nextCursor: page.nextCursor,
          loading: false,
          error: null,
          loaded: true,
        }));
        // A source still being read: ask once more a moment later.
        if (cursor === null && (page.loading?.length ?? 0) > 0 && !loadingRetried.current) {
          loadingRetried.current = true;
          retryTimer.current = setTimeout(() => {
            if (current.current === projectId) void load(null);
          }, LOADING_RETRY_MS);
        }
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
    sourcesKey.current = "";
    reloads.current = 0;
    loadingRetried.current = false;
    void load(null);
    return () => {
      if (retryTimer.current !== null) clearTimeout(retryTimer.current);
    };
  }, [load]);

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
  const missing = state.incomplete.length > 0;
  // Never "no past sessions" while a source is missing.
  const empty = state.loaded && state.items.length === 0 && !missing;
  const notice = incompleteNotice(providers, state.incomplete, state.loadingSources);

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
      <SettingsCard
        title={project ? projectTitle(project, machine) : t("history.heading")}
        note={note}
        flush
      >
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
        {state.loaded && missing && (
          <div className="settings-pad history-incomplete small muted" role="status">
            {notice.failed && <p>{notice.failed}</p>}
            {notice.reading && <p>{notice.reading}</p>}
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
          onContinue={(sessionId, text, commandId) =>
            continueAndOpen(
              () => {
                const known = sessions.find((one) => one.sessionId === sessionId);
                const settings = carriedSettings(known, providers);
                return session
                  .authed((token) =>
                    continueSession(token, { sessionId, text, ...settings }, commandId),
                  )
                  .then((done) => {
                    modePicks.set(sessionId, null);
                    return done;
                  });
              },
              (id) => navigate(sessionHref(id)),
            )
          }
        />
      </SettingsCard>
    </section>
  );
}
