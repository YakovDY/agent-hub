import { type EventEnvelope, toTime } from "@agent-hub/contract";

export type EventListener = (event: EventEnvelope) => void;

/** A `resync` reason the bus itself announces (a reconcile ended). */
export type ControlNotice = "reconcile";
export type ControlListener = (reason: ControlNotice) => void;

/** Ring buffer bounds (AD-31): the last 2,000 events or 15 minutes, whichever is smaller. */
export const RING_MAX_EVENTS = 2_000;
export const RING_MAX_AGE_MS = 15 * 60_000;

/** What a `resume {epoch, seq}` gets: the events after `seq`, or the reason to resync. */
export type ResumeResult = { events: EventEnvelope[] } | { resync: "epoch_changed" | "gap" };

interface Buffered {
  event: EventEnvelope;
  publishedAt: number;
}

/**
 * What caused the events published inside `withOrigin` (AD-33): a source label (`hook:<Event>`,
 * `poll`, `registry`, `command`, `reconcile`) and its time (wall ms).
 */
export interface EventOrigin {
  source: string;
  sourceAt: number;
}

/** One sourced event that left for at least one client, at `leftAt` (wall ms). */
export interface FreshnessSampleEvent {
  eventType: string;
  source: string;
  leftAt: number;
  sourceAt: number;
}

export type FreshnessSampleListener = (sample: FreshnessSampleEvent) => void;

export interface EventBusOptions {
  epoch: string;
  now?: () => number;
  maxEvents?: number;
  maxAgeMs?: number;
  /**
   * Freshness (R10): called once per sourced event when it is first written to the
   * subscribers (the authenticated sockets), or at `release` for events held by a reconcile.
   * Events with no origin, no subscriber, or replayed later are never sampled.
   */
  onSample?: FreshnessSampleListener;
}

/**
 * The event bus: one `epoch` per core start, `seq` +1 per event (AD-11), and a ring buffer of
 * recent events so a reconnecting client can catch up with `resume` (AD-31).
 *
 * While held (a reconcile runs, AD-31), events are still numbered and buffered, so they stay
 * replayable, but no event listener is called; `release` then tells each control listener
 * once, and the sockets send `resync`.
 *
 * Freshness: an event published inside `withOrigin` carries that origin. When it reaches at
 * least one listener (the sockets write synchronously, so this is the first socket write), or
 * when a held event is released to at least one control listener, `onSample` gets
 * `leftAt − sourceAt` material once.
 */
export class EventBus {
  readonly epoch: string;
  private currentSeq = 0;
  private readonly listeners = new Set<EventListener>();
  private readonly controlListeners = new Set<ControlListener>();
  private holding = false;
  private readonly now: () => number;
  private readonly maxEvents: number;
  private readonly maxAgeMs: number;
  /** Oldest first; `seq` is contiguous from the first entry to `currentSeq`. */
  private buffer: Buffered[] = [];
  private readonly onSample: FreshnessSampleListener | undefined;
  /** The origin of events published now (set by `withOrigin`). */
  private origin: EventOrigin | null = null;
  /** Sourced events published while held, sampled at `release`. */
  private heldSamples: Array<{ type: string; origin: EventOrigin }> = [];

  constructor(options: EventBusOptions) {
    this.epoch = options.epoch;
    this.now = options.now ?? Date.now;
    this.maxEvents = options.maxEvents ?? RING_MAX_EVENTS;
    this.maxAgeMs = options.maxAgeMs ?? RING_MAX_AGE_MS;
    this.onSample = options.onSample;
  }

  /**
   * Runs `fn` (synchronous) with `origin` as the origin of the events it publishes; the
   * previous origin is restored afterwards, also when `fn` throws.
   */
  withOrigin<T>(origin: EventOrigin | null, fn: () => T): T {
    const previous = this.origin;
    this.origin = origin;
    try {
      return fn();
    } finally {
      this.origin = previous;
    }
  }

  /** Seq of the last published event (0 before the first). */
  get seq(): number {
    return this.currentSeq;
  }

  publish(type: string, data: Record<string, unknown>): EventEnvelope {
    this.currentSeq += 1;
    const publishedAt = this.now();
    const event: EventEnvelope = {
      epoch: this.epoch,
      seq: this.currentSeq,
      type,
      at: toTime(publishedAt),
      data,
    };
    this.buffer.push({ event, publishedAt });
    this.prune();
    const origin = this.origin;
    if (this.holding) {
      if (origin && this.onSample) this.heldSamples.push({ type, origin });
      return event;
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // One failing subscriber (a socket mid-close) must not keep the event from the others.
      }
    }
    if (origin && this.listeners.size > 0) this.sample(type, origin, this.now());
    return event;
  }

  private sample(eventType: string, origin: EventOrigin, leftAt: number): void {
    if (!this.onSample) return;
    try {
      this.onSample({ eventType, source: origin.source, leftAt, sourceAt: origin.sourceAt });
    } catch {
      // Measuring must never keep an event from its clients.
    }
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** True between `hold()` and `release()`. */
  get held(): boolean {
    return this.holding;
  }

  /** Stops live delivery; events published meanwhile are numbered and buffered as usual. */
  hold(): void {
    this.holding = true;
  }

  /** Ends a hold and tells each control listener once (a no-op when not held). */
  release(reason: ControlNotice): void {
    if (!this.holding) return;
    this.holding = false;
    const held = this.heldSamples;
    this.heldSamples = [];
    for (const listener of this.controlListeners) {
      try {
        listener(reason);
      } catch {
        // As for events: one failing subscriber must not keep the notice from the others.
      }
    }
    // Held changes leave through the `resync` just sent: sampled now, once, if anyone got it.
    if (this.controlListeners.size > 0) {
      const leftAt = this.now();
      for (const { type, origin } of held) this.sample(type, origin, leftAt);
    }
  }

  /** Subscribes to control notices (`release`); returns the unsubscribe function. */
  onControl(listener: ControlListener): () => void {
    this.controlListeners.add(listener);
    return () => {
      this.controlListeners.delete(listener);
    };
  }

  /**
   * The events after `seq` when the client's position is still covered: same epoch and
   * `oldest − 1 ≤ seq ≤ current`. Anything else (another epoch, a pruned gap, a future seq)
   * means the client must reload the snapshot.
   */
  resume(epoch: string, seq: number): ResumeResult {
    if (epoch !== this.epoch) return { resync: "epoch_changed" };
    this.prune();
    if (!Number.isInteger(seq) || seq > this.currentSeq) return { resync: "gap" };
    const oldest = this.buffer[0]?.event.seq ?? this.currentSeq + 1;
    if (seq < oldest - 1) return { resync: "gap" };
    return { events: this.buffer.slice(seq - oldest + 1).map((entry) => entry.event) };
  }

  /** Drops events beyond the count bound and those older than the age bound. */
  private prune(): void {
    const cutoff = this.now() - this.maxAgeMs;
    let drop = Math.max(0, this.buffer.length - this.maxEvents);
    while (drop < this.buffer.length && (this.buffer[drop]?.publishedAt ?? 0) < cutoff) drop += 1;
    if (drop > 0) this.buffer = this.buffer.slice(drop);
  }
}
