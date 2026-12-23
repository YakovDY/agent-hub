/**
 * Pure decisions of the conversation scroll area and its anchors (FB-17). Tests render to static
 * markup, so what to do (follow? which offset? which neighbour?) lives here, not in the DOM code.
 */

/** Within this many px of the end the reader counts as "at the end" and the view follows. */
export const FOLLOW_THRESHOLD = 80;

export interface ScrollMetrics {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}

export function isNearEnd(metrics: ScrollMetrics, threshold = FOLLOW_THRESHOLD): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= threshold;
}

/** The ends of the item list, to tell what changed between two renders. */
export interface ItemsSignature {
  first: string | null;
  last: string | null;
  count: number;
}

export function signatureOf(items: ReadonlyArray<{ itemId: string }>): ItemsSignature {
  return {
    first: items[0]?.itemId ?? null,
    last: items.at(-1)?.itemId ?? null,
    count: items.length,
  };
}

/**
 * `initial`: the list was empty; `prepend`: older items on top; `append`: newer items at the
 * end; `replace`: another list (a reload); `none`: the same ends and size.
 */
export type ItemsChange = "initial" | "prepend" | "append" | "replace" | "none";

export function classifyChange(prev: ItemsSignature | null, next: ItemsSignature): ItemsChange {
  if (prev === null || prev.count === 0) return next.count === 0 ? "none" : "initial";
  if (next.count === 0) return "replace";
  if (prev.first === next.first && prev.last === next.last) {
    return prev.count === next.count ? "none" : "replace";
  }
  if (prev.first === next.first && next.count > prev.count) return "append";
  if (prev.last === next.last && next.count > prev.count) return "prepend";
  return "replace";
}

/** The `scrollTop` that keeps the message being read where it was when the content grew on top. */
export function keepPosition(
  before: { scrollTop: number; scrollHeight: number },
  afterScrollHeight: number,
): number {
  return before.scrollTop + (afterScrollHeight - before.scrollHeight);
}

/** The `scrollTop` that puts an item (its top edge in viewport coordinates) near the top. */
export function itemScrollTop(
  itemTop: number,
  containerTop: number,
  scrollTop: number,
  margin = 8,
): number {
  return Math.max(0, Math.round(itemTop - containerTop + scrollTop - margin));
}

/**
 * FB-109: where an item's place in the list begins: at its day divider when it opens a day, so
 * a jump shows the date and the first message of a day sits where it did without one.
 */
export function anchorNode<T extends { previousElementSibling: Element | null }>(
  node: T,
): T | HTMLElement {
  const before = node.previousElementSibling as HTMLElement | null;
  return before?.dataset.kind === "day" ? before : node;
}

/** Where an outline entry is: a content offset (held), or `-Infinity` (older) / `Infinity` (newer). */
export type AnchorPositions = ReadonlyMap<string, number>;

/**
 * Positions of the outline entries (oldest first). A held entry has its content offset from
 * `tops`; one that is not held is older than the held items, or newer than them (a refused or
 * lagging stream). Outline order decides when any entry is held; otherwise the entry's `at`
 * against the newest held item's.
 */
export function anchorPositions(
  outline: ReadonlyArray<{ itemId: string; at: string | null }>,
  tops: ReadonlyMap<string, number>,
  headAt: string | null,
): AnchorPositions {
  let lastHeld = -1;
  outline.forEach((entry, i) => {
    if (tops.has(entry.itemId)) lastHeld = i;
  });
  const positions = new Map<string, number>();
  outline.forEach((entry, i) => {
    const top = tops.get(entry.itemId);
    if (top !== undefined) {
      positions.set(entry.itemId, top);
    } else if (lastHeld >= 0) {
      positions.set(
        entry.itemId,
        i > lastHeld ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY,
      );
    } else {
      const newer = entry.at !== null && headAt !== null && entry.at > headAt;
      positions.set(entry.itemId, newer ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY);
    }
  });
  return positions;
}

/**
 * The previous or next user message. While the anchor last jumped to is still in view, move
 * from it (the view may be clamped at the bottom, so its offset says nothing). Otherwise
 * "previous" is the last message at or above the bottom of the view that is not already at its
 * top, and "next" the first one below the top. Null when there is none.
 */
export function neighbourAnchor(
  outline: readonly string[],
  positions: AnchorPositions,
  view: { scrollTop: number; height: number },
  direction: "previous" | "next",
  current: string | null = null,
  slack = 16,
): string | null {
  const { scrollTop, height } = view;
  const at = current === null ? -1 : outline.indexOf(current);
  const where = current === null ? undefined : positions.get(current);
  if (at >= 0 && where !== undefined && where >= scrollTop - slack && where < scrollTop + height) {
    return outline[direction === "previous" ? at - 1 : at + 1] ?? null;
  }
  if (direction === "previous") {
    for (let i = outline.length - 1; i >= 0; i -= 1) {
      const id = outline[i] as string;
      const top = positions.get(id) ?? Number.NEGATIVE_INFINITY;
      if (top <= scrollTop + height && !(Math.abs(top - scrollTop) <= slack)) return id;
    }
    return null;
  }
  for (const id of outline) {
    const top = positions.get(id);
    if (top !== undefined && top > scrollTop + slack) return id;
  }
  return null;
}

/** `true` when the search text is long enough to send (2 characters after trimming). */
export function searchable(text: string, min = 2, max = 200): boolean {
  const length = Array.from(text.trim()).length;
  return length >= min && length <= max;
}
