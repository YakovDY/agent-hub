import {
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useId,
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
}

export interface DropItem extends DropAction {
  /** A separator line above this item. */
  separatorBefore?: boolean;
}

export interface DropButtonProps {
  primary: DropAction;
  items: readonly DropItem[];
  /** The caret's `aria-label` and the menu's. */
  menuLabel: string;
  disabled?: boolean;
  className?: string;
}

/** What a key does in the open menu: focus an item, close it, or nothing (left to the browser). */
export type MenuKeyResult = { kind: "focus"; index: number } | { kind: "close" } | null;

/** WAI-ARIA menu keys for the open menu: arrows wrap, Home/End jump, Esc and Tab close. */
export function menuKey(key: string, current: number, count: number): MenuKeyResult {
  if (count === 0) return null;
  switch (key) {
    case "ArrowDown":
      return { kind: "focus", index: (current + 1) % count };
    case "ArrowUp":
      return { kind: "focus", index: (current - 1 + count) % count };
    case "Home":
      return { kind: "focus", index: 0 };
    case "End":
      return { kind: "focus", index: count - 1 };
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
}: DropButtonProps) {
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [focusAt, setFocusAt] = useState<number | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  const caret = useRef<HTMLButtonElement>(null);
  const nodes = useRef<Array<HTMLElement | null>>([]);
  const klass = ["dropbutton", className].filter(Boolean).join(" ");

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
    return (
      <span className={`${klass} dropbutton-single`}>
        <Action action={primary} className="dropbutton-primary" disabled={disabled} />
      </span>
    );
  }

  function openAt(where: "first" | "last") {
    setOpen(true);
    setFocusAt(where === "first" ? 0 : items.length - 1);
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
    const result = menuKey(event.key, active, items.length);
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
      <Action action={primary} className="dropbutton-primary" disabled={disabled} />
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
          const where = caretKey(event.key);
          if (where === null) return;
          event.preventDefault();
          openAt(where);
        }}
      >
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={menuLabel}
          className="dropbutton-menu"
          onKeyDown={onMenuKeyDown}
        >
          {items.map((item, index) => (
            <Fragment key={item.label}>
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
