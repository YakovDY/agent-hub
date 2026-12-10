import { createECDH, randomBytes } from "node:crypto";
import type { PushPayload } from "@agent-hub/contract";
import type { PushTarget, SendOutcome, Timers } from "../../src/api/push/sender.ts";

/** Timers on a manual clock: `advance` runs what became due, in order. */
export class FakeTimers implements Timers {
  time = 0;
  private nextId = 1;
  private readonly pending = new Map<number, { at: number; fn: () => void }>();

  set(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.pending.set(id, { at: this.time + ms, fn });
    return id;
  }

  clear(handle: unknown): void {
    this.pending.delete(handle as number);
  }

  get count(): number {
    return this.pending.size;
  }

  now = (): number => this.time;

  /** Moves the clock forward, running due timers (also ones they schedule) in order. */
  advance(ms: number): void {
    const target = this.time + ms;
    for (;;) {
      let due: [number, { at: number; fn: () => void }] | null = null;
      for (const entry of this.pending) {
        if (entry[1].at <= target && (due === null || entry[1].at < due[1].at)) due = entry;
      }
      if (due === null) break;
      this.pending.delete(due[0]);
      this.time = Math.max(this.time, due[1].at);
      due[1].fn();
    }
    this.time = target;
  }
}

export interface RecordedSend {
  endpoint: string;
  payload: PushPayload;
}

/** A recording `send` whose outcome per endpoint a test sets (default: delivered). */
export class FakeSend {
  readonly sent: RecordedSend[] = [];
  outcomes = new Map<string, SendOutcome>();
  /** Runs while a send is in flight (before its answer returns). */
  onSend: (() => void) | null = null;
  readonly send = async (target: PushTarget, payload: PushPayload): Promise<SendOutcome> => {
    this.sent.push({ endpoint: target.endpoint, payload });
    this.onSend?.();
    return this.outcomes.get(target.endpoint) ?? { ok: true };
  };
}

/** A well-formed subscription body (real-looking keys) for `endpoint`. */
export function subscriptionFor(endpoint: string) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint,
    keys: {
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
  };
}
