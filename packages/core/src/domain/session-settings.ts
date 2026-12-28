/**
 * FB-72: what the hub knows about a session's model and effort.
 *
 * - `applied`: the model and effort a session host reported (`ready`, `settings` frames, switch
 *   acks). Memory only; dropped when the host ends.
 * - the chosen effort (stored): Claude Code forgets an effort on resume, so the hub re-applies it
 *   on every host start and continue (`effortForStart`).
 * - the switch records (stored): an effort switch writes nothing to the transcript, so the
 *   conversation shows it from here, merged by time (`settingItems`).
 *
 * Nothing here is conversation content: ids and levels only (AD-18).
 */
import { type ConversationItem, EffortLevel, type Session } from "@agent-hub/contract";
import type { Logger } from "../log.ts";
import type { Db } from "../store/db.ts";
import {
  getChosenEffort,
  insertSettingEvent,
  listSettingEvents,
  type SettingAxis,
  setChosenEffort,
} from "../store/session-settings.ts";

export interface AppliedSettings {
  model: string | null;
  effort: EffortLevel | null;
}

export interface SessionSettingsOptions {
  db: Db;
  log?: Logger;
  now?: () => number;
  /** The session's recorded settings changed (a `session.updated` follows). */
  onChanged?: (sessionId: string) => void;
  /** A switch record was added (open conversations reload to show it). */
  onEvent?: (sessionId: string) => void;
}

/** Model and effort fields of the session wire. */
export type SettingsWire = Pick<Session, "model" | "effort" | "effortSource">;

/** The itemId prefix of a hub switch record; the session's own message uuids never start so. */
export const SETTING_ITEM_PREFIX = "hub-setting-";

export class SessionSettings {
  private readonly options: SessionSettingsOptions;
  private readonly applied = new Map<string, AppliedSettings>();
  /**
   * A model switch sent through the IDE plugin: `from` is the transcript's model when it was
   * sent (taken at the first wire after the send). It shows until the transcript's model changes (the CLI's `/model` rows or the next
   * assistant reply), so a later switch made in PhpStorm is not shadowed. Memory only.
   */
  private readonly pending = new Map<string, { from: string | null | undefined; to: string }>();
  /** Chosen efforts read from the store (`null` = none); the table is the truth. */
  private readonly chosen = new Map<string, EffortLevel | null>();
  private readonly now: () => number;

