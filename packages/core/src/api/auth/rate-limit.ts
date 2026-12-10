/**
 * In-memory token bucket: `capacity` requests, refilled continuously at `capacity` per
 * `windowMs` (arch-epic Limits: `pair` 10/min, `auth/*` 30/min).
 */
export class TokenBucket {
  private tokens: number;
  private last: number;
  private readonly capacity: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(options: { capacity: number; windowMs?: number; now: () => number }) {
    this.capacity = options.capacity;
    this.windowMs = options.windowMs ?? 60_000;
    this.now = options.now;
    this.tokens = options.capacity;
    this.last = options.now();
  }

  /** Takes one token; false when the bucket is empty (the caller answers 429). */
  take(): boolean {
    const now = this.now();
    const elapsed = Math.max(0, now - this.last);
    this.last = now;
    this.tokens = Math.min(this.capacity, this.tokens + (elapsed * this.capacity) / this.windowMs);
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}
