/**
 * The session hosts the hub started, as the Claude plugin keeps them in its own storage
 * (FB-49 P4b-3, AD-104/105): one key `host/<sessionId>` per host that has not ended, holding
 * `{hostPid, claudePid, socketPath, origin, startedAt, startTime}`. A key is put when the launcher's host
 * says `ready` (on win32 pipes: right after spawn, before the spec is written, with `claudePid`
 * and `startTime` null, completed later), deleted when the host ends, and read at boot (relink) and by the host watcher.
 * Metadata only (AD-18).
 */
import type { PluginStorage } from "./storage.ts";

export const HOST_KEY_PREFIX = "host/";

export interface HostRecord {
  hostPid: number;
  claudePid: number | null;
  socketPath: string;
  origin: "launch" | "continue";
  startedAt: number;
  /**
   * The host process's start time (opaque, compared by equality only): with `hostPid` it
   * identifies the process, since a bare pid can be reused. Null in a record of the previous
   * build or when the OS would not say; the field is additive, the previous build ignores it.
   */
  startTime: string | null;
}

export interface OpenHostRecord extends HostRecord {
  sessionId: string;
}

const keyOf = (sessionId: string): string => `${HOST_KEY_PREFIX}${sessionId}`;

/** The record a stored value says, or null when it is not a well-formed host record. */
function parseRecord(value: unknown): HostRecord | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const { hostPid, claudePid, socketPath, origin, startedAt } = raw;
  if (typeof hostPid !== "number" || !Number.isInteger(hostPid) || hostPid <= 0) return null;
  if (
    claudePid !== null &&
    (typeof claudePid !== "number" || !Number.isInteger(claudePid) || claudePid <= 0)
  ) {
    return null;
  }
  if (typeof socketPath !== "string" || socketPath.length === 0) return null;
  if (origin !== "launch" && origin !== "continue") return null;
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return null;
  const startTime =
    typeof raw.startTime === "string" && raw.startTime.length > 0 ? raw.startTime : null;
  return { hostPid, claudePid, socketPath, origin, startedAt, startTime };
}

export class HostStore {
  private readonly storage: PluginStorage;

  constructor(storage: PluginStorage) {
    this.storage = storage;
  }

  /** Records a started host; a later host of the same session replaces the record. */
  put(sessionId: string, record: HostRecord): void {
    this.storage.put(keyOf(sessionId), {
      hostPid: record.hostPid,
      claudePid: record.claudePid,
      socketPath: record.socketPath,
      origin: record.origin,
      startedAt: record.startedAt,
      startTime: record.startTime,
    });
  }

  /**
   * Gives a record without a start time the one just read. Does nothing when the record is
   * gone, already has one, or no longer names `hostPid` (a newer host replaced it).
   */
  backfillStartTime(sessionId: string, hostPid: number, startTime: string): boolean {
    const record = this.get(sessionId);
    if (!record || record.startTime !== null || record.hostPid !== hostPid) return false;
    this.put(sessionId, { ...record, startTime });
    return true;
  }

  get(sessionId: string): HostRecord | null {
    return parseRecord(this.storage.get(keyOf(sessionId)));
  }

  /** Deletes the record; true when there was one. */
  end(sessionId: string): boolean {
    const key = keyOf(sessionId);
    if (this.storage.get(key) === undefined) return false;
    this.storage.delete(key);
    return true;
  }

  /** The well-formed records, oldest first. */
  open(): OpenHostRecord[] {
    const records: OpenHostRecord[] = [];
    for (const key of this.storage.keys(HOST_KEY_PREFIX)) {
      const record = parseRecord(this.storage.get(key));
      if (record) records.push({ sessionId: key.slice(HOST_KEY_PREFIX.length), ...record });
    }
    return records.sort((a, b) => a.startedAt - b.startedAt);
  }

  /**
   * Drops the records of sessions not in `sessionIds` (the core's seed: the stand-in for the old
   * foreign-key cascade) and every malformed one; returns the number of keys deleted.
   * `stillRuns` (win32): a record of a session the core does not hold is kept while its host
   * runs, because the record is the only way to find that host again (POSIX finds it by its
   * socket file).
   */
  keepOnly(
    sessionIds: Iterable<string>,
    stillRuns?: (sessionId: string, record: HostRecord) => boolean,
  ): number {
    const keep = new Set(sessionIds);
    let dropped = 0;
    for (const key of this.storage.keys(HOST_KEY_PREFIX)) {
      const sessionId = key.slice(HOST_KEY_PREFIX.length);
      const record = parseRecord(this.storage.get(key));
      if (record !== null && (keep.has(sessionId) || stillRuns?.(sessionId, record) === true)) {
        continue;
      }
      this.storage.delete(key);
      dropped += 1;
    }
    return dropped;
  }
}
