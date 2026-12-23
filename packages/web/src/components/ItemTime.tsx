/**
 * FB-109: the time of a conversation item. The full date and time shows in the small tooltip
 * (`has-tip`) on hover, on keyboard focus and, by touch, on a long press.
 *
 * A long chat must not add a tab stop per message: only the time named by `TimeTabStopContext`
 * (the newest one) is reached with Tab; the arrows, Home and End move between the times.
 */
import { createContext, type KeyboardEvent, useContext, useEffect, useRef, useState } from "react";
import { formatFullDateTime, formatTime } from "../i18n/format.ts";
import { createLongPress } from "./long-press.ts";

/** The item whose time takes the one tab stop of the list. */
export const TimeTabStopContext = createContext<string | null>(null);

/** How long the tooltip of a long press stays. */
export const PRESS_TIP_MS = 4000;

/** The index the key moves to among `count` times, or null when the key is not ours. */
export function timeKeyTarget(key: string, index: number, count: number): number | null {
  if (key === "ArrowUp") return Math.max(0, index - 1);
  if (key === "ArrowDown") return Math.min(count - 1, index + 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const list = event.currentTarget.closest("ol.conversation");
  if (!list) return;
  const times = Array.from(list.querySelectorAll<HTMLElement>("time.item-time")).filter(
    // A closed "Actions" group hides its items.
    (node) => node.getClientRects().length > 0,
  );
  const target = timeKeyTarget(event.key, times.indexOf(event.currentTarget), times.length);
  if (target === null) return;
  event.preventDefault();
  times[target]?.focus();
}

export function ItemTime({
  at,
  itemId,
  ownsTooltip = false,
}: {
  at: string;
  itemId: string;
  /** Inside an element with a `title` of its own: keep that one off the time. */
  ownsTooltip?: boolean;
}) {
  const tabStop = useContext(TimeTabStopContext) === itemId;
  const [open, setOpen] = useState(false);
  const [press] = useState(() => createLongPress(() => setOpen(true)));
  const touch = useRef(false);
  const full = formatFullDateTime(at);

  useEffect(() => press.cancel, [press]);

  // The long press's tooltip goes with the next tap, a scroll, or by itself.
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const timer = setTimeout(close, PRESS_TIP_MS);
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("scroll", close, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("scroll", close, true);
    };
  }, [open]);

  return (
    <time
      dateTime={at}
      className="item-time has-tip"
      data-tip={full}
      data-open={open ? "true" : undefined}
      aria-description={full}
      title={ownsTooltip ? "" : undefined}
      tabIndex={tabStop ? 0 : -1}
      onKeyDown={moveFocus}
      onPointerDown={(event) => {
        touch.current = event.pointerType !== "mouse";
        press.start(event);
      }}
      onPointerMove={(event) => press.move(event)}
      onPointerUp={press.cancel}
      onPointerCancel={press.cancel}
      // The system's own long-press menu would cover the tooltip.
      onContextMenu={(event) => {
        if (touch.current) event.preventDefault();
      }}
    >
      {formatTime(at)}
    </time>
  );
}
