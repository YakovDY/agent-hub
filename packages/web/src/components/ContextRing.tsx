/**
 * FB-49 P11 (AD-118): the context-window fill of the composer row. A small ring and the percent
 * right after the model chip. An exact value of a provider that offers the breakdown is a button
 * that opens a popover (a sheet on a phone-width screen) with the categories, read on each
 * opening; an estimate or a provider without the breakdown is plain text with a tooltip. Nothing
 * is drawn when the session carries no `context` (rule "nothing, hidden"). The category labels
 * are the provider's own words; only the numbers are formatted here.
 */
import type { SessionContext, SessionContextDetail } from "@agent-hub/contract";
import { type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { t } from "../i18n/uk.ts";
import { can, type WebProvider } from "../providers/capabilities.ts";
import { ChipPopover } from "./ChipPopover.tsx";
import {
  ariaText,
  clickable,
  contextTone,
  formatTokens,
  percentText,
  RING_RADIUS,
  ringDash,
  tokensText,
  tooltipText,
} from "./context-model.ts";

type Breakdown =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; detail: SessionContextDetail };

function Ring({ pct }: { pct: number }) {
  return (
    <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true" focusable="false">
      <circle
        cx="7"
        cy="7"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        opacity="0.25"
      />
      <circle
        cx="7"
        cy="7"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={ringDash(pct)}
        transform="rotate(-90 7 7)"
      />
    </svg>
  );
}

/** The popover's body: the token line and one bar per category against the window. */
export function ContextPanel({
  context,
  breakdown,
  id,
  onKeyDown,
}: {
  context: SessionContext;
  breakdown: Breakdown;
  id?: string;
  onKeyDown?: (event: KeyboardEvent) => void;
}) {
  return (
    <div
      className="picker-pop ctx-pop"
      role="dialog"
      aria-label={t("context.title")}
      id={id}
      onKeyDown={onKeyDown}
    >
      <h3 className="usage-title">{t("context.title")}</h3>
      <p className="ctx-total">{tokensText(context)}</p>
      {breakdown.status === "loading" && (
        <p className="muted small ctx-note">{t("context.loading")}</p>
      )}
      {breakdown.status === "failed" && (
        <p className="muted small ctx-note">{t("context.unavailable")}</p>
      )}
      {breakdown.status === "ready" && (
        <ul className="ctx-rows">
          {breakdown.detail.categories.map((row, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: an id may repeat across kinds
            <li key={index} className={`ctx-row kind-${row.kind}`}>
              <div className="ctx-row-head">
                <span>{row.label}</span>
                <span>{formatTokens(row.tokens)}</span>
              </div>
              <progress max={context.limitTokens} value={row.tokens} aria-label={row.label} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ContextRing({
  provider,
  sessionId,
  context,
  load,
}: {
  provider: WebProvider | undefined;
  sessionId: string | undefined;
  context: SessionContext | null | undefined;
  /** Reads the breakdown (`GET /sessions/{id}/context`). */
  load?: () => Promise<SessionContextDetail>;
}) {
  const [open, setOpen] = useState(false);
  const [breakdown, setBreakdown] = useState<Breakdown>({ status: "loading" });
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popId = useId();
  // Each opening (and each session) is one generation; an older answer is ignored.
  const generation = useRef(0);
  const close = useCallback(() => setOpen(false), []);

  // A session switch resets the popover.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the session id is the trigger
  useEffect(() => {
    generation.current += 1;
    setOpen(false);
  }, [sessionId]);

  const canClick = context ? clickable(context, can(provider, "context.categories")) : false;
  // A ring that stops being clickable (estimate, no value, capability withdrawn) closes the popover.
  useEffect(() => {
    if (!canClick) {
      generation.current += 1;
      setOpen(false);
    }
  }, [canClick]);

  const openIt = () => {
    if (open) {
      setOpen(false);
      return;
    }
    generation.current += 1;
    const mine = generation.current;
    setBreakdown({ status: "loading" });
    setOpen(true);
    if (load === undefined) {
      setBreakdown({ status: "failed" });
      return;
    }
    load().then(
      (detail) => {
        if (generation.current === mine) setBreakdown({ status: "ready", detail });
      },
      () => {
        if (generation.current === mine) setBreakdown({ status: "failed" });
      },
    );
  };

  if (!context) return null;
  const tone = contextTone(context.pct);
  const label = percentText(context);
  const body = (
    <>
      <Ring pct={context.pct} />
      <span className="ctx-label">{label}</span>
    </>
  );
  if (!canClick) {
    return (
      <div className="ctx-chip" ref={root}>
        <span
          className={`ctx-static tone-${tone}`}
          role="img"
          title={tooltipText(context)}
          aria-label={ariaText(context)}
        >
          {body}
        </span>
      </div>
    );
  }
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }
  };
  return (
    <div className="ctx-chip" ref={root}>
      <button
        type="button"
        ref={trigger}
        className={`chipbtn ctx-btn tone-${tone}`}
        title={tooltipText(context)}
        aria-label={ariaText(context)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        onKeyDown={onKey}
        onClick={openIt}
      >
        {body}
      </button>
      <ChipPopover open={open} onClose={close} anchor={trigger} root={root}>
        <ContextPanel context={context} breakdown={breakdown} id={popId} onKeyDown={onKey} />
      </ChipPopover>
    </div>
  );
}
