/** FB-131: the one-line rail of notices above the composer (desktop and /m/). */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../i18n/uk.ts";
import { LEGACY_PROVIDER, type WebProvider } from "../providers/capabilities.ts";
import { machineSessionText, type ProjectMachine } from "../providers/machines.ts";
import {
  type Notice,
  type NoticeCondition,
  type NoticeStore,
  notices,
  runClock,
} from "../state/notices.ts";
import { useNow } from "./SessionRow.tsx";
import { warningText, warningTone } from "./SessionWarning.tsx";

/** The session's lasting conditions: its warning, and why another computer takes no commands. */
export function useSessionConditions({
  warning,
  provider = LEGACY_PROVIDER,
  machine,
  reason,
}: {
  warning: string | null;
  provider?: WebProvider;
  machine: ProjectMachine | null;
  reason: string | null | undefined;
}): NoticeCondition[] {
  const now = useNow(15_000);
  const away = machine === null ? null : machineSessionText(machine, now, reason ?? null);
  const list: NoticeCondition[] = [];
  if (warning !== null) {
    list.push({
      id: `warning:${warning}`,
      tone: warningTone(warning),
      text: warningText(warning, provider),
    });
  }
  if (away !== null) list.push({ id: "machine", tone: "info", text: away });
  return list;
}

const RANK = { error: 2, warn: 1, info: 0 } as const;

/** What is drawn, the most serious first; a folding line only when nothing else is left. */
export function railNotices(list: readonly Notice[]): { rows: Notice[]; folding: boolean } {
  const rank = (n: Notice) => (n.phase === "leaving" ? -3 : 0) + RANK[n.tone];
  const rows = list
    .filter((n) => n.phase === "shown" || n.phase === "leaving")
    .sort((a, b) => rank(b) - rank(a) || b.at - a.at);
  if (rows.length > 0) return { rows, folding: false };
  const last = list.filter((n) => n.phase === "folding");
  return { rows: last, folding: last.length > 0 };
}

/** The results to announce: not the ones from before this rail was on screen. */
export function newResults(rows: readonly Notice[], since: number): Notice[] {
  return rows.filter((n) => n.type === "result" && n.at >= since);
}

/**
 * Where the focus goes after "×": to the next line, else the composer's field. A tap moves it
 * nowhere: the phone's keyboard must not pop up.
 */
export function focusAfterClose(
  by: { keyboard: boolean; focused: boolean; touch: boolean },
  hasNext: boolean,
): "next" | "composer" | null {
  if (!by.keyboard && (by.touch || !by.focused)) return null;
  return hasNext ? "next" : "composer";
}

/** Its delay is set once, when it mounts; CSS pauses and resumes it from there. */
function NoticeBar({ run }: { run: () => number }) {
  const [delay] = useState(() => -run());
  return (
    <span className="notice-bar" aria-hidden="true" style={{ animationDelay: `${delay}ms` }} />
  );
}

/**
 * Give it a `key` of its own: with the key of a sibling (the composer has the session's id) React
 * loses the old rail at every render and leaves its dead copy on the page.
 */
