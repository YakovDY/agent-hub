/**
 * FB-49 P8 (AD-113): the usage-limits indicator of the composer action row. A battery glyph and
 * the share left; a click opens the provider's panel (a popover, a bottom sheet on a phone-width
 * screen) with the account rows, the limit bars and a refresh icon. Nothing is drawn unless the
 * provider declares `usage` and has a snapshot with an `indicator` (rule "nothing, hidden").
 * The snapshot's strings are the plugin's; only the times are formatted here.
 */
import type { UsageRow, UsageSnapshot } from "@agent-hub/contract";
import {
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { t } from "../i18n/uk.ts";
import { can, type WebProvider } from "../providers/capabilities.ts";
import type { UsageEntry, UsageStore } from "../state/usage.ts";
import { Layer, useNarrow } from "./ModelEffortPicker.tsx";
import { type PopoverPlacement, placePopover } from "./popover-place.ts";
import { useNow } from "./SessionRow.tsx";
import { resetText, updatedText } from "./usage-model.ts";

const POPOVER_WIDTH = 320;
const EMPTY: UsageEntry = { snapshot: null, refreshing: false };

/** The provider's usage entry; reads the snapshot once while the provider declares `usage`. */
export function useProviderUsage(provider: WebProvider | undefined, store: UsageStore): UsageEntry {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const enabled = provider !== undefined && can(provider, "usage");
  const id = provider?.id;
  useEffect(() => {
    if (enabled && id !== undefined) store.ensure(id);
  }, [enabled, id, store]);
  return enabled && id !== undefined ? (state.get(id) ?? EMPTY) : EMPTY;
}

function Battery({ valuePct }: { valuePct: number }) {
  const fill = Math.max(0, Math.min(16, (16 * valuePct) / 100));
  return (
    <svg viewBox="0 0 22 12" width="22" height="12" aria-hidden="true" focusable="false">
      <rect
        x="0.75"
        y="0.75"
        width="18.5"
        height="10.5"
        rx="2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <rect x="20" y="3.5" width="1.5" height="5" rx="0.75" fill="currentColor" />
      <rect x="3" y="3" width={fill} height="6" rx="1" fill="currentColor" />
    </svg>
  );
}

const REFRESH_ICON = (
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
    <path
      d="M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

function Row({ row, now }: { row: UsageRow; now: number }) {
  if (row.kind === "text") {
    return (
      <div className="usage-text">
        <dt>{row.label}</dt>
        <dd>{row.value}</dd>
      </div>
    );
  }
  if (row.kind === "note") return <p className="usage-note muted small">{row.text}</p>;
  const reset = row.resetsAt === undefined ? "" : resetText(row.resetsAt, now);
  return (
    <div className={`usage-bar tone-${row.tone ?? "ok"}`}>
      <div className="usage-bar-head">
        <span>{row.label}</span>
        <span>{row.valueText ?? `${Math.round(row.usedPct)}%`}</span>
      </div>
      <progress max={100} value={row.usedPct} aria-label={row.label} />
      {reset !== "" && <span className="usage-reset muted small">{reset}</span>}
    </div>
  );
}

/** The panel's body: title, sections and the foot with the refresh icon. */
export function UsagePanel({
  snapshot,
  now,
  refreshing,
  onRefresh,
  id,
  onKeyDown,
}: {
  snapshot: UsageSnapshot;
  now: number;
  refreshing: boolean;
  onRefresh: () => void;
  id?: string;
  onKeyDown?: (event: KeyboardEvent) => void;
}) {
  return (
    <div
      className="picker-pop usage-pop"
      role="dialog"
      aria-label={snapshot.panel.title}
      id={id}
      onKeyDown={onKeyDown}
    >
      <h3 className="usage-title">{snapshot.panel.title}</h3>
      {snapshot.panel.sections.map((section, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: sections are a fixed ordered list
        <section key={index} className="usage-section">
          {section.title && <h4>{section.title}</h4>}
          <dl className="usage-rows">
            {section.rows.map((row, rowIndex) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are a fixed ordered list
              <Row key={rowIndex} row={row} now={now} />
            ))}
          </dl>
        </section>
      ))}
      <div className="usage-foot">
        <span className="muted small" aria-live="polite">
          {updatedText(snapshot.fetchedAt, now)}
        </span>
        {snapshot.refreshable && (
          <button
            type="button"
            className="icon-btn usage-refresh"
            aria-label={t("usage.refresh")}
            title={t("usage.refresh")}
            aria-busy={refreshing || undefined}
            disabled={refreshing}
            onClick={onRefresh}
          >
            {refreshing ? <span className="spinner" aria-hidden="true" /> : REFRESH_ICON}
          </button>
        )}
      </div>
    </div>
  );
}

export function UsageIndicator({
  provider,
  store,
}: {
  provider: WebProvider | undefined;
  store: UsageStore;
}) {
  const entry = useProviderUsage(provider, store);
  const snapshot = entry.snapshot;
  const indicator = snapshot?.indicator;
  const narrow = useNarrow();
  const now = useNow(30_000);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<PopoverPlacement | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const popId = useId();
  const shown = snapshot !== null && indicator !== undefined && provider !== undefined;

  useLayoutEffect(() => {
    if (!open || narrow || !shown) {
      setPlace(null);
      return;
    }
    const measure = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      const pop = layer.current?.firstElementChild;
      if (!anchor || !(pop instanceof HTMLElement)) return;
      setPlace(
        placePopover(
          anchor,
          { width: POPOVER_WIDTH, height: pop.offsetHeight },
          { width: window.innerWidth, height: window.innerHeight },
          "up",
        ),
      );
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, narrow, shown]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: Event) => {
      if (!(event.target instanceof Node)) return;
      if (root.current?.contains(event.target) || layer.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  if (!shown || snapshot === null || indicator === undefined || provider === undefined) {
    return null;
  }
  const label = indicator.label ?? `${Math.round(indicator.valuePct)}%`;
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }
  };
  const panel = (
    <UsagePanel
      snapshot={snapshot}
      now={now}
      refreshing={entry.refreshing}
      onRefresh={() => void store.refresh(provider.id)}
      id={popId}
      onKeyDown={onKey}
    />
  );
  return (
    <div className="usage-chip" ref={root}>
      <button
        type="button"
        ref={trigger}
        className={`chipbtn usage-btn tone-${indicator.tone}`}
        title={provider.name}
        aria-label={t("usage.nameOf", { name: provider.name, value: label })}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        onKeyDown={onKey}
        onClick={() => setOpen((v) => !v)}
      >
        <Battery valuePct={indicator.valuePct} />
        <span className="usage-label">{label}</span>
      </button>
      {open && narrow && (
        <Layer>
          <div className="picker-scrim" onPointerDown={() => setOpen(false)} aria-hidden="true" />
          <div className="picker-sheet" ref={layer}>
            <div className="picker-handle" />
            {panel}
            <button
              type="button"
              className="btn-primary picker-done"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
              }}
            >
              {t("picker.done")}
            </button>
          </div>
        </Layer>
      )}
      {open && !narrow && (
        <Layer>
          <div
            className={`picker-popover${place?.up ? " picker-popover-up" : ""}`}
            ref={layer}
            style={
              place
                ? {
                    top: place.top,
                    left: place.left,
                    width: place.width,
                    maxHeight: place.maxHeight,
                  }
                : { top: 0, left: 0, width: POPOVER_WIDTH, visibility: "hidden" }
            }
          >
            {panel}
          </div>
        </Layer>
      )}
    </div>
  );
}
