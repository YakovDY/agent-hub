import {
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** What the primary button or a menu item does: navigate (`href`) and/or run `onClick`. */
export interface DropAction {
  label: string;
  /** Renders an `<a>`; `onClick` then usually is the router's `linkTo(href)`. */
  href?: string;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  ariaLabel?: string;
  title?: string;
  disabled?: boolean;
  /** A mark before the label. */
  icon?: ReactNode;
}

export interface DropItem extends DropAction {
  /** A separator line above this item. */
  separatorBefore?: boolean;
}

export interface DropButtonProps {
  /** The main action; omit for the menu-only mode (FB-70): one "⋯" icon button that opens the menu. */
  primary?: DropAction;
  items: readonly DropItem[];
  /** The caret's `aria-label` and the menu's. */
  menuLabel: string;
  disabled?: boolean;
  className?: string;
  /** Which way the menu opens; `up` where the button sits in a clipping, scrolling area. */
  placement?: "down" | "up";
  /** Menu-only mode with words in place of "⋯". */
  menuText?: ReactNode;
}

/** Where the open menu sits: fixed in the viewport so no clipping ancestor can cut it (FB-53). */
export interface MenuPlacement {
  /** True when the menu opens above the button. */
  up: boolean;
  /** Distance from the viewport's top edge, px. */
  top: number;
  /** Distance from the viewport's right edge, px (the menu's right edge meets the button's). */
  right: number;
}

/**
 * Where to put a menu of `menuHeight` for a button at `anchor` (viewport coordinates): on the
 * preferred side when it fits, on the other side when only that fits, else on the roomier side,
 * clamped into the viewport.
 */
export function placeMenu(
  anchor: { top: number; bottom: number; right: number },
  menuHeight: number,
  viewport: { width: number; height: number },
  preferred: "down" | "up" = "down",
  gap = 4,
  margin = 8,
  menuWidth = 0,
): MenuPlacement {
  const below = viewport.height - anchor.bottom - gap - margin;
  const above = anchor.top - gap - margin;
  const fits = (room: number) => menuHeight <= room;
  let up = preferred === "up";
  if (up ? !fits(above) : !fits(below)) {
    if (up ? fits(below) : fits(above)) up = !up;
    else up = above > below;
  }
  const raw = up ? anchor.top - gap - menuHeight : anchor.bottom + gap;
  const top = Math.max(margin, Math.min(raw, viewport.height - menuHeight - margin));
  // A wide menu moves right rather than past the left edge.
  const right = Math.min(viewport.width - anchor.right, viewport.width - menuWidth - margin);
  return { up, top, right: Math.max(0, right) };
}

/** What a key does in the open menu: focus an item, close it, or nothing (left to the browser). */
export type MenuKeyResult = { kind: "focus"; index: number } | { kind: "close" } | null;

/** WAI-ARIA menu keys for the open menu: arrows wrap, Home/End jump, Esc and Tab close. */
export function menuKey(
  key: string,
  current: number,
  count: number,
  enabled: readonly boolean[] = [],
): MenuKeyResult {
  if (count === 0) return null;
  const ok = (index: number) => enabled[index] !== false;
  /** The first enabled index from `from` going `step` (wrapping); null when all are disabled. */
  const seek = (from: number, step: 1 | -1): MenuKeyResult => {
    for (let n = 0; n < count; n++) {
      const index = (((from + step * n) % count) + count) % count;
      if (ok(index)) return { kind: "focus", index };
    }
    return null;
  };
  switch (key) {
    case "ArrowDown":
      return seek(current + 1, 1);
    case "ArrowUp":
      return seek(current - 1, -1);
    case "Home":
      return seek(0, 1);
    case "End":
      return seek(count - 1, -1);
    case "Escape":
    case "Tab":
      return { kind: "close" };
    default:
      return null;
  }
}

/** Where the caret's arrow key opens the menu: the last item for ↑, the first for ↓. */
export function caretKey(key: string): "first" | "last" | null {
  if (key === "ArrowUp") return "last";
  if (key === "ArrowDown") return "first";
  return null;
}

function Action({
  action,
  className,
  role,
  tabIndex,
  disabled,
  refCallback,
  onActivate,
}: {
  action: DropAction;
  className?: string;
  role?: "menuitem";
  tabIndex?: number;
  disabled?: boolean;
  refCallback?: (node: HTMLElement | null) => void;
  onActivate?: (event: MouseEvent<HTMLElement>) => void;
}) {
  const off = disabled ?? action.disabled;
  const onClick = (event: MouseEvent<HTMLElement>) => {
    if (onActivate) onActivate(event);
    else action.onClick?.(event);
  };
  if (action.href !== undefined && !off) {
    return (
      <a
        href={action.href}
        className={className}
        role={role}
        tabIndex={tabIndex}
        aria-label={action.ariaLabel}
        title={action.title}
        ref={refCallback}
        onClick={onClick}
      >
        {action.icon}
        {action.label}
      </a>
    );
  }
  return (
    <button
      type="button"
      className={className}
      role={role}
      tabIndex={tabIndex}
      aria-label={action.ariaLabel}
      title={action.title}
      disabled={off}
      ref={refCallback}
      onClick={onClick}
    >
      {action.icon}
      {action.label}
    </button>
  );
}

/**
 * A Drupal-style split button (FB-20): a primary action and a caret that opens a menu of the
 * rest, as one bordered pill. With no items it is only the primary action. The caret follows
 * the WAI-ARIA menu button pattern.
 */
export function DropButton({
  primary,
  items,
  menuLabel,
  disabled = false,
  className,
  placement = "down",
  menuText,
}: DropButtonProps) {
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [focusAt, setFocusAt] = useState<number | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  const caret = useRef<HTMLButtonElement>(null);
  const nodes = useRef<Array<HTMLElement | null>>([]);
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<MenuPlacement | null>(null);
  const klass = [
    "dropbutton",
    primary === undefined && "dropbutton-menuonly",
    menuText !== undefined && "dropbutton-words",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  // Measure the open menu against the viewport before it is painted (hidden until placed).
  useLayoutEffect(() => {
    if (!open) {
      setPlace(null);
      return;
    }
    const anchor = caret.current?.getBoundingClientRect();
    const box = menu.current?.getBoundingClientRect();
    if (!anchor || !box) return;
    setPlace(
      placeMenu(
        anchor,
        box.height,
        { width: window.innerWidth, height: window.innerHeight },
        placement,
        undefined,
        undefined,
        box.width,
      ),
    );
  }, [open, placement]);

  // The menu is fixed, so a resize or a scroll anywhere else would leave it adrift: close it.
  useEffect(() => {
    if (!open) return;
    const shut = (event: Event) => {
      if (event.target instanceof Node && menu.current?.contains(event.target)) return;
      setOpen(false);
      setFocusAt(null);
    };
    window.addEventListener("resize", shut);
    window.addEventListener("scroll", shut, true);
    return () => {
      window.removeEventListener("resize", shut);
      window.removeEventListener("scroll", shut, true);
    };
  }, [open]);

  // Focus the item the menu opened on, or moved to.
  useEffect(() => {
    if (open && focusAt !== null) nodes.current[focusAt]?.focus();
  }, [open, focusAt]);

  // A press outside closes the menu.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (root.current && event.target instanceof Node && !root.current.contains(event.target)) {
        setOpen(false);
        setFocusAt(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  if (items.length === 0) {
    if (primary === undefined) return null;
    return (
      <span className={`${klass} dropbutton-single`}>
        <Action action={primary} className="dropbutton-primary" disabled={disabled} />
      </span>
    );
  }

  function openAt(where: "first" | "last") {
    const enabled = items.map((item) => item.disabled !== true);
    const target =
      where === "first"
        ? menuKey("Home", 0, items.length, enabled)
        : menuKey("End", 0, items.length, enabled);
    if (target?.kind !== "focus") return;
    setOpen(true);
    setFocusAt(target.index);
  }

  function close() {
    setOpen(false);
    setFocusAt(null);
    // Esc, Tab and a chosen item leave focus on the caret (Tab then moves on from it).
    caret.current?.focus();
  }

  function onMenuKeyDown(event: KeyboardEvent) {
    const active = nodes.current.indexOf(document.activeElement as HTMLElement);
    if (event.key === " " && active >= 0) {
      // A link answers Enter by itself, not Space.
      event.preventDefault();
      nodes.current[active]?.click();
      return;
    }
    const result = menuKey(
      event.key,
      active,
      items.length,
      items.map((item) => item.disabled !== true),
    );
    if (result === null) return;
    if (result.kind === "focus") {
      event.preventDefault();
      setFocusAt(result.index);
      nodes.current[result.index]?.focus();
      return;
    }
    if (event.key === "Escape") event.preventDefault();
    close();
  }

  return (
    <span className={`${klass}${open ? " open" : ""}`} ref={root}>
      {primary && <Action action={primary} className="dropbutton-primary" disabled={disabled} />}
      <button
        type="button"
        ref={caret}
        className="dropbutton-caret"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={menuLabel}
        disabled={disabled}
        onClick={() => {
          if (open) {
            setOpen(false);
            setFocusAt(null);
          } else openAt("first");
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            event.preventDefault();
            close();
            return;
          }
          const where = caretKey(event.key);
          if (where === null) return;
          event.preventDefault();
          openAt(where);
        }}
      >
        {menuText !== undefined ? (
          <>
            {menuText}
            <span className="chev" aria-hidden="true" />
          </>
        ) : primary === undefined ? (
          <span aria-hidden="true">⋯</span>
        ) : (
          <span className="chev" aria-hidden="true" />
        )}
      </button>
      {open && (
        <div
          id={menuId}
          ref={menu}
          role="menu"
          aria-label={menuLabel}
          className={`dropbutton-menu${place?.up ? " dropbutton-menu-up" : ""}`}
          style={
            place
              ? { top: place.top, right: place.right }
              : { top: 0, right: 0, visibility: "hidden" }
          }
          onKeyDown={onMenuKeyDown}
        >
          {items.map((item, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: labels may repeat; the list is static while open.
            <Fragment key={`${index}:${item.label}`}>
              {item.separatorBefore === true && <hr className="dropbutton-separator" />}
              <Action
                action={item}
                className="dropbutton-item"
                role="menuitem"
                tabIndex={-1}
                refCallback={(node) => {
                  nodes.current[index] = node;
                }}
                onActivate={(event) => {
                  // The menu closes first, then the action runs.
                  close();
                  item.onClick?.(event);
                }}
              />
            </Fragment>
          ))}
        </div>
      )}
    </span>
  );
}
