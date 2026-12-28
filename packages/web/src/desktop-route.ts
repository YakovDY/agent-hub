import { parseHistoryPath } from "./pages/HistoryPage.tsx";
import {
  parseAttentionPath,
  parseConversationPath,
  parseLaunchPath,
  parseViewerPath,
} from "./router.ts";

export type SidebarKind =
  | "home"
  | "conversation"
  | "settings"
  | "metrics"
  | "attention"
  | "launch"
  | "history";

/**
 * Which desktop layout a path gets (R1; AD-82, AD-96): the artifact viewer and `/pair` stay
 * full-page without the meadow; every other route shows its content in the sidebar beside the
 * meadow.
 */
export type DesktopRoute = { layout: "full" } | { layout: "hub"; sidebar: SidebarKind };

export function desktopRoute(path: string, search: string): DesktopRoute {
  if (path === "/pair") return { layout: "full" };
  if (path === "/settings") return { layout: "hub", sidebar: "settings" };
  if (path === "/metrics") return { layout: "hub", sidebar: "metrics" };
  if (parseViewerPath(path, search) !== null) return { layout: "full" };
  if (parseAttentionPath(path) !== null) return { layout: "hub", sidebar: "attention" };
  if (path === "/launch" || parseLaunchPath(path) !== null)
    return { layout: "hub", sidebar: "launch" };
  if (parseHistoryPath(path) !== null) return { layout: "hub", sidebar: "history" };
  if (parseConversationPath(path) !== null) return { layout: "hub", sidebar: "conversation" };
  return { layout: "hub", sidebar: "home" };
}
