/**
 * FB-110: the last permission mode seen of each session, in the plugin's storage, so a session
 * that ended (or one no hook has spoken for since a core restart) still shows its mode. Mode
 * names and session ids only; the newest `KEPT` sessions.
 */
import type { PluginStorage } from "./storage.ts";

export const PERMISSION_MODES_KEY = "permissionModes";
const KEPT = 200;

export class PermissionModes {
  private readonly storage: PluginStorage;
  /** Read once, on first use (`welcome.storage` is loaded by then). */
  private map: Map<string, string> | null = null;

  constructor(storage: PluginStorage) {
    this.storage = storage;
  }

  get(sessionId: string): string | null {
    return this.modes().get(sessionId) ?? null;
  }

  /** Writes only a change; null forgets the session's mode. */
  set(sessionId: string, mode: string | null): void {
    const map = this.modes();
    if (mode === null) {
      if (!map.delete(sessionId)) return;
    } else {
      if (map.get(sessionId) === mode) return;
      map.delete(sessionId);
      map.set(sessionId, mode);
      for (const oldest of map.keys()) {
        if (map.size <= KEPT) break;
        map.delete(oldest);
      }
    }
    this.storage.put(PERMISSION_MODES_KEY, [...map]);
  }

  private modes(): Map<string, string> {
    if (this.map !== null) return this.map;
    this.map = new Map();
    // Pairs, not an object: the order says which session is the oldest.
    const stored = this.storage.get(PERMISSION_MODES_KEY);
    if (Array.isArray(stored)) {
      for (const pair of stored) {
        if (!Array.isArray(pair)) continue;
        const [sessionId, mode] = pair as unknown[];
        if (typeof sessionId === "string" && typeof mode === "string" && mode.length <= 64) {
          this.map.set(sessionId, mode);
        }
      }
    }
    return this.map;
  }
}