export function NoticeRail({
  scope,
  conditions,
  store = notices,
  initialOpen = false,
}: {
  /** The session. */
  scope: string;
  conditions: readonly NoticeCondition[];
  store?: NoticeStore;
  initialOpen?: boolean;
}) {
  const snapshot = () => store.list(scope);
  const list = useSyncExternalStore(store.subscribe, snapshot, snapshot);
  const key = JSON.stringify(conditions);
  const held = useRef(conditions);
  held.current = conditions;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the conditions
  useEffect(() => {
    store.setConditions(scope, held.current);
  }, [store, scope, key]);
  useEffect(() => () => store.leave(scope), [store, scope]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: every change sets the timer again
  useEffect(() => runClock(store, scope), [store, scope, list]);
  const [since] = useState(() => store.time());
  const section = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  const toNext = useRef(false);
  const [open, setOpen] = useState(initialOpen);
  const on = useRef({ pointer: false, focus: false });
  const touch = (change: Partial<typeof on.current>) => {
    Object.assign(on.current, change);
    store.hold(scope, on.current.pointer || on.current.focus);
  };
  const { rows, folding } = railNotices(list);
  const empty = rows.length === 0;
  const drawn = open ? rows : rows.slice(0, 1);
  const shownIds = drawn.map((n) => n.id).join("\n");
  // A line that left took its pointer and focus along without a word: ask the DOM again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the drawn lines change
  useEffect(() => {
    if (toNext.current) {
      toNext.current = false;
      body.current?.querySelector<HTMLElement>(".notice .notice-text")?.focus();
    }
    const lines = empty ? null : body.current;
    touch({
      focus: lines?.contains(document.activeElement) ?? false,
      pointer: on.current.pointer && (lines?.matches(":hover") ?? false),
    });
    if (empty) setOpen(false);
  }, [store, scope, shownIds, empty]);
  if (list.length === 0) return null;
  const more = rows.length - drawn.length;
  // Said once, when a condition first shows; its return is not announced.
  const said = rows
    .filter((n) => n.type === "condition" && n.count === 1)
    .map((n) => n.text)
    .join(" ");
  return (
    <section
      ref={section}
      className={folding ? "notice-rail folding" : "notice-rail"}
      aria-label={t("notices.label")}
    >
      {!empty && (
        // biome-ignore lint/a11y/noStaticElementInteractions: only stops the bars' clocks
        <div
          ref={body}
          className="notice-body"
          onPointerEnter={() => touch({ pointer: true })}
          onPointerLeave={() => touch({ pointer: false })}
          onFocus={() => touch({ focus: true })}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) touch({ focus: false });
          }}
        >
          <div className="notice-lines">
            {drawn.map((notice) => (
              <div
                key={notice.id}
                className={`notice notice-${notice.tone}`}
                data-phase={notice.phase}
                data-open={open || undefined}
              >
                <button
                  type="button"
                  className="notice-text"
                  aria-expanded={open}
                  onClick={() => setOpen((was) => !was)}
                >
                  <span className="notice-words">{notice.text}</span>
                  {notice.count > 1 && (
                    <>
                      <span className="notice-count" aria-hidden="true">
                        ×{notice.count}
                      </span>
                      <span className="visually-hidden">
                        {t("notices.times", { n: notice.count })}
                      </span>
                    </>
                  )}
                  {more > 0 && (
                    <>
                      <span className="notice-count" aria-hidden="true">
                        +{more}
                      </span>
                      <span className="visually-hidden">{t("notices.more", { n: more })}</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="notice-close"
                  aria-label={t("notices.close")}
                  onPointerDown={(event) => {
                    touched.current = event.pointerType !== "mouse";
                  }}
                  onClick={(event) => {
                    const keyboard = event.detail === 0;
                    const to = focusAfterClose(
                      {
                        keyboard,
                        focused: event.currentTarget === document.activeElement,
                        touch: touched.current,
                      },
                      rows.length > 1,
                    );
                    // The next line is drawn only after this one goes; the field is there now.
                    toNext.current = to === "next";
                    if (to === "composer") {
                      section.current
                        ?.closest(".panel-foot")
                        ?.querySelector(".composer")
                        ?.querySelector("textarea")
                        ?.focus();
                    }
                    store.close(scope, notice.id);
                  }}
                >
                  ×
                </button>
                {notice.phase === "leaving" && (
                  <NoticeBar run={() => store.barRun(scope, notice)} />
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      <span className="visually-hidden" role="status">
        {said}
      </span>
      {newResults(rows, since).map((n) => (
        <span key={`${n.id}:${n.count}`} className="visually-hidden" role="alert">
          {n.text}
        </span>
      ))}
    </section>
  );
}
