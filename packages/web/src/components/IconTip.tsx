/**
 * An icon that stands for a sentence (FB-128, FB-129): the words show on hover, keyboard focus
 * and a tap, in the top layer, inside the window and inside the chat's scroll area.
 */
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { PRESS_TIP_MS } from "./ItemTime.tsx";
import { Layer } from "./ModelEffortPicker.tsx";
import { placeTimeTip } from "./time-tip.ts";

function place(anchor: HTMLElement, tip: HTMLElement) {
  const scroller = anchor.closest<HTMLElement>(".conversation-scroll")?.getBoundingClientRect();
  const area = {
    left: Math.max(0, scroller?.left ?? 0),
    top: Math.max(0, scroller?.top ?? 0),
    right: Math.min(document.documentElement.clientWidth, scroller?.right ?? Infinity),
    bottom: Math.min(window.innerHeight, scroller?.bottom ?? Infinity),
  };
  // Measured in the corner: further right the text would wrap for lack of room.
  tip.style.left = "0px";
  tip.style.top = "0px";
  const rect = anchor.getBoundingClientRect();
  const at = placeTimeTip(rect, area, { width: tip.offsetWidth, height: tip.offsetHeight });
  tip.style.left = `${rect.left + at.left}px`;
  tip.style.top = `${rect.top + at.top}px`;
}

export function IconTip({
  label,
  className,
  tabStop = true,
  onKeyDown,
  children,
}: {
  /** The accessible name and the tooltip. */
  label: string;
  className: string;
  tabStop?: boolean;
  /** Keys of a keyboard focus only. */
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  children: ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [tapped, setTapped] = useState(false);
  const touch = useRef(false);
  const byKeyboard = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const open = hovered || focused || tapped;

  useEffect(() => {
    if (!open) return;
    const update = () => {
      if (button.current && tip.current) place(button.current, tip.current);
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  // A tap's tooltip goes with the next tap, wheel or key, or by itself.
  useEffect(() => {
    if (!tapped) return;
    const close = () => setTapped(false);
    const timer = setTimeout(close, PRESS_TIP_MS);
    const user = ["pointerdown", "wheel", "keydown"];
    for (const type of user) document.addEventListener(type, close, true);
    return () => {
      clearTimeout(timer);
      for (const type of user) document.removeEventListener(type, close, true);
    };
  }, [tapped]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`icon-tip ${className}`}
        aria-label={label}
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
          if (byKeyboard.current) onKeyDown?.(event);
        }}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") setHovered(true);
        }}
        onPointerLeave={() => setHovered(false)}
        onPointerDown={(event) => {
          touch.current = event.pointerType !== "mouse";
          byKeyboard.current = false;
        }}
        onClick={() => {
          if (touch.current) setTapped(true);
        }}
      >
        {children}
      </button>
      {open && (
        <Layer>
          <span ref={tip} className="icon-tip-bubble" aria-hidden="true">
            {label}
          </span>
        </Layer>
      )}
    </>
  );
}
