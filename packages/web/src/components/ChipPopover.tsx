/**
 * The popover of a chip (the usage battery in the chat header, the context ring in the composer
 * row): a floating panel next to the trigger on desktop, a bottom sheet with a "Готово" button on
 * a phone-width screen. Extracted from the usage indicator (FB-49 P11) so both chips open the same
 * way. Closes on an outside pointer press; the caller handles Escape on its panel and trigger.
 */
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { t } from "../i18n/uk.ts";
import { Layer, useNarrow } from "./ModelEffortPicker.tsx";
import { type PopoverPlacement, placePopover } from "./popover-place.ts";

export const POPOVER_WIDTH = 320;

export function ChipPopover({
  open,
  onClose,
  anchor,
  root,
  direction = "up",
  sheet,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** The trigger button: the popover is placed by it and takes the focus back on "Готово". */
  anchor: RefObject<HTMLElement | null>;
  /** The chip's own box: presses inside it are not "outside". */
  root: RefObject<HTMLElement | null>;
  /** Which side of the trigger it prefers (FB-91: the header's battery opens downwards). */
  direction?: "up" | "down";
  /** Open as a bottom sheet whatever the width (the phone view); default: by the width. */
  sheet?: boolean;
  /** The panel. */
  children: ReactNode;
}) {
  const measured = useNarrow();
  const narrow = sheet ?? measured;
  const [place, setPlace] = useState<PopoverPlacement | null>(null);
  const layer = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || narrow) {
      setPlace(null);
      return;
    }
    const measure = () => {
      const rect = anchor.current?.getBoundingClientRect();
      const pop = layer.current?.firstElementChild;
      if (!rect || !(pop instanceof HTMLElement)) return;
      setPlace(
        placePopover(
          rect,
          { width: POPOVER_WIDTH, height: pop.offsetHeight },
          { width: window.innerWidth, height: window.innerHeight },
          direction,
        ),
      );
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    // The panel grows when its rows arrive: place it again for the new height.
    const panel = layer.current?.firstElementChild;
    const observer =
      typeof ResizeObserver === "undefined" || !panel ? null : new ResizeObserver(measure);
    if (observer && panel) observer.observe(panel);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, narrow, anchor, direction]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: Event) => {
      if (!(event.target instanceof Node)) return;
      if (root.current?.contains(event.target) || layer.current?.contains(event.target)) return;
      onClose();
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, onClose, root]);

  if (!open) return null;
  if (narrow) {
    return (
      <Layer>
        <div className="picker-scrim" onPointerDown={onClose} aria-hidden="true" />
        <div className="picker-sheet" ref={layer}>
          <div className="picker-handle" />
          {children}
          <button
            type="button"
            className="btn-primary picker-done"
            onClick={() => {
              onClose();
              anchor.current?.focus();
            }}
          >
            {t("picker.done")}
          </button>
        </div>
      </Layer>
    );
  }
  return (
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
        {children}
      </div>
    </Layer>
  );
}
