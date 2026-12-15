/**
 * FB-28: the per-device choice between the phone layout (`/m/…`) and the desktop layout, kept in
 * `localStorage` (a convenience, never state the hub needs). Pure helpers; the browser is passed in.
 */
import {
  launchPath,
  parseAttentionPath,
  parseConversationPath,
  parseLaunchPath,
} from "../router.ts";
import { PHONE_METRICS_PATH, parsePhonePath, phoneHistoryPath, phoneLaunchPath } from "./routes.ts";

export type Layout = "phone" | "desktop";

export const LAYOUT_KEY = "agent-hub.layout";

/** The part of `Storage` used here, so tests pass a fake that can throw. */
export type LayoutStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): LayoutStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The stored layout; the phone layout when nothing is stored or storage cannot be read. */
export function readLayout(storage: LayoutStorage | null = browserStorage()): Layout {
  try {
    return storage?.getItem(LAYOUT_KEY) === "desktop" ? "desktop" : "phone";
  } catch {
    return "phone";
  }
}

/** Stores the layout; a blocked storage only costs the memory of the choice. */
export function writeLayout(
  layout: Layout,
  storage: LayoutStorage | null = browserStorage(),
): void {
  try {
    storage?.setItem(LAYOUT_KEY, layout);
  } catch {
    // Private window or blocked site data: the switch still works for this page load.
  }
}

/** The desktop route that shows what the phone route `path` shows (home when none does). */
export function desktopCounterpart(path: string): string {
  const route = parsePhonePath(path);
  if (route.kind === "session") return `/sessions/${encodeURIComponent(route.sessionId)}`;
  if (route.kind === "request") return `/attention/${encodeURIComponent(route.attentionId)}`;
  if (route.kind === "settings") return "/settings";
  if (route.kind === "metrics") return "/metrics";
  if (route.kind === "launch") return launchPath(route.projectId);
  if (route.kind === "history") return `/projects/${encodeURIComponent(route.projectId)}/history`;
  return "/";
}

/** The phone route that shows what the desktop route `path` shows (the Attention tab when none). */
export function phoneCounterpart(path: string): string {
  const conversation = parseConversationPath(path);
  if (conversation) return `/m/s/${encodeURIComponent(conversation.sessionId)}`;
  const attention = parseAttentionPath(path);
  if (attention?.attentionId) return `/m/a/${encodeURIComponent(attention.attentionId)}`;
  if (path === "/settings") return "/m/settings";
  if (path === "/metrics") return PHONE_METRICS_PATH;
  const launch = parseLaunchPath(path);
  if (launch) return phoneLaunchPath(launch);
  const history = /^\/projects\/([^/]+)\/history\/?$/.exec(path)?.[1];
  if (history) {
    try {
      return phoneHistoryPath(decodeURIComponent(history));
    } catch {
      return "/m/";
    }
  }
  return "/m/";
}

/** Where the toggle goes from `path`: the other layout's route. */
export function switchTarget(path: string, from: Layout): string {
  return from === "phone" ? desktopCounterpart(path) : phoneCounterpart(path);
}

/** Pairing pages are never moved between layouts. */
function isPairPath(path: string): boolean {
  return path === "/pair" || path === "/m/pair";
}

/**
 * Where a page at `path` must move to, or `null` to stay. The phone layout moves to the desktop
 * one when the preference says so; the desktop layout moves to the phone one only on a phone,
 * so a real desktop device is never sent to `/m/`.
 */
export function layoutRedirect(input: {
  path: string;
  preference: Layout;
  isPhone: boolean;
}): string | null {
  const { path, preference, isPhone } = input;
  if (isPairPath(path)) return null;
  const onPhoneLayout = path === "/m" || path.startsWith("/m/");
  if (onPhoneLayout && preference === "desktop") return desktopCounterpart(path);
  if (!onPhoneLayout && preference === "phone" && isPhone) return phoneCounterpart(path);
  return null;
}
