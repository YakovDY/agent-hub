import { type EventEnvelope, toTime } from "@agent-hub/contract";

export type EventListener = (event: EventEnvelope) => void;

/**
 * The event bus: one `epoch` per core start and `seq` +1 per event (AD-11, AD-31). Story 3
 * adds the ring buffer and replay on top.
 */
export class EventBus {
  readonly epoch: string;
  private currentSeq = 0;
  private readonly listeners = new Set<EventListener>();
  private readonly now: () => number;

  constructor(options: { epoch: string; now?: () => number }) {
    this.epoch = options.epoch;
    this.now = options.now ?? Date.now;
  }

  /** Seq of the last published event (0 before the first). */
  get seq(): number {
    return this.currentSeq;
  }

  publish(type: string, data: Record<string, unknown>): EventEnvelope {
    this.currentSeq += 1;
    const event: EventEnvelope = {
      epoch: this.epoch,
      seq: this.currentSeq,
      type,
      at: toTime(this.now()),
      data,
    };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // One failing subscriber (a socket mid-close) must not keep the event from the others.
      }
    }
    return event;
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
