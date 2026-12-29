import { type CSSProperties, type RefObject, useLayoutEffect, useState } from "react";
import { type PopoverPlacement, placePopover } from "./popover-place.ts";

/**
 * FB-127: keeps the first child of `layer` (a panel in the top-level `Layer`) wholly inside the
 * window, next to `anchor`: placed before it is painted, and again when the page scrolls or
 * resizes or the panel itself grows. Every floating panel uses it, so none can leave the screen.
 * `width` is the wanted width, or "anchor" for the anchor's own.
 */
export function usePlacement({
  open,
  anchor,
  layer,
  width,
  direction,
}: {
  open: boolean;
  anchor: RefObject<HTMLElement | null>;
  layer: RefObject<HTMLElement | null>;
  width: number | "anchor";
  direction: "up" | "down";
}): { placed: boolean; up: boolean; style: CSSProperties } {
  const [place, setPlace] = useState<PopoverPlacement | null>(null);
  useLayoutEffect(() => {
    if (!open) {
      setPlace(null);
      return;
    }
    const panel = layer.current?.firstElementChild;
    const measure = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect || !(panel instanceof HTMLElement)) return;
      setPlace(
        placePopover(
          rect,
          { width: width === "anchor" ? rect.width : width, height: panel.offsetHeight },
          { width: window.innerWidth, height: window.innerHeight },
          direction,
        ),
      );
    };
    measure();
    const onScroll = (event: Event) => {
      // The panel's own scrolling moves nothing.
      if (event.target instanceof Node && layer.current?.contains(event.target)) return;
      measure();
    };
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", onScroll, true);
    const observer =
      typeof ResizeObserver === "undefined" || !panel ? null : new ResizeObserver(measure);
    if (observer && panel) observer.observe(panel);
    // The anchor moves without a scroll when the text above it grows.
    if (observer && anchor.current) observer.observe(anchor.current);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, anchor, layer, width, direction]);
  return {
    placed: place !== null,
    up: place?.up ?? false,
    style:
      place === null
        ? { top: 0, left: 0, visibility: "hidden", ...(width === "anchor" ? {} : { width }) }
        : { top: place.top, left: place.left, width: place.width, maxHeight: place.maxHeight },
  };
}
