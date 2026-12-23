/**
 * The doctor census (`GET /admin/v1/census`, AD-29, AD-35): what the core has seen of its
 * signals, as names only. Hook field names per event, the last poll's row key sets and the
 * unmapped `status` values, the Swttch backends' action names and versions, and the top-level
 * keys of one SDK `listSessions` item of the first registered root. Never paths, titles,
 * prompts, `name` values or tokens. One exception: `projectNames` (registered project names,
 * E06 AD-78) is for doctor's local machine-name comparison and is never printed.
 */
import { type AdminCensus, type Health, toTime } from "@agent-hub/contract";
import type { Logger } from "@agent-hub/platform/log";

/** The SDK read is cut after this long (`history.status: "failing"`). */
export const CENSUS_SDK_TIMEOUT_MS = 5000;
const NAME_MAX = 64;
const NAMES_MAX = 64;
const BACKENDS_MAX = 16;
const VERSION_MAX = 32;

export interface CensusDeps {
  /** `HookCensus.toJSON()`. */
  hookFields: () => Record<string, string[]>;
  /** `AgentsPoller.lastRowKeys`. */
  lastRowKeys: () => { at: number; keySets: string[][] } | null;
  /** `HookCensus.seenJSON()`: last-seen epoch ms per event and field (null: unknown). */
  hookFieldSeen?: () => Record<string, Record<string, number | null>>;
  /** The conversation mapper's unrecognized `{type, subtype}` counts since the core started. */
  unrecognized?: () => Array<{ type: string; subtype: string | null; count: number }>;
  /** The host protocol version the core speaks (`HOST_PROTOCOL_VERSION`). */
  hostProtocol?: number;
  /** `Roster.unknownStatusCensus`. */
  unknownStatuses: () => string[];
  swttchHealth: () => Health["swttch"];
  /** `WatchdogDomain.metaKeys`: key sets of the subagent `meta.json` files read (E04). */
  subagentMetaKeys?: () => string[][];
  /** `meta.swttch_capabilities` as stored (`{"backends": [...]}`), or null. */
  swttchCapabilities: () => string | null;
  /** The first registered root (`listProjects` order), or null. */
  firstRoot: () => string | null;
  /** `sessionKeys` of the transcript adapter (AD-7: the only SDK caller). */
  sessionKeys: (dir: string) => Promise<string[] | null>;
  /** Registered project names (E06, AD-78): doctor compares them with the tunnel name. */
  projectNames?: () => string[];
  log: Logger;
  timeoutMs?: number;
}

function names(values: unknown, max = NAMES_MAX): string[] {
  if (!Array.isArray(values)) return [];
  return values
    .filter((value): value is string => typeof value === "string")
    .filter((value) => value.length > 0 && value.length <= NAME_MAX)
    .slice(0, max);
}

function versionOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cut = value.slice(0, VERSION_MAX);
  return /^[\x20-\x7e]+$/.test(cut) ? cut : null;
}

/** Backends of `meta.swttch_capabilities` without `ownerPid` and `checkedAt`. */
export function censusBackends(raw: string | null): AdminCensus["swttch"]["backends"] {
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const backends = (parsed as { backends?: unknown } | null)?.backends;
  if (!Array.isArray(backends)) return [];
  return backends.slice(0, BACKENDS_MAX).flatMap((backend: unknown) => {
    if (backend === null || typeof backend !== "object") return [];
    const record = backend as Record<string, unknown>;
    return [{ actions: names(record.actions), version: versionOf(record.version) }];
  });
}

class CensusTimeout extends Error {}

function errorCode(error: unknown): string {
  if (error instanceof CensusTimeout) return "timeout";
  return String((error as NodeJS.ErrnoException | null)?.code ?? "unknown");
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CensusTimeout("timeout")), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function historyCensus(deps: CensusDeps): Promise<AdminCensus["history"]> {
  let root: string | null;
  try {
    root = deps.firstRoot();
  } catch (error) {
    deps.log.error("census_history_failed", { code: errorCode(error) });
    return { status: "failing", keys: [] };
  }
  if (root === null) return { status: "no_project", keys: [] };
  try {
    const keys = await withTimeout(deps.sessionKeys(root), deps.timeoutMs ?? CENSUS_SDK_TIMEOUT_MS);
    if (keys === null) return { status: "empty", keys: [] };
    return { status: "ok", keys: names(keys) };
  } catch (error) {
    deps.log.warn("census_history_failed", { code: errorCode(error) });
    return { status: "failing", keys: [] };
  }
}

export async function buildCensus(deps: CensusDeps): Promise<AdminCensus> {
  const hookFields: Record<string, string[]> = {};
  for (const [event, fields] of Object.entries(deps.hookFields())) {
    if (event.length === 0 || event.length > NAME_MAX) continue;
    hookFields[event] = names(fields, 100);
  }
  const last = deps.lastRowKeys();
  const history = await historyCensus(deps);
  const hookFieldSeen: Record<string, Record<string, ReturnType<typeof toTime> | null>> = {};
  for (const [event, fields] of Object.entries(deps.hookFieldSeen?.() ?? {})) {
    if (event.length === 0 || event.length > NAME_MAX) continue;
    const times: Record<string, ReturnType<typeof toTime> | null> = {};
    for (const [name, at] of Object.entries(fields).slice(0, 100)) {
      if (name.length === 0 || name.length > NAME_MAX) continue;
      times[name] = at === null ? null : toTime(at);
    }
    hookFieldSeen[event] = times;
  }
  const unrecognized = (deps.unrecognized?.() ?? []).slice(0, 32).map((entry) => ({
    type: entry.type.slice(0, NAME_MAX),
    subtype: entry.subtype === null ? null : entry.subtype.slice(0, NAME_MAX),
    count: entry.count,
  }));
  return {
    hookFields,
    ...(deps.hookFieldSeen ? { hookFieldSeen } : {}),
    ...(deps.unrecognized ? { conversation: { unrecognized } } : {}),
    ...(deps.hostProtocol === undefined ? {} : { hostProtocol: deps.hostProtocol }),
    poll: {
      at: last === null ? null : toTime(last.at),
      rowKeySets: last === null ? [] : last.keySets.map((keys) => names(keys)),
      unknownStatuses: deps.unknownStatuses(),
    },
    swttch: {
      health: deps.swttchHealth(),
      backends: censusBackends(deps.swttchCapabilities()),
    },
    ...(deps.projectNames ? { projectNames: names(deps.projectNames(), 200) } : {}),
    subagentMetaKeys: (deps.subagentMetaKeys?.() ?? []).map((keys) => names(keys, 100)),
    history,
  };
}
