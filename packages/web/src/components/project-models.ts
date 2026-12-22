/**
 * FB-72 S2b: the project's model list as the conversation view needs it, read once per project
 * and shared by the composer chip and the setting-change items (the core caches per cwd too).
 */
import type { ProjectModels } from "@agent-hub/contract";
import { createContext, useContext, useEffect, useState } from "react";
import { getProjectModels } from "../api/session-commands.ts";
import { session as auth } from "../auth/session.ts";
import { PLAIN_NAMES, type SettingNames, settingNamesOf } from "./composer-chip-model.ts";

const KEEP_MS = 60_000;
/** FB-84: the core skips a failed project for 30 s; the automatic retry waits a little longer. */
export const AUTO_RETRY_MS = 31_000;
/** FB-84: automatic retries of a failed list per view. */
export const AUTO_RETRY_MAX = 3;
const cache = new Map<string, { at: number; promise: Promise<ProjectModels> }>();

/** `sessionId` (FB-83 R7): a computer's project, whose lists differ by the session's agent. */
const cacheKey = (projectId: string, provider: string | undefined, sessionId?: string) =>
  `${projectId}|${provider ?? ""}${sessionId === undefined ? "" : `|${sessionId}`}`;

/**
 * The list of a project, from memory for a minute; a failed read and a `source: "none"` answer
 * (the core's failed listing, FB-84) are not kept. `provider` (FB-49)
 * picks the agent; absent for a core without providers (the request is then unchanged).
 */
export function loadProjectModels(
  projectId: string,
  provider?: string,
  refresh = false,
  sessionId?: string,
): Promise<ProjectModels> {
  const key = cacheKey(projectId, provider, sessionId);
  const held = cache.get(key);
  if (!refresh && held && Date.now() - held.at < KEEP_MS) return held.promise;
  const promise = auth.authed((token) =>
    getProjectModels(token, projectId, undefined, provider, refresh, { sessionId }),
  );
  cache.set(key, { at: Date.now(), promise });
  const drop = () => {
    if (cache.get(key)?.promise === promise) cache.delete(key);
  };
  promise.then((list) => {
    if (list.source === "none") drop();
    else announce(key, list);
  }, drop);
  return promise;
}

const listeners = new Map<string, Set<(list: ProjectModels) => void>>();

/** FB-84: calls `fn` when a good list of the project arrives (any reader's retry recovers all). */
export function subscribeProjectModels(
  projectId: string,
  provider: string | undefined,
  fn: (list: ProjectModels) => void,
  sessionId?: string,
): () => void {
  const key = cacheKey(projectId, provider, sessionId);
  const set = listeners.get(key) ?? new Set();
  set.add(fn);
  listeners.set(key, set);
  return () => {
    set.delete(fn);
    if (set.size === 0 && listeners.get(key) === set) listeners.delete(key);
  };
}

function announce(key: string, list: ProjectModels): void {
  for (const fn of [...(listeners.get(key) ?? [])]) fn(list);
}

/** What the retry timer needs from the page; the default is the document. */
export interface RetryEnv {
  isVisible: () => boolean;
  /** Calls `fn` once when the page becomes visible; returns the cancel function. */
  onceVisible: (fn: () => void) => () => void;
}

const documentEnv: RetryEnv = {
  isVisible: () => document.visibilityState !== "hidden",
  onceVisible: (fn) => {
    const listener = () => {
      if (document.visibilityState === "hidden") return;
      document.removeEventListener("visibilitychange", listener);
      fn();
    };
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
  },
};

/**
 * FB-84: arms one automatic retry of a failed list, `AUTO_RETRY_MS` from now, unless `tries`
 * reached `AUTO_RETRY_MAX`. A timer that fires while the page is hidden waits for the page to
 * become visible, then retries. Returns the cancel function (timer and listener), or null when
 * no retry is armed.
 */
export function armAutoRetry(
  tries: number,
  retry: () => void,
  env: RetryEnv = documentEnv,
): (() => void) | null {
  if (tries >= AUTO_RETRY_MAX) return null;
  let cancelVisible: (() => void) | null = null;
  const timer = setTimeout(() => {
    if (env.isVisible()) retry();
    else cancelVisible = env.onceVisible(retry);
  }, AUTO_RETRY_MS);
  return () => {
    clearTimeout(timer);
    cancelVisible?.();
  };
}

/**
 * The chip's automatic retry as a plain function (the effect body): while the list is `failed`
 * and the chip is `enabled`, arms one retry that counts a try, drops the kept answer and asks
 * again. The returned cleanup runs on unmount, on a change of project or provider and when the
 * list stops being failed.
 */
export function watchFailedList(options: {
  enabled: boolean;
  failed: boolean;
  tries: number;
  projectId: string;
  provider: string | undefined;
  sessionId?: string | undefined;
  countTry: () => void;
  reload: () => void;
  env?: RetryEnv;
}): (() => void) | undefined {
  if (!options.enabled || !options.failed) return undefined;
  return (
    armAutoRetry(
      options.tries,
      () => {
        options.countTry();
        forgetProjectModels(options.projectId, options.provider, options.sessionId);
        options.reload();
      },
      options.env,
    ) ?? undefined
  );
}

/** Opening the picker on a failed list asks again (not counted as an automatic try). */
export function retryOnOpen(options: {
  failed: boolean;
  projectId: string;
  provider: string | undefined;
  sessionId?: string | undefined;
  reload: () => void;
}): void {
  if (!options.failed) return;
  forgetProjectModels(options.projectId, options.provider, options.sessionId);
  options.reload();
}

/** Drops the kept list (the chip's "Спробувати ще"). */
export function forgetProjectModels(
  projectId: string,
  provider?: string,
  sessionId?: string,
): void {
  cache.delete(cacheKey(projectId, provider, sessionId));
}

/** How the conversation's setting-change items name models and the default effort. */
export const SettingNamesContext = createContext<SettingNames>(PLAIN_NAMES);

export function useSettingNames(): SettingNames {
  return useContext(SettingNamesContext);
}

/** The names for a project's items; plain ids until (or unless) its list arrives. */
export function useProjectSettingNames(
  projectId: string | undefined,
  load: (
    projectId: string,
    provider?: string,
    refresh?: boolean,
    sessionId?: string,
  ) => Promise<ProjectModels> = loadProjectModels,
  provider?: string,
  sessionId?: string,
): SettingNames {
  const [models, setModels] = useState<ProjectModels | null>(null);
  useEffect(() => {
    if (projectId === undefined) return;
    let live = true;
    const read =
      sessionId === undefined
        ? load(projectId, provider)
        : load(projectId, provider, false, sessionId);
    read.then(
      (list) => live && setModels(list.source === "none" ? null : list),
      () => {},
    );
    // A later good answer (the chip's retry, another reader) reaches these names too (FB-84).
    const off = subscribeProjectModels(
      projectId,
      provider,
      (list) => live && setModels(list),
      sessionId,
    );
    return () => {
      live = false;
      off();
    };
  }, [projectId, load, provider, sessionId]);
  return settingNamesOf(models);
}
