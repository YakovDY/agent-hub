import {
  forwardRef,
  type ReactNode,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { t } from "../i18n/uk.ts";
import {
  anchorNode,
  classifyChange,
  type ItemsSignature,
  isNearEnd,
  itemScrollTop,
  keepPosition,
  signatureOf,
} from "./conversation-scroll.ts";

/** How long a jumped-to item stays marked. */
const MARK_MS = 2000;

export interface ConversationScrollHandle {
  /** Scrolls the held item near the top and marks it briefly; false when it is not held. */
  scrollToItem(itemId: string): boolean;
  scrollToEnd(): void;
  /** Content offsets of the user messages in the DOM, and the current `scrollTop`. */
  userPositions(): { tops: Map<string, number>; scrollTop: number; height: number } | null;
}

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * The conversation's own scroll area (FB-17): opens at the end, follows new items while the
 * reader is within 80 px of the end, otherwise stays put and offers "New messages ↓", and keeps
 * the message being read in place when older items are put on top (no reliance on the
 * browser's scroll anchoring: Safari has none). `items` only drives change detection; the
 * list itself is `children`.
 */
export const ConversationScroll = forwardRef<
  ConversationScrollHandle,
  { items: ReadonlyArray<{ itemId: string }>; children: ReactNode }
>(function ConversationScroll({ items, children }, ref) {
  const area = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const previous = useRef<ItemsSignature | null>(null);
  /** Taken during render, before the DOM changes: where the reader was. */
  const before = useRef<{ scrollTop: number; scrollHeight: number } | null>(null);
  const marks = useRef(new Set<ReturnType<typeof setTimeout>>());
  const [unseen, setUnseen] = useState(false);

  const element = area.current;
  if (element)
    before.current = { scrollTop: element.scrollTop, scrollHeight: element.scrollHeight };

  useIsomorphicLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const next = signatureOf(items);
    const change = classifyChange(previous.current, next);
    previous.current = next;
    if (change === "initial" || change === "replace") {
      el.scrollTop = el.scrollHeight;
      atEnd.current = true;
      setUnseen(false);
    } else if (change === "prepend" && before.current) {
      el.scrollTop = keepPosition(before.current, el.scrollHeight);
      atEnd.current = isNearEnd(el);
    } else if (change === "append") {
      if (atEnd.current) el.scrollTop = el.scrollHeight;
      else setUnseen(true);
    }
  }, [items]);

  useEffect(() => {
    const timers = marks.current;
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, []);

  // A request card or the composer appearing, a block opening or the window resizing changes
  // the area's size or its content's without changing `items`: stay at the end if the reader was.
  useEffect(() => {
    const el = area.current;
    const inner = content.current;
    if (!el || !inner || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);

  const toEnd = useCallback(() => {
    const el = area.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    atEnd.current = true;
    setUnseen(false);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      scrollToEnd: toEnd,
      scrollToItem(itemId) {
        const el = area.current;
        if (!el) return false;
        const target = Array.from(el.querySelectorAll<HTMLElement>("[data-item-id]")).find(
          (node) => node.dataset.itemId === itemId,
        );
        if (!target) return false;
        // An item inside a closed "Actions" group: open it before measuring.
        const group = target.closest("details");
        if (group && !group.open) group.open = true;
        el.scrollTop = itemScrollTop(
          anchorNode(target).getBoundingClientRect().top,
          el.getBoundingClientRect().top,
          el.scrollTop,
        );
        atEnd.current = isNearEnd(el);
        target.classList.add("item-marked");
        const timer = setTimeout(() => {
          target.classList.remove("item-marked");
          marks.current.delete(timer);
        }, MARK_MS);
        marks.current.add(timer);
        return true;
      },
      userPositions() {
        const el = area.current;
        if (!el) return null;
        const tops = new Map<string, number>();
        for (const node of el.querySelectorAll<HTMLElement>(
          '[data-kind="user_text"], [data-kind="setting_change"]',
        )) {
          if (node.dataset.itemId) tops.set(node.dataset.itemId, anchorNode(node).offsetTop);
        }
        return { tops, scrollTop: el.scrollTop, height: el.clientHeight };
      },
    }),
    [toEnd],
  );

  return (
    <div className="conversation-scroll-wrap">
      <div
        className="conversation-scroll"
        ref={area}
        // Focusable by a click, so the `/` shortcut still reaches the conversation panel.
        tabIndex={-1}
        onScroll={(event) => {
          const near = isNearEnd(event.currentTarget);
          atEnd.current = near;
          if (near) setUnseen(false);
        }}
      >
        <div ref={content}>{children}</div>
      </div>
      {unseen && (
        <button type="button" className="new-messages" onClick={toEnd}>
          {t("nav.newMessages")}
        </button>
      )}
    </div>
  );
});
