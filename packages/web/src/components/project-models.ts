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
const cache = new Map<string, { at: number; promise: Promise<ProjectModels> }>();

const cacheKey = (projectId: string, provider: string | undefined) =>
  `${projectId}|${provider ?? ""}`;

/**
 * The list of a project, from memory for a minute; a failed read is not kept. `provider` (FB-49)
 * picks the agent; absent for a core without providers (the request is then unchanged).
 */
export function loadProjectModels(projectId: string, provider?: string): Promise<ProjectModels> {
  const key = cacheKey(projectId, provider);
  const held = cache.get(key);
  if (held && Date.now() - held.at < KEEP_MS) return held.promise;
  const promise = auth.authed((token) => getProjectModels(token, projectId, undefined, provider));
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => {
    if (cache.get(key)?.promise === promise) cache.delete(key);
  });
  return promise;
}

/** Drops the kept list (the chip's "Спробувати ще"). */
export function forgetProjectModels(projectId: string, provider?: string): void {
  cache.delete(cacheKey(projectId, provider));
}

/** How the conversation's setting-change items name models and the default effort. */
export const SettingNamesContext = createContext<SettingNames>(PLAIN_NAMES);

export function useSettingNames(): SettingNames {
  return useContext(SettingNamesContext);
}

/** The names for a project's items; plain ids until (or unless) its list arrives. */
export function useProjectSettingNames(
  projectId: string | undefined,
  load: (projectId: string, provider?: string) => Promise<ProjectModels> = loadProjectModels,
  provider?: string,
): SettingNames {
  const [models, setModels] = useState<ProjectModels | null>(null);
  useEffect(() => {
    if (projectId === undefined) return;
    let live = true;
    load(projectId, provider).then(
      (list) => live && setModels(list.source === "none" ? null : list),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projectId, load, provider]);
  return settingNamesOf(models);
}
