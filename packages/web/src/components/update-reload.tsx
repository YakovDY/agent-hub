import { useRef } from "react";
import { t } from "../i18n/uk.ts";
import type { Toast } from "./ToastStack.tsx";

/**
 * After an update an open tab runs the old client: the core's version differs from the one this
 * page started with. A lost connection leaves the version as it was, so it never matches this.
 */
export function pageIsStale(started: string | null, current: string | null | undefined): boolean {
  return started !== null && current !== null && current !== undefined && started !== current;
}

/** The version the first snapshot of this page reported; kept for the page's life. */
export function useStaleClient(coreVersion: string | null | undefined): boolean {
  const started = useRef<string | null>(null);
  if (started.current === null && coreVersion !== null && coreVersion !== undefined) {
    started.current = coreVersion;
  }
  return pageIsStale(started.current, coreVersion);
}

/**
 * The toast that offers the reload. Sticky and never reloads by itself: typed text would be
 * lost. Closed, it stays closed (the key is stable and the condition lasts).
 */
export function reloadToast(onReload: () => void): Toast {
  return {
    key: "client-reload",
    tone: "info",
    title: t("updates.reload.title"),
    body: (
      <>
        {t("updates.reload.body")}{" "}
        <button type="button" className="toast-copy" onClick={onReload}>
          {t("updates.reload.button")}
        </button>
      </>
    ),
    sticky: true,
    attrs: { "data-banner": "client-reload" },
  };
}
