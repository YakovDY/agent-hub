/**
 * FB-68: the models and effort levels at a project's root, for the launch form's pickers.
 *
 * Read from Claude Code itself, never from a project file: the FB-24 listing run (a no-turn
 * Agent SDK `query()` at the root) also reads `initializationResult().models` and
 * `getSettings().applied` (the resolved model and the effort Claude Code would apply), and
 * hands both here through `onProject`. So one process serves commands and models, and the
 * result is cached per cwd next to the command list; `get` starts a listing only through the
 * commands service (single in-flight run, timeout and failure backoff stay there).
 */
import type { ProjectModel, ProjectModels } from "@agent-hub/contract";
import { EffortLevel } from "@agent-hub/contract";

/** The raw pieces one listing run reports. */
export interface RawProjectModels {
  models: unknown;
  /** `getSettings().applied`; absent when the SDK could not report it. */
  applied?: unknown;
  /** FB-95: false when the project's own settings were not loaded (its default may differ). */
  full?: boolean;
}

/** A little over the commands cache TTL, so a hit there never finds the models already gone. */
export const MODELS_CACHE_TTL_MS = 11 * 60_000;
const CWDS_MAX = 200;

function obj(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function effortOf(value: unknown): EffortLevel | null {
  const parsed = EffortLevel.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The picker list. The `default` alias row is dropped (it is "no model argument": the form's
 * first option). The default model is the first remaining row whose `resolvedModel` equals the
 * model Claude Code applies at that root; none when nothing matches.
 */
export function deriveProjectModels(raw: RawProjectModels): {
  models: ProjectModel[];
  defaultEffort: EffortLevel | null;
  /** FB-72: display names by resolved model id (`claude-opus-5-5`), for a session's applied model. */
  resolvedNames: Record<string, string>;
} {
  const applied = obj(raw.applied);
  const appliedModel = typeof applied?.model === "string" ? applied.model : null;
  const rows = Array.isArray(raw.models) ? raw.models : [];
  const models: ProjectModel[] = [];
  const resolvedNames: Record<string, string> = {};
  let defaultTaken = false;
  for (const item of rows) {
    const row = obj(item);
    if (row === null || typeof row.value !== "string" || row.value === "") continue;
    if (row.value === "default") continue;
    const levels = Array.isArray(row.supportedEffortLevels) ? row.supportedEffortLevels : [];
    const effortLevels =
      row.supportsEffort === false
        ? []
        : levels.map(effortOf).filter((level): level is EffortLevel => level !== null);
    const isDefault = !defaultTaken && appliedModel !== null && row.resolvedModel === appliedModel;
    if (isDefault) defaultTaken = true;
    if (typeof row.resolvedModel === "string" && typeof row.displayName === "string") {
      resolvedNames[row.resolvedModel] ??= row.displayName;
    }
    models.push({
      value: row.value,
      displayName: typeof row.displayName === "string" ? row.displayName : row.value,
      ...(typeof row.description === "string" ? { description: row.description } : {}),
      isDefault,
      effortLevels,
    });
  }
  return { models, defaultEffort: effortOf(applied?.effort), resolvedNames };
}

export interface ProjectModelsServiceOptions {
  /** Starts (or reuses) the listing run at `cwd`; it reports through `record`. */
  warm: (cwd: string, refresh?: boolean, full?: boolean) => Promise<unknown>;
  ttlMs?: number;
  now?: () => number;
}

interface Held {
  models: ProjectModel[];
  defaultEffort: EffortLevel | null;
  resolvedNames: Record<string, string>;
  fetchedAt: number;
  full: boolean;
}

export class ProjectModelsService {
  private readonly cache = new Map<string, Held>();
  private readonly now: () => number;
  private readonly ttl: number;
  private readonly warm: (cwd: string, refresh?: boolean, full?: boolean) => Promise<unknown>;

  constructor(options: ProjectModelsServiceOptions) {
    this.warm = options.warm;
    this.now = options.now ?? Date.now;
    this.ttl = options.ttlMs ?? MODELS_CACHE_TTL_MS;
  }

  /** A listing run at `cwd` reported its models (called by the SDK listing). */
  record(cwd: string, raw: RawProjectModels): void {
    const derived = deriveProjectModels(raw);
    this.cache.delete(cwd);
    this.cache.set(cwd, { ...derived, fetchedAt: this.now(), full: raw.full !== false });
    while (this.cache.size > CWDS_MAX) {
      const oldest = this.cache.keys().next();
      if (oldest.done) break;
      this.cache.delete(oldest.value);
    }
  }

  /**
   * FB-72: the display name of a model id at `cwd` from the cached list (no listing run): a row
   * whose resolved id or alias is `id`, else `id` itself. FB-103: a name the list of `cwd` lacks
   * may come from the cached list of the project's `root`.
   */
  displayName(cwd: string, id: string, root?: string): string {
    return this.heldName(cwd, id) ?? (root ? this.heldName(root, id) : undefined) ?? id;
  }

  private heldName(cwd: string, id: string): string | undefined {
    const held = this.cache.get(cwd);
    return held?.resolvedNames[id] ?? held?.models.find((model) => model.value === id)?.displayName;
  }

  /** `refresh` (FB-84, a user's retry): list again now, whatever the cache or back-off hold. */
  async get(
    cwd: string,
    options: { refresh?: boolean; full?: boolean } = {},
  ): Promise<ProjectModels> {
    const refresh = options.refresh === true;
    const fresh = (): Held | null => {
      const held = this.cache.get(cwd);
      // FB-95: a list read before the folder was trusted does not know the project's default.
      if (held === undefined || (options.full === true && !held.full)) return null;
      return this.now() - held.fetchedAt < this.ttl ? held : null;
    };
    let held = refresh ? null : fresh();
    let source: "cache" | "listing" = "cache";
    if (held === null) {
      await this.warm(cwd, refresh, options.full === true).catch(() => undefined);
      held = fresh();
      source = "listing";
      // FB-84: a failed listing run answers the stale list (good, only old) instead of none.
      if (held === null) {
        held = this.cache.get(cwd) ?? null;
        source = "cache";
      }
    }
    if (held === null || held.models.length === 0) {
      return { source: "none", fetchedAt: null, models: [], defaultEffort: null };
    }
    return {
      source,
      fetchedAt: new Date(held.fetchedAt).toISOString(),
      models: held.models,
      defaultEffort: held.defaultEffort,
    };
  }
}
