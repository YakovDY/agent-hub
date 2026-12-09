import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { t } from "../i18n/uk.ts";

/** One floating notice. The callers build the list from state; the stack owns no conditions. */
export interface Toast {
  key: string;
  tone: "info" | "warn" | "error";
  title: string;
  body?: ReactNode;
  /** Tied to an ongoing condition: stays until closed or until the condition ends. */
  sticky: boolean;
  /** How bad the condition is; a closed sticky toast comes back when it rises by 3 or more. */
  level?: number;
  /** Attributes the tests and the e2e suite select by (`data-banner`, `data-link`). */
  attrs?: Record<`data-${string}`, string>;
}

/** At most this many toasts show at once. */
export const MAX_TOASTS = 4;
/** A one-off notice fades out after this long. */
export const ONE_OFF_MS = 4000;
/** The fade lasts this long (the CSS transition). */
export const FADE_MS = 200;
/** A closed sticky toast comes back once its level rose this much. */
export const WORSE_BY = 3;

/** Closed toasts by key, with the level they were closed at. Kept in component state only. */
export type Dismissed = Readonly<Record<string, number>>;

export function dismissToast(dismissed: Dismissed, toast: Toast): Dismissed {
  return { ...dismissed, [toast.key]: toast.level ?? 0 };
}

/** Whether a closed toast stays hidden: a one-off always, a sticky one until it gets worse. */
export function isHidden(toast: Toast, dismissed: Dismissed): boolean {
  const at = dismissed[toast.key];
  if (at === undefined) return false;
  return !toast.sticky || (toast.level ?? 0) < at + WORSE_BY;
}

/** Forgets closed toasts whose condition ended, so they show again when it comes back. */
export function pruneDismissed(dismissed: Dismissed, toasts: readonly Toast[]): Dismissed {
  const keys = new Set(toasts.map((toast) => toast.key));
  const kept = Object.entries(dismissed).filter(([key]) => keys.has(key));
  return kept.length === Object.keys(dismissed).length ? dismissed : Object.fromEntries(kept);
}

/** The toasts to draw: closed ones left out, at most four, older one-offs dropped first. */
export function visibleToasts(toasts: readonly Toast[], dismissed: Dismissed): Toast[] {
  const shown = toasts.filter((toast) => !isHidden(toast, dismissed));
  let excess = shown.length - MAX_TOASTS;
  const kept = shown.filter((toast) => {
    if (excess > 0 && !toast.sticky) {
      excess -= 1;
      return false;
    }
    return true;
  });
  return kept.slice(0, MAX_TOASTS);
}

/**
 * The floating notice stack (FB-25): fixed top right, never takes layout space. A sticky toast
 * stays until closed (and stays closed while its condition lasts at the same level); a one-off
 * fades after 4 s. `role="alert"` for errors, `role="status"` for the rest.
 */
export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: readonly Toast[];
  onDismiss?: (key: string) => void;
}) {
  const [dismissed, setDismissed] = useState<Dismissed>({});
  const [fading, setFading] = useState<ReadonlySet<string>>(new Set());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>[]>());
  const before = useRef<Element | null>(null);

  // A condition that ended is forgotten, so it shows again if it comes back.
  useEffect(() => {
    setDismissed((current) => pruneDismissed(current, toasts));
    setFading((current) => {
      const keys = new Set(toasts.map((toast) => toast.key));
      const next = new Set([...current].filter((key) => keys.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [toasts]);

  const shown = visibleToasts(toasts, dismissed);
  const oneOffKeys = shown.filter((toast) => !toast.sticky).map((toast) => toast.key);
  const oneOffSignature = oneOffKeys.join("\n");

  // Each one-off fades after 4 s, then is closed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `oneOffSignature` is the key set.
  useEffect(() => {
    const live = new Set(oneOffKeys);
    for (const key of oneOffKeys) {
      if (timers.current.has(key)) continue;
      const fade = setTimeout(() => setFading((current) => new Set(current).add(key)), ONE_OFF_MS);
      const gone = setTimeout(() => {
        timers.current.delete(key);
        setDismissed((current) => ({ ...current, [key]: 0 }));
        onDismiss?.(key);
      }, ONE_OFF_MS + FADE_MS);
      timers.current.set(key, [fade, gone]);
    }
    for (const [key, pending] of timers.current) {
      if (live.has(key)) continue;
      for (const timer of pending) clearTimeout(timer);
      timers.current.delete(key);
    }
  }, [oneOffSignature]);

  useEffect(
    () => () => {
      for (const pending of timers.current.values())
        for (const timer of pending) clearTimeout(timer);
      timers.current.clear();
    },
    [],
  );

  function close(toast: Toast) {
    setDismissed((current) => dismissToast(current, toast));
    onDismiss?.(toast.key);
  }

  function onKeyDown(event: KeyboardEvent, toast: Toast) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    close(toast);
    const previous = before.current;
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }

  if (shown.length === 0) return null;
  return (
    <div className="toast-stack">
      {shown.map((toast) => (
        // biome-ignore lint/a11y/noStaticElementInteractions: Esc closes the toast under focus.
        <div
          key={toast.key}
          className={`toast toast-${toast.tone}${fading.has(toast.key) ? " toast-fading" : ""}`}
          role={toast.tone === "error" ? "alert" : "status"}
          // Focus came from here before it entered the toast: Esc returns it.
          onFocus={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget))
              before.current = event.relatedTarget;
          }}
          onKeyDown={(event) => onKeyDown(event, toast)}
          {...toast.attrs}
        >
          <div className="toast-text">
            <strong className="toast-title">{toast.title}</strong>
            {toast.body !== undefined && <div className="toast-body muted">{toast.body}</div>}
          </div>
          <button
            type="button"
            className="toast-close"
            aria-label={t("toast.close")}
            onClick={() => close(toast)}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
      ))}
    </div>
  );
}
