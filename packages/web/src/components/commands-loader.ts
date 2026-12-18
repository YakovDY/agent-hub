/**
 * The composer's command list loading (FB-24, FB-84) as a plain object, so its rules are tested
 * without a DOM: one GET at a time per session, a `source: "none"` answer is a failed listing
 * (not kept; the next `/` asks again) but a later `session.commands.changed` still refetches,
 * and a change that arrives during a GET asks once more after it.
 */
import type { SessionCommand, SessionCommands } from "@agent-hub/contract";

export class CommandsLoader {
  /** A good answer is held (a `none` or a failure is not). */
  loaded = false;
  /** A GET was made for this session: a change event may refetch. */
  asked = false;
  private pending = false;
  private dirty = false;
  private generation = 0;

  private readonly load: () => Promise<SessionCommands> | null;
  private readonly out: {
    commands: (list: SessionCommand[]) => void;
    loading: (loading: boolean) => void;
  };

  constructor(
    load: () => Promise<SessionCommands> | null,
    out: {
      commands: (list: SessionCommand[]) => void;
      loading: (loading: boolean) => void;
    },
  ) {
    this.load = load;
    this.out = out;
  }

  /** The menu is wanted (the first `/`): load unless held or already asked for. */
  want(): void {
    if (!this.loaded && !this.pending) this.fetch();
  }

  /** `session.commands.changed` for this session. */
  changed(): void {
    if (!this.asked) return;
    if (this.pending) {
      this.dirty = true;
      return;
    }
    this.fetch();
  }

  /** Another session: start over. */
  reset(): void {
    this.generation += 1;
    this.loaded = false;
    this.asked = false;
    this.pending = false;
    this.dirty = false;
    this.out.commands([]);
  }

  private fetch(): void {
    const request = this.load();
    if (request === null) return;
    this.asked = true;
    this.pending = true;
    this.dirty = false;
    const mine = this.generation;
    this.out.loading(true);
    const done = (): boolean => {
      if (mine !== this.generation) return false;
      this.pending = false;
      this.out.loading(false);
      return true;
    };
    request.then(
      (answer) => {
        if (!done()) return;
        this.loaded = answer.source !== "none";
        this.out.commands(answer.commands);
        if (this.dirty) this.fetch();
      },
      () => {
        if (!done()) return;
        this.loaded = false;
      },
    );
  }
}
