/**
 * The held `PermissionRequest` connections (AD-52): one entry per hook the ingress did not
 * answer at once. The ingress awaits `wait(id)`; the core settles it with `decide` (a hub
 * decision, written as the `200` body) or `release` (`204`, no decision). A client that closes
 * first (the CLI's hook timeout, the CLI exiting) settles it with `closed`, which the owner
 * hears about once through the `onClosed` callback it registered with `create`.
 *
 * Nothing here sees a tool input: `decide` takes the ready body string and drops it after the
 * write (AD-18).
 */

export interface Hold {
  /** `hold_<n>`: unique per ingress run. */
  id: string;
  /** Settles with the decision body, or null for `204`. */
  promise: Promise<string | null>;
}

interface Entry {
  settle: (body: string | null) => void;
  onClosed: (() => void) | null;
}

export class HeldHooks {
  private readonly entries = new Map<string, Entry>();
  private seq = 0;

  /** Connections held right now. */
  get size(): number {
    return this.entries.size;
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  /** Registers one held connection; `onClosed` runs when the client closes it first. */
  create(onClosed: (() => void) | null = null): Hold {
    this.seq += 1;
    const id = `hold_${this.seq}`;
    let settle: (body: string | null) => void = () => {};
    const promise = new Promise<string | null>((resolve) => {
      settle = resolve;
    });
    this.entries.set(id, { settle, onClosed });
    return { id, promise };
  }

  /**
   * Writes a decision on the connection. False when it is gone (closed or released already):
   * nothing was written.
   */
  decide(id: string, body: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    this.entries.delete(id);
    entry.settle(body);
    return true;
  }

  /** Answers `204` and forgets the connection; false when it is not held. */
  release(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    this.entries.delete(id);
    entry.settle(null);
    return true;
  }

  /** Shutdown: every held connection gets `204`. */
  releaseAll(): number {
    const all = [...this.entries.values()];
    this.entries.clear();
    for (const entry of all) entry.settle(null);
    return all.length;
  }

  /** The client closed the connection first. */
  closed(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    entry.settle(null);
    entry.onClosed?.();
  }
}