  constructor(options: SessionSettingsOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  /** The effort the user chose in the hub, or null. */
  chosenEffort(sessionId: string): EffortLevel | null {
    if (!this.chosen.has(sessionId)) {
      let level: EffortLevel | null = null;
      try {
        level = getChosenEffort(this.options.db, sessionId);
      } catch (error) {
        this.options.log?.warn("settings_read_failed", { name: nameOf(error) });
      }
      this.chosen.set(sessionId, level);
    }
    return this.chosen.get(sessionId) ?? null;
  }

  /** What a host last reported for the session, or undefined. */
  appliedOf(sessionId: string): AppliedSettings | undefined {
    return this.applied.get(sessionId);
  }

  /** A host reported what the SDK applies (`ready`, `settings`, a switch ack). */
  hostReported(sessionId: string, applied: AppliedSettings): void {
    const before = this.applied.get(sessionId);
    this.applied.set(sessionId, applied);
    if (before?.model === applied.model && before?.effort === applied.effort) return;
    this.options.onChanged?.(sessionId);
  }

  /** FB-72: the hub switched a plugin-held session's model (the plugin reports nothing back). */
  pluginModelSent(sessionId: string, to: string): void {
    this.pending.set(sessionId, { from: undefined, to });
    this.options.onChanged?.(sessionId);
  }

  /** The host is gone: what it reported no longer holds. */
  hostEnded(sessionId: string): void {
    if (this.applied.delete(sessionId)) this.options.onChanged?.(sessionId);
  }

  /**
   * The effort to start (or resume) a host with: an explicit choice of this call wins and is
   * stored; otherwise the stored one. A changed explicit choice is recorded as a switch, at `at`
   * when given (the start it belongs to, so the switch stands before that run's messages).
   */
  effortForStart(
    sessionId: string,
    explicit: EffortLevel | undefined,
    deviceId: string | null = null,
    at?: number,
  ): EffortLevel | undefined {
    const stored = this.chosenEffort(sessionId);
    if (explicit === undefined) return stored ?? undefined;
    if (explicit !== stored) this.chooseEffort(sessionId, explicit, stored, deviceId, true, at);
    return explicit;
  }

  /**
   * Stores the effort the hub applied. `record` adds the switch to the conversation (a launch's
   * own choice is not a switch).
   */
  chooseEffort(
    sessionId: string,
    level: EffortLevel | null,
    previous: EffortLevel | null,
    deviceId: string | null,
    record: boolean,
    at: number = this.now(),
  ): void {
    setChosenEffort(this.options.db, sessionId, level, at);
    this.chosen.set(sessionId, level);
    if (record && previous !== level) {
      this.recordEvent(sessionId, "effort", previous, level, deviceId, at);
    }
    this.options.onChanged?.(sessionId);
  }

  /** A launch's own effort: stored, not a switch. */
  launched(sessionId: string, effort: EffortLevel | undefined): void {
    if (effort === undefined || this.chosenEffort(sessionId) === effort) return;
    try {
      this.chooseEffort(sessionId, effort, null, null, false);
    } catch (error) {
      this.options.log?.warn("settings_write_failed", { sessionId, name: nameOf(error) });
    }
  }

  /** The hub switched the model: the transcript holds the row, this relabels it as the hub's. */
  recordModel(
    sessionId: string,
    from: string | null,
    to: string | null,
    deviceId: string | null,
  ): void {
    try {
      this.recordEvent(sessionId, "model", from, to, deviceId, this.now());
    } catch (error) {
      this.options.log?.warn("settings_write_failed", { sessionId, name: nameOf(error) });
    }
  }

  /** FB-110: the hub switched the permission mode; the conversation shows it from here. */
  recordPermissionMode(
    sessionId: string,
    from: string | null,
    to: string,
    deviceId: string | null,
  ): void {
    try {
      this.recordEvent(sessionId, "permissionMode", from, to, deviceId, this.now());
    } catch (error) {
      this.options.log?.warn("settings_write_failed", { sessionId, name: nameOf(error) });
    }
  }

  private recordEvent(
    sessionId: string,
    axis: SettingAxis,
    from: string | null,
    to: string | null,
    deviceId: string | null,
    at: number,
  ): void {
    insertSettingEvent(this.options.db, { sessionId, at, axis, from, to, deviceId });
    this.options.onEvent?.(sessionId);
  }

  /**
   * The wire fields. Model: the host's applied one, else the model of the transcript's latest
   * assistant message (`transcriptModel`). Effort: the host's applied one, else the stored choice,
   * else the latest assistant row's (`transcriptEffort`).
   */
  wire(
    sessionId: string,
    transcriptModel: string | null,
    transcriptEffort: string | null,
    modelName: (id: string) => string,
  ): SettingsWire {
    const applied = this.applied.get(sessionId);
    const chosen = this.chosenEffort(sessionId);
    const pending = this.pending.get(sessionId);
    if (pending && pending.from === undefined) pending.from = transcriptModel;
    if (pending && pending.from !== transcriptModel) this.pending.delete(sessionId);
    const model =
      applied?.model ??
      (pending && pending.from === transcriptModel ? pending.to : transcriptModel);
    return {
      model: model === null ? null : { value: model, displayName: modelName(model) },
      // With no host: the stored choice, else the effort the latest turn ran with (read-only).
      effort: applied
        ? (applied.effort ?? chosen)
        : (chosen ?? EffortLevel.safeParse(transcriptEffort).data ?? null),
      effortSource: chosen !== null ? "chosen" : "default",
    };
  }

  /** The session's own switch records as conversation items (oldest first). */
  settingItems(sessionId: string): ConversationItem[] {
    let rows: ReturnType<typeof listSettingEvents>;
    try {
      rows = listSettingEvents(this.options.db, sessionId);
    } catch (error) {
      this.options.log?.warn("settings_read_failed", { name: nameOf(error) });
      return [];
    }
    return rows.map((row) => ({
      itemId: `${SETTING_ITEM_PREFIX}${row.id}:0`,
      kind: "setting_change",
      at: new Date(row.at).toISOString(),
      agentId: null,
      parentToolUseId: null,
      cut: false,
      ...(row.axis === "permissionMode"
        ? {
            permissionChange: {
              from: row.from,
              to: row.to ?? "default",
              source: "hub" as const,
              deviceId: row.deviceId,
            },
          }
        : {
            setting: {
              axis: row.axis,
              from: row.from,
              to: row.to,
              source: "hub" as const,
              deviceId: row.deviceId,
            },
          }),
    }));
  }
}

function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

/** A hub model switch and the transcript row it wrote are the same switch within this window. */
const MODEL_MATCH_MS = 10_000;

/** Alias and full id of one family agree (`sonnet` / `claude-sonnet-5-5`); unknown values agree. */
function modelsAgree(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return true;
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  return x.includes(y) || y.includes(x);
}

/**
 * Merges the hub's own setting records into the transcript's items by time. An effort record
 * becomes an item (the transcript has no row for it). A model record that matches the transcript's
 * `/model` row it caused only relabels that row (`source: "hub"`, the device), so one switch shows
 * once; each record claims the nearest unclaimed row within `MODEL_MATCH_MS` whose `to` agrees
 * (time only when a value is missing). Claude Code buffers those rows until the next turn starts
 * (and drops them if the CLI ends first), so an unmatched model record shows standalone like an
 * effort one. A hub item goes before the first transcript item that is later than it; items
 * without a time keep their place.
 */
export function mergeSettingItems(
  items: readonly ConversationItem[],
  extra: readonly ConversationItem[],
): ConversationItem[] {
  if (extra.length === 0) return [...items];
  const merged = [...items];
  const claimed = new Set<number>();
  const fresh: ConversationItem[] = [];
  for (const record of extra) {
    if (record.setting?.axis !== "model") {
      fresh.push(record);
      continue;
    }
    const at = record.at === null ? Number.NaN : Date.parse(record.at);
    let index = -1;
    let best = Number.POSITIVE_INFINITY;
    merged.forEach((item, i) => {
      if (claimed.has(i) || item.kind !== "setting_change" || item.setting?.axis !== "model")
        return;
      if (item.at === null || !modelsAgree(item.setting.to, record.setting?.to)) return;
      const gap = Math.abs(Date.parse(item.at) - at);
      if (gap <= MODEL_MATCH_MS && gap < best) {
        best = gap;
        index = i;
      }
    });
    const row = merged[index];
    if (index < 0 || row?.setting === undefined) {
      fresh.push(record);
      continue;
    }
    claimed.add(index);
    merged[index] = {
      ...row,
      setting: { ...row.setting, source: "hub", deviceId: record.setting.deviceId ?? null },
    };
  }
  for (const item of fresh) {
    const at = item.at === null ? Number.POSITIVE_INFINITY : Date.parse(item.at);
    let index = merged.length;
    for (let i = merged.length - 1; i >= 0; i -= 1) {
      const other = merged[i]?.at;
      if (other === null || other === undefined) continue;
      if (Date.parse(other) <= at) break;
      index = i;
    }
    merged.splice(index, 0, item);
  }
  return merged;
}
