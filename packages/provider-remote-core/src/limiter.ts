/** At most `max` tasks at once; a waiting interactive task goes before every other one. */
export class Limiter {
  private running = 0;
  private readonly interactive: Array<() => void> = [];
  private readonly background: Array<() => void> = [];
  private readonly max: number;

  constructor(max: number) {
    this.max = max;
  }

  async run<T>(interactive: boolean, task: () => Promise<T>): Promise<T> {
    if (this.running >= this.max) {
      await new Promise<void>((resolve) =>
        (interactive ? this.interactive : this.background).push(resolve),
      );
    } else {
      this.running += 1;
    }
    try {
      return await task();
    } finally {
      // The slot passes straight to the next waiter.
      const next = this.interactive.shift() ?? this.background.shift();
      if (next) next();
      else this.running -= 1;
    }
  }
}
