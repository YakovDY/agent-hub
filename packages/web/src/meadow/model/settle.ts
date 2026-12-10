export const SETTLE_MS = 150;

export interface SettleDeps {
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

/**
 * Calls `apply` with the latest value once no new value has arrived for `ms` (FB-47): a window
 * drag fires the ResizeObserver per frame, but the meadow lays out once the size has been still.
 */
export class Settle<T> {
  #timer: unknown = null;
  readonly #apply: (value: T) => void;
  readonly #ms: number;
  readonly #deps: SettleDeps;

  constructor(
    apply: (value: T) => void,
    ms = SETTLE_MS,
    deps: SettleDeps = {
      setTimeout: (cb, delay) => setTimeout(cb, delay),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    },
  ) {
    this.#apply = apply;
    this.#ms = ms;
    this.#deps = deps;
  }

  push(value: T): void {
    this.cancel();
    this.#timer = this.#deps.setTimeout(() => {
      this.#timer = null;
      this.#apply(value);
    }, this.#ms);
  }

  cancel(): void {
    if (this.#timer !== null) this.#deps.clearTimeout(this.#timer);
    this.#timer = null;
  }
}
