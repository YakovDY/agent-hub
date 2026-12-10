export const STEP = 1 / 60;
export const MAX_STEPS = 4;

export interface LoopDocument {
  readonly hidden: boolean;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface FrameLoopDeps {
  raf: (callback: (timeMs: number) => void) => number;
  caf: (handle: number) => void;
  doc: LoopDocument;
  /** One fixed model step, seconds. */
  step: (dt: number) => void;
  /** Called once per displayed frame after the steps. */
  render: (timeMs: number) => void;
  /** Optional timing hook for the benchmark: JS time of the frame and the gap since the last frame. */
  onFrame?: (jsMs: number, gapMs: number) => void;
  perf?: () => number;
}

/**
 * One `requestAnimationFrame` loop (AD-95): fixed 1/60 s model steps, at most 4 per frame, and
 * no frame scheduled while the page is hidden; it resumes on `visibilitychange`.
 */
export class FrameLoop {
  #handle: number | null = null;
  #running = false;
  #last: number | null = null;
  #acc = 0;
  readonly #deps: FrameLoopDeps;
  readonly #onVisibility = () => {
    if (!this.#running) return;
    if (this.#deps.doc.hidden) {
      if (this.#handle !== null) this.#deps.caf(this.#handle);
      this.#handle = null;
      this.#last = null;
    } else if (this.#handle === null) {
      this.#schedule();
    }
  };

  constructor(deps: FrameLoopDeps) {
    this.#deps = deps;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#last = null;
    this.#deps.doc.addEventListener("visibilitychange", this.#onVisibility);
    if (!this.#deps.doc.hidden) this.#schedule();
  }

  stop(): void {
    this.#running = false;
    this.#deps.doc.removeEventListener("visibilitychange", this.#onVisibility);
    if (this.#handle !== null) this.#deps.caf(this.#handle);
    this.#handle = null;
  }

  #schedule(): void {
    this.#handle = this.#deps.raf((time) => this.#frame(time));
  }

  #frame(time: number): void {
    this.#handle = null;
    if (!this.#running || this.#deps.doc.hidden) return;
    const perf = this.#deps.perf ?? (() => time);
    const t0 = perf();
    const gap = this.#last === null ? 0 : time - this.#last;
    if (this.#last !== null) this.#acc += gap / 1000;
    this.#last = time;
    let steps = 0;
    while (this.#acc >= STEP && steps < MAX_STEPS) {
      this.#deps.step(STEP);
      this.#acc -= STEP;
      steps++;
    }
    // A long stall drops the backlog rather than replaying it.
    if (steps === MAX_STEPS) this.#acc = 0;
    this.#deps.render(time);
    this.#deps.onFrame?.(perf() - t0, gap);
    this.#schedule();
  }
}
