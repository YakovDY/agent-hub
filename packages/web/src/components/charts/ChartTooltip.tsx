import { type ReactNode, type Ref, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type PopoverPlacement, placePopover } from "../popover-place.ts";

/** A mark's rectangle in viewport coordinates (a point has equal left and right). */
export interface TooltipAnchor {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

const GAP = 6;
const MARGIN = 8;

/**
 * FB-76: where a tooltip of `size` sits for a mark at `anchor`: centred on it, above by default,
 * below when there is no room above, clamped `MARGIN` px inside the viewport. Pure.
 */
export function placeTooltip(
  anchor: TooltipAnchor,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): PopoverPlacement {
  const centre = (anchor.left + anchor.right) / 2;
  return placePopover(
    { top: anchor.top, bottom: anchor.bottom, left: centre - size.width / 2 },
    size,
    viewport,
    "up",
    GAP,
    MARGIN,
  );
}

/** The tooltip's markup: a fixed box; the caller supplies where it goes (hidden until placed). */
export function TooltipBox({
  placement,
  boxRef,
  children,
}: {
  placement: { top: number; left: number } | null;
  boxRef?: Ref<HTMLSpanElement>;
  children: ReactNode;
}) {
  return (
    <span
      ref={boxRef}
      className="chart-tooltip"
      role="presentation"
      style={
        placement
          ? { top: placement.top, left: placement.left }
          : { top: 0, left: 0, visibility: "hidden" }
      }
    >
      {children}
    </span>
  );
}

/**
 * The one tooltip every chart uses. It renders into `document.body` (so no card clips it or
 * covers it), measures itself and places from the mark's rectangle, and follows the mark while the
 * page scrolls or resizes. `anchor` reads the rectangle fresh each time.
 */
export function ChartTooltip({
  anchor,
  children,
}: {
  anchor: () => TooltipAnchor | null;
  children: ReactNode;
}) {
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const place = useRef(() => {});
  place.current = () => {
    const box = ref.current;
    const rect = anchorRef.current();
    if (!box || !rect) return;
    const wanted = box.getBoundingClientRect();
    const next = placeTooltip(
      rect,
      { width: wanted.width, height: wanted.height },
      { width: window.innerWidth, height: window.innerHeight },
    );
    setPlacement((prev) =>
      prev && prev.top === next.top && prev.left === next.left ? prev : next,
    );
  };
  // Every render: the text or the active mark may have changed. A passive effect, not a layout
  // one: the mark's own ref (a parent of this tooltip) is attached only after child layout effects.
  useEffect(() => place.current());
  useLayoutEffect(() => {
    const again = () => place.current();
    window.addEventListener("scroll", again, true);
    window.addEventListener("resize", again);
    return () => {
      window.removeEventListener("scroll", again, true);
      window.removeEventListener("resize", again);
    };
  }, []);
  if (typeof document === "undefined") return null;
  return createPortal(
    <TooltipBox placement={placement} boxRef={ref}>
      {children}
    </TooltipBox>,
    document.body,
  );
}

/**
 * The anchor for a point at `x` (in the SVG's own `width` units) inside the plot `element`: a
 * zero-width rectangle as tall as the plot, so the tooltip rides above the crosshair.
 */
export function pointAnchor(
  element: HTMLElement | null,
  x: number | undefined,
  width: number,
): TooltipAnchor | null {
  if (!element || x === undefined) return null;
  const box = (element.querySelector(".chart-svg") ?? element).getBoundingClientRect();
  const left = box.left + (x / Math.max(1, width)) * box.width;
  return { top: box.top, bottom: box.bottom, left, right: left };
}
