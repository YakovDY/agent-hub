import { useSyncExternalStore } from "react";

/** A small History API router: no router dependency (arch-epic Web client). */
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", emit);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function currentPath(): string {
  return typeof window === "undefined" ? "/" : window.location.pathname;
}

/** Goes to `path` (pathname, optionally with `?query` or `#hash`); `replace` keeps history. */
export function navigate(path: string, options: { replace?: boolean } = {}): void {
  const target = new URL(path, window.location.origin);
  const now = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const next = `${target.pathname}${target.search}${target.hash}`;
  if (now === next) return;
  if (options.replace) window.history.replaceState(null, "", next);
  else window.history.pushState(null, "", next);
  emit();
}

/** The current pathname, re-rendering on navigation. */
export function usePath(): string {
  return useSyncExternalStore(subscribe, currentPath, () => "/");
}

const SESSION_ROUTE = /^\/sessions\/([^/]+)\/?$/;
const SUBAGENT_ROUTE = /^\/sessions\/([^/]+)\/subagents\/([^/]+)\/?$/;

function decodePart(part: string | undefined): string | null {
  if (!part) return null;
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

/** `/sessions/:sessionId` or `/sessions/:sessionId/subagents/:agentId`, else null. */
export function parseConversationPath(
  path: string,
): { sessionId: string; agentId: string | null } | null {
  const sub = SUBAGENT_ROUTE.exec(path);
  if (sub) {
    const sessionId = decodePart(sub[1]);
    const agentId = decodePart(sub[2]);
    return sessionId && agentId ? { sessionId, agentId } : null;
  }
  const sessionId = decodePart(SESSION_ROUTE.exec(path)?.[1]);
  return sessionId ? { sessionId, agentId: null } : null;
}

/** `/sessions/:sessionId`: the conversation panel. */
export function sessionPath(sessionId: string): string {
  return `/sessions/${encodeURIComponent(sessionId)}`;
}

/** `/sessions/:sessionId/subagents/:agentId`: a subagent's trace. */
export function subagentPath(sessionId: string, agentId: string): string {
  return `${sessionPath(sessionId)}/subagents/${encodeURIComponent(agentId)}`;
}

const LAUNCH_ROUTE = /^\/projects\/([^/]+)\/launch\/?$/;

/** `/projects/:projectId/launch`: the launch form. */
export function launchPath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/launch`;
}

/** The project id of a launch route, else null. */
export function parseLaunchPath(path: string): string | null {
  return decodePart(LAUNCH_ROUTE.exec(path)?.[1]);
}

const ATTENTION_LIST_ROUTE = /^\/attention\/?$/;
const ATTENTION_ROUTE = /^\/attention\/([^/]+)\/?$/;

/** `/attention`: open requests; `/attention/:attentionId`: one request card. */
export function attentionPath(attentionId?: string): string {
  return attentionId === undefined ? "/attention" : `/attention/${encodeURIComponent(attentionId)}`;
}

/** `{attentionId: null}` for the list, the id for a card, else null (not an attention route). */
export function parseAttentionPath(path: string): { attentionId: string | null } | null {
  if (ATTENTION_LIST_ROUTE.test(path)) return { attentionId: null };
  const match = ATTENTION_ROUTE.exec(path);
  if (!match) return null;
  const attentionId = decodePart(match[1]);
  return attentionId ? { attentionId } : null;
}

function currentSearch(): string {
  return typeof window === "undefined" ? "" : window.location.search;
}

/** The current `?query`, re-rendering on navigation (routes that differ by query only). */
export function useSearch(): string {
  return useSyncExternalStore(subscribe, currentSearch, () => "");
}

const ARTIFACT_ROUTE = /^\/artifacts\/([^/]+)\/?$/;
const FILE_ROUTE = /^\/sessions\/([^/]+)\/file\/?$/;

/**
 * `/artifacts/:artifactId`: the artifact viewer. `?session=` names the session whose list
 * holds the artifact's title and note (the viewer reads them from there).
 */
export function artifactPath(artifactId: string, sessionId?: string): string {
  const base = `/artifacts/${encodeURIComponent(artifactId)}`;
  return sessionId === undefined ? base : `${base}?session=${encodeURIComponent(sessionId)}`;
}

/** `/sessions/:sessionId/file?path=`: a file the conversation mentions, in the same viewer. */
export function sessionFilePath(sessionId: string, path: string): string {
  return `${sessionPath(sessionId)}/file?path=${encodeURIComponent(path)}`;
}

export type ViewerRoute =
  | { kind: "artifact"; artifactId: string; sessionId: string | null }
  | { kind: "file"; sessionId: string; path: string };

/** The viewer route of `path` and its `search`, else null. */
export function parseViewerPath(path: string, search: string): ViewerRoute | null {
  const query = new URLSearchParams(search);
  const artifactId = decodePart(ARTIFACT_ROUTE.exec(path)?.[1]);
  if (artifactId) {
    const sessionId = query.get("session");
    return { kind: "artifact", artifactId, sessionId: sessionId || null };
  }
  const sessionId = decodePart(FILE_ROUTE.exec(path)?.[1]);
  const file = query.get("path");
  if (sessionId && file) return { kind: "file", sessionId, path: file };
  return null;
}

/** Click handler for in-app links: client-side navigation, browser default for modified clicks. */
export function linkTo(path: string) {
  return (event: {
    preventDefault(): void;
    metaKey: boolean;
    ctrlKey: boolean;
    button: number;
  }) => {
    if (event.metaKey || event.ctrlKey || event.button !== 0) return;
    event.preventDefault();
    navigate(path);
  };
}
