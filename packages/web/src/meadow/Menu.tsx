import { Fragment, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type DropItem, menuKey } from "../components/DropButton.tsx";
import { placeAt } from "./menu-press.ts";

/**
 * FB-121: the meadow's menu, drawn and keyed like the session row's menu, at the point it was
 * asked for. It stays there while its slime moves. `onClose(true)`: the focus goes back.
 */
export function Menu({
  at,
  items,
  label,
  onClose,
}: {
  at: { x: number; y: number };
  items: readonly DropItem[];
  label: string;
  onClose: (restoreFocus: boolean) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const nodes = useRef<Array<HTMLButtonElement | HTMLAnchorElement | null>>([]);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const enabled = items.map((item) => item.disabled !== true);

  useLayoutEffect(() => {
    const box = menu.current?.getBoundingClientRect();
    if (!box) return;
    setPlace(placeAt(at, box, { width: window.innerWidth, height: window.innerHeight }));
  }, [at]);

  // The first item takes the focus once the menu is visible (with none to take, the menu does).
  const placed = place !== null;
  useEffect(() => {
    if (!placed) return;
    const first = nodes.current.find((node) => node && !node.hasAttribute("disabled"));
    (first ?? menu.current)?.focus();
  }, [placed]);

  // A press elsewhere, a wheel, a page scroll, a resize or a left window closes it.
  useEffect(() => {
    const outside = (event: Event) => {
      if (event.target instanceof Node && menu.current?.contains(event.target)) return;
      close.current(false);
    };
    const pageScroll = (event: Event) => {
      // The chat scrolls itself while an agent writes: only the page's scroll moves the meadow.
      if (event.target === document) close.current(false);
    };
    const shut = () => close.current(false);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("wheel", outside, true);
    window.addEventListener("scroll", pageScroll, true);
    window.addEventListener("resize", shut);
    window.addEventListener("blur", shut);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("wheel", outside, true);
      window.removeEventListener("scroll", pageScroll, true);
      window.removeEventListener("resize", shut);
      window.removeEventListener("blur", shut);
    };
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    const active = nodes.current.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === " " && active >= 0) {
      event.preventDefault();
      nodes.current[active]?.click();
      return;
    }
    const result = menuKey(event.key, active, items.length, enabled);
    // Esc on an all-greyed menu still closes it.
    const action = result ?? (event.key === "Escape" ? { kind: "close" as const } : null);
    if (action === null) return;
    // The meadow's own Esc (cancel pending sends) must not hear the one that closes the menu.
    event.preventDefault();
    event.stopPropagation();
    if (action.kind === "focus") nodes.current[action.index]?.focus();
    else close.current(true);
  }

  return (
    <div
      ref={menu}
      role="menu"
      tabIndex={-1}
      aria-label={label}
      className="dropbutton-menu meadow-menu"
      style={place ?? { left: 0, top: 0, visibility: "hidden" }}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item, index) => {
        const props = {
          className: "dropbutton-item",
          role: "menuitem",
          tabIndex: -1,
          title: item.title,
          "aria-label": item.ariaLabel,
          ref: (node: HTMLButtonElement | HTMLAnchorElement | null) => {
            nodes.current[index] = node;
          },
        };
        return (
          <Fragment key={item.label}>
            {item.separatorBefore === true && <hr className="dropbutton-separator" />}
            {item.href !== undefined ? (
              <a
                {...props}
                href={item.href}
                onClick={(event) => {
                  close.current(false);
                  item.onClick?.(event);
                }}
              >
                {item.label}
              </a>
            ) : (
              <button
                {...props}
                type="button"
                disabled={item.disabled}
                onClick={(event) => {
                  // The menu closes first, then the action runs.
                  close.current(true);
                  item.onClick?.(event);
                }}
              >
                {item.label}
              </button>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}
