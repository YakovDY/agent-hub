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

/** The list of a project, from memory for a minute; a failed read is not kept. */
export function loadProjectModels(projectId: string): Promise<ProjectModels> {
  const held = cache.get(projectId);
  if (held && Date.now() - held.at < KEEP_MS) return held.promise;
  const promise = auth.authed((token) => getProjectModels(token, projectId));
  cache.set(projectId, { at: Date.now(), promise });
  promise.catch(() => {
    if (cache.get(projectId)?.promise === promise) cache.delete(projectId);
  });
  return promise;
}

/** Drops the kept list (the chip's "Спробувати ще"). */
export function forgetProjectModels(projectId: string): void {
  cache.delete(projectId);
}

/** How the conversation's setting-change items name models and the default effort. */
export const SettingNamesContext = createContext<SettingNames>(PLAIN_NAMES);

export function useSettingNames(): SettingNames {
  return useContext(SettingNamesContext);
}

/** The names for a project's items; plain ids until (or unless) its list arrives. */
export function useProjectSettingNames(
  projectId: string | undefined,
  load: (projectId: string) => Promise<ProjectModels> = loadProjectModels,
): SettingNames {
  const [models, setModels] = useState<ProjectModels | null>(null);
  useEffect(() => {
    if (projectId === undefined) return;
    let live = true;
    load(projectId).then(
      (list) => live && setModels(list.source === "none" ? null : list),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projectId, load]);
  return settingNamesOf(models);
}
