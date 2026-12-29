/**
 * FB-109: the time of a conversation item. The full date and time shows in a small tooltip on
 * hover, on keyboard focus and, by touch, on a long press.
 *
 * A long chat must not add a tab stop per message: only the time with `tabStop` (the newest one)
 * is reached with Tab; after keyboard focus the arrows, Home and End move between the times.
 */
import {
  type KeyboardEvent,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { formatFullDateTime, formatTime } from "../i18n/format.ts";
import { createLongPress } from "./long-press.ts";
import { placeTimeTip } from "./time-tip.ts";

/** How long the tooltip of a long press stays. */
export const PRESS_TIP_MS = 4000;

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The index the key moves to among `count` times, or null when the key is not ours. */
export function timeKeyTarget(key: string, index: number, count: number): number | null {
  if (key === "ArrowUp") return Math.max(0, index - 1);
  if (key === "ArrowDown") return Math.min(count - 1, index + 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** The arrows, Home and End between the `selector` elements of the chat (one Tab stop). */
export function moveAmong(event: KeyboardEvent<HTMLElement>, selector: string, within: string) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const list = event.currentTarget.closest(within);
  if (!list) return;
  const found = Array.from(list.querySelectorAll<HTMLElement>(selector)).filter(
    // A closed "Actions" group hides its items.
    (node) => node.getClientRects().length > 0,
  );
  const target = timeKeyTarget(event.key, found.indexOf(event.currentTarget), found.length);
  if (target === null) return;
  event.preventDefault();
  found[target]?.focus();
}

/** Puts the shown tooltip inside the chat's scroll area (the window, outside one). */
function place(time: HTMLElement, tip: HTMLElement) {
  const scroller = time.closest<HTMLElement>(".conversation-scroll");
  const root = scroller ?? document.documentElement;
  const rect = scroller?.getBoundingClientRect() ?? { left: 0, top: 0 };
  const area = {
    left: rect.left,
    top: rect.top,
    right: rect.left + root.clientWidth,
    bottom: rect.top + root.clientHeight,
  };
  const at = placeTimeTip(time.getBoundingClientRect(), area, {
    width: tip.offsetWidth,
    height: tip.offsetHeight,
  });
  tip.style.left = `${at.left}px`;
  tip.style.top = `${at.top}px`;
}

export const ItemTime = memo(function ItemTime({
  at,
  tabStop = false,
  ownsTooltip = false,
}: {
  at: string;
  tabStop?: boolean;
  /** Inside an element with a `title` of its own: keep that one off the time. */
  ownsTooltip?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [press] = useState(() => createLongPress(() => setPressed(true)));
  const touch = useRef(false);
  /** Focus came from the keyboard: only then are the arrows ours, not the scroll area's. */
  const byKeyboard = useRef(false);
  const element = useRef<HTMLTimeElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  // Always there for screen readers, so it cannot wait for the tooltip; once per time.
  const full = useMemo(() => formatFullDateTime(at), [at]);
  const open = hovered || focused || pressed;

  useEffect(() => press.cancel, [press]);

  useIsomorphicLayoutEffect(() => {
    const time = element.current;
    if (!open || !time) return;
    const update = () => {
      if (tip.current) place(time, tip.current);
    };
    update();
    const scroller = time.closest(".conversation-scroll");
    scroller?.addEventListener("scroll", update);
    return () => scroller?.removeEventListener("scroll", update);
  }, [open]);

  // The long press's tooltip goes with the user's next tap or scroll, or by itself. Not with a
  // `scroll` event: the chat's own following of new items fires one too.
  useEffect(() => {
    if (!pressed) return;
    const close = () => setPressed(false);
    const timer = setTimeout(close, PRESS_TIP_MS);
    const user = ["pointerdown", "wheel", "keydown"];
    for (const type of user) document.addEventListener(type, close, true);
    return () => {
      clearTimeout(timer);
      for (const type of user) document.removeEventListener(type, close, true);
    };
  }, [pressed]);

  return (
    <time
      ref={element}
      dateTime={at}
      className="item-time"
      aria-description={full}
      title={ownsTooltip ? "" : undefined}
      tabIndex={tabStop ? 0 : -1}
      onFocus={(event) => {
        byKeyboard.current = event.currentTarget.matches(":focus-visible");
        setFocused(byKeyboard.current);
      }}
      onBlur={() => {
        byKeyboard.current = false;
        setFocused(false);
      }}
      onKeyDown={(event) => {
        if (byKeyboard.current) moveAmong(event, "time.item-time", "ol.conversation");
      }}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
      onPointerDown={(event) => {
        touch.current = event.pointerType !== "mouse";
        byKeyboard.current = false;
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
      {open && (
        <span ref={tip} className="time-tip" aria-hidden="true">
          {full}
        </span>
      )}
    </time>
  );
});
