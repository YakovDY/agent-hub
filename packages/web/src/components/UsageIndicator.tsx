/**
 * FB-49 P8 (AD-113), moved by FB-91: the usage-limits indicator at the right of the chat header's
 * first line, left of the status. A battery glyph and the share left of the session window; a
 * click opens the provider's panel (a popover, a bottom sheet on a phone-width screen) with the
 * account rows, the limit bars and a refresh icon. Nothing is drawn unless the provider declares
 * `usage` and has a snapshot with an `indicator` (rule "nothing, hidden"). The snapshot's strings
 * are the plugin's; only the times are formatted here.
 */
import type { UsageRow, UsageSnapshot } from "@agent-hub/contract";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { t } from "../i18n/uk.ts";
import { can, type WebProvider } from "../providers/capabilities.ts";
import { sameAccountCandidates } from "../providers/machines.ts";
import type { UsageEntry, UsageStore } from "../state/usage.ts";
import { ChipPopover } from "./ChipPopover.tsx";
import { useNow } from "./SessionRow.tsx";
import { newestUsage, resetText, updatedText } from "./usage-model.ts";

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
      <dl className="usage-text">
        <dt>{row.label}</dt>
        <dd>{row.value}</dd>
      </dl>
    );
  }
  if (row.kind === "note") return <p className="usage-note muted small">{row.text}</p>;
  // A kind a newer core added has nothing here to draw it with.
  if (row.kind !== "bar") return null;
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
          <div className="usage-rows">
            {section.rows.map((row, rowIndex) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are a fixed ordered list
              <Row key={rowIndex} row={row} now={now} />
            ))}
          </div>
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

/** Their readings are read too, so the newest of one account can be drawn. */
function useOtherReadings(ids: readonly string[], store: UsageStore): void {
  const key = ids.join(" ");
  useEffect(() => {
    for (const id of key.split(" ")) if (id !== "") store.ensure(id);
  }, [key, store]);
}

export function UsageIndicator({
  provider,
  store,
  providers = [],
}: {
  provider: WebProvider | undefined;
  store: UsageStore;
  /** All providers of the roster; needed only where computers are linked. */
  providers?: readonly WebProvider[];
}) {
  const entry = useProviderUsage(provider, store);
  const others = sameAccountCandidates(providers, provider);
  useOtherReadings(others, store);
  const snapshot =
    entry.snapshot &&
    newestUsage(
      entry.snapshot,
      others.map((id) => store.getState().get(id)?.snapshot),
    );
  const indicator = snapshot?.indicator;
  const now = useNow(30_000);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popId = useId();
  const shown = snapshot !== null && indicator !== undefined && provider !== undefined;
  const close = useCallback(() => setOpen(false), []);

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
      <ChipPopover open={open} onClose={close} anchor={trigger} root={root} direction="down">
        {panel}
      </ChipPopover>
    </div>
  );
}
