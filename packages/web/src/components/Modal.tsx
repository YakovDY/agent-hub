import { type ReactNode, useEffect, useRef } from "react";

/**
 * A native modal `<dialog>` (focus trap, inert page) that is open while mounted and gives the
 * focus back to what held it when it goes away. `initialFocus` picks the element inside that
 * takes the focus instead of the browser's choice (the first control).
 */
export function Modal({
  labelledBy,
  className,
  initialFocus,
  returnFocus,
  onEscape,
  children,
}: {
  labelledBy: string;
  className?: string;
  initialFocus?: string;
  /** Where the focus goes on closing; default: the element focused when it opened. */
  returnFocus?: () => HTMLElement | null;
  /** Esc; without it Esc does nothing. */
  onEscape?: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const back = useRef(returnFocus);
  back.current = returnFocus;

  // biome-ignore lint/correctness/useExhaustiveDependencies: opened once per mount
  useEffect(() => {
    const node = ref.current;
    const before = document.activeElement as HTMLElement | null;
    if (node !== null && typeof node.showModal === "function" && !node.open) node.showModal();
    if (initialFocus !== undefined) node?.querySelector<HTMLElement>(initialFocus)?.focus();
    return () => {
      if (node?.open) node.close();
      const target = back.current?.() ?? before;
      if (target?.isConnected) target.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={`hub-modal${className ? ` ${className}` : ""}`}
      aria-labelledby={labelledBy}
      onCancel={(event) => {
        event.preventDefault();
        onEscape?.();
      }}
      // A second Esc closes a dialog whatever `cancel` said: open it again.
      onClose={(event) => {
        const node = event.currentTarget;
        if (node.isConnected && !node.open) node.showModal();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // Not also the meadow's or a menu's Esc.
        event.stopPropagation();
        event.preventDefault();
        onEscape?.();
      }}
    >
      {children}
    </dialog>
  );
}
