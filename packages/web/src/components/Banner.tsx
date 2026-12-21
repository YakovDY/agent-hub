import { useEffect, useState } from "react";
import { type PlainKey, t } from "../i18n/uk.ts";
import type { Banner as BannerState } from "../state/roster.ts";
import type { Toast } from "./ToastStack.tsx";

export function bannerText(banner: NonNullable<BannerState>): string {
  switch (banner.kind) {
    case "connecting":
      return t("banner.connecting");
    case "reconnecting":
      return t("banner.reconnecting", { attempt: banner.attempt });
    case "resyncing":
      return t("banner.resyncing");
    case "stale":
      return t("banner.stale");
  }
}

const HINT = {
  connecting: "banner.connecting.hint",
  reconnecting: "banner.reconnecting.hint",
  resyncing: "banner.resyncing.hint",
  stale: "banner.stale.hint",
} as const satisfies Record<NonNullable<BannerState>["kind"], PlainKey>;

/** How bad "stale" is next to any reconnect attempt count (it always counts as worse). */
const STALE_LEVEL = 1000;

/** The connection notice as a toast (FB-25): none while the roster is live and current. */
export function connectionToast(banner: BannerState, updating = false): Toast | null {
  if (banner === null) return null;
  // FB-64: while the hub switches versions the lost link is expected: calmer words, same logic.
  if (updating) {
    return {
      key: "connection",
      tone: "info",
      title: t("updates.connection.title"),
      body: t("updates.connection.body"),
      sticky: true,
      level: 0,
      attrs: { "data-banner": "updating" },
    };
  }
  return {
    key: "connection",
    tone: banner.kind === "connecting" || banner.kind === "resyncing" ? "info" : "warn",
    title: bannerText(banner),
    body: t(HINT[banner.kind]),
    sticky: true,
    level:
      banner.kind === "stale" ? STALE_LEVEL : banner.kind === "reconnecting" ? banner.attempt : 0,
    attrs: { "data-banner": banner.kind },
  };
}

/** The one-off "connection restored" notice. */
export function restoredToast(): Toast {
  return { key: "restored", tone: "info", title: t("toast.reconnected"), sticky: false };
}

export interface RestoredState {
  /** The current outage was bad enough to announce its end (a reconnect, not the first connect). */
  trouble: boolean;
  /** The notice shows (until the next outage). */
  restored: boolean;
}

/** One step of the restored-notice tracker: `down` is the link now, `trouble` its severity. */
export function restoredStep(
  state: RestoredState,
  input: { down: boolean; trouble: boolean },
): RestoredState {
  if (input.down) return { trouble: state.trouble || input.trouble, restored: false };
  return { trouble: false, restored: state.trouble ? true : state.restored };
}

/** True once a link that had real trouble (reconnecting, stale) came back. */
export function useRestored(down: boolean, trouble: boolean): boolean {
  const [state, setState] = useState<RestoredState>({ trouble: false, restored: false });
  useEffect(() => {
    setState((current) => restoredStep(current, { down, trouble }));
  }, [down, trouble]);
  return state.restored;
}

/** Whether the connection banner is a reconnect or a stale roster (worth a "restored" notice). */
export function connectionTrouble(banner: BannerState): boolean {
  return banner !== null && (banner.kind === "reconnecting" || banner.kind === "stale");
}
