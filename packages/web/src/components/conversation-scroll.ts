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
 * The previous or next user message of the outline, relative to the viewport. `tops` holds the
 * content offsets of the user messages currently in the DOM; an outline entry not held is older
 * than every held one and so counts as above the viewport. Null when there is none.
 */
export function neighbourAnchor(
  outline: readonly string[],
  tops: ReadonlyMap<string, number>,
  scrollTop: number,
  direction: "previous" | "next",
  slack = 16,
): string | null {
  if (direction === "previous") {
    for (let i = outline.length - 1; i >= 0; i -= 1) {
      const id = outline[i] as string;
      const top = tops.get(id);
      if (top === undefined || top < scrollTop - slack) return id;
    }
    return null;
  }
  for (const id of outline) {
    const top = tops.get(id);
    if (top !== undefined && top > scrollTop + slack) return id;
  }
  return null;
}

/** `true` when the search text is long enough to send (2 characters after trimming). */
export function searchable(text: string, min = 2, max = 200): boolean {
  const length = Array.from(text.trim()).length;
  return length >= min && length <= max;
}
