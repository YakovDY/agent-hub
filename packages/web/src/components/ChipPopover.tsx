/**
 * The popover of a chip (the usage battery in the chat header, the context ring in the composer
 * row): a floating panel next to the trigger on desktop, a bottom sheet with a "Готово" button on
 * a phone-width screen. Extracted from the usage indicator (FB-49 P11) so both chips open the same
 * way. Closes on an outside pointer press; the caller handles Escape on its panel and trigger.
 */
import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import { t } from "../i18n/uk.ts";
import { Layer, useNarrow } from "./ModelEffortPicker.tsx";
import { usePlacement } from "./use-placement.ts";

export const POPOVER_WIDTH = 320;

export function ChipPopover({
  open,
  onClose,
  anchor,
  root,
  direction = "up",
  sheet,
  closeOnFocusOut = false,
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
  /** Also close when the focus leaves the chip and the panel (Tab out). */
  closeOnFocusOut?: boolean;
  /** The panel. */
  children: ReactNode;
}) {
  const measured = useNarrow();
  const narrow = sheet ?? measured;
  const layer = useRef<HTMLDivElement>(null);
  const place = usePlacement({
    open: open && !narrow,
    anchor,
    layer,
    width: POPOVER_WIDTH,
    direction,
  });

  useEffect(() => {
    if (!open) return;
    const onDown = (event: Event) => {
      if (!(event.target instanceof Node)) return;
      if (root.current?.contains(event.target) || layer.current?.contains(event.target)) return;
      onClose();
    };
    document.addEventListener("pointerdown", onDown);
    if (closeOnFocusOut) document.addEventListener("focusin", onDown);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("focusin", onDown);
    };
  }, [open, onClose, root, closeOnFocusOut]);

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
        className={`picker-popover${place.up ? " picker-popover-up" : ""}`}
        ref={layer}
        style={place.style}
      >
        {children}
      </div>
    </Layer>
  );
}
