/**
 * FB-104: an already paired hub asks for a right it does not have. In memory only, like the pair
 * requests: a restart forgets them. Nothing here grants anything; a person's device answers with
 * `devices.setRights`.
 */
import type { DeviceRight } from "@agent-hub/contract";

export const RIGHTS_REQUEST_TTL_MS = 5 * 60_000;
/** After a refusal the same device cannot put the question back on the screen for this long. */
export const RIGHTS_DECLINED_MS = 60_000;

export interface RightsRequestEntry {
  deviceId: string;
  rights: DeviceRight[];
  createdAt: number;
  expiresAt: number;
}

export class RightsRequests {
  private readonly entries = new Map<string, RightsRequestEntry>();
  private readonly declinedAt = new Map<string, number>();
  private readonly now: () => number;

  constructor(options: { now: () => number }) {
    this.now = options.now;
  }

  /** Null: refused a moment ago. A repeat of what is already open leaves it as it is. */
  open(deviceId: string, rights: readonly DeviceRight[]): { added: boolean } | null {
    const now = this.now();
    if (now - (this.declinedAt.get(deviceId) ?? Number.NEGATIVE_INFINITY) < RIGHTS_DECLINED_MS) {
      return null;
    }
    const open = this.entries.get(deviceId);
    if (open && now < open.expiresAt && rights.every((right) => open.rights.includes(right))) {
      return { added: false };
    }
    this.entries.set(deviceId, {
      deviceId,
      rights: [...new Set(rights)],
      createdAt: now,
      expiresAt: now + RIGHTS_REQUEST_TTL_MS,
    });
    return { added: true };
  }

  /** Ends the device's request; true when there was one. */
  end(deviceId: string, answer: { declined?: boolean } = {}): boolean {
    if (answer.declined) this.declinedAt.set(deviceId, this.now());
    else this.declinedAt.delete(deviceId);
    return this.entries.delete(deviceId);
  }

  /** Whether the device's question still waits for an answer. */
  waiting(deviceId: string): boolean {
    const entry = this.entries.get(deviceId);
    return entry !== undefined && this.now() < entry.expiresAt;
  }

  /** What the device's open question names; null when none is open. */
  asked(deviceId: string): readonly DeviceRight[] | null {
    return this.waiting(deviceId) ? (this.entries.get(deviceId)?.rights ?? null) : null;
  }

  /** The open requests, oldest first. */
  list(): RightsRequestEntry[] {
    const now = this.now();
    for (const [id, entry] of this.entries) {
      if (now >= entry.expiresAt) this.entries.delete(id);
    }
    return [...this.entries.values()].sort((a, b) => a.createdAt - b.createdAt);
  }
}
