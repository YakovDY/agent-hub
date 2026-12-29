/**
 * FB-131: the notices above the composer, per session, in the page's memory only, so switching
 * chats does not restart them. A `condition` lasts while its cause does; a `result` answers the
 * user's own action. Every time comes from the injected clock.
 */

/** A condition shows only after it has held this long. */
export const NOTICE_HOLD_MS = 5_000;
/** The dim line with its bar, after the cause is gone. */
export const NOTICE_LEAVE_MS = 4_000;
export const NOTICE_FOLD_MS = 180;
/** Back within this time: the same line with a counter. */
export const NOTICE_AGAIN_MS = 10 * 60_000;
/** A closed condition stays silent until its cause ended and this long passed. */
export const NOTICE_SILENCE_MS = 30 * 60_000;

export type NoticeTone = "info" | "warn" | "error";

export interface NoticeCondition {
  id: string;
  tone: NoticeTone;
  text: string;
}

export interface Notice {
  id: string;
  type: "condition" | "result";
  tone: NoticeTone;
  text: string;
  count: number;
  /** `waiting`, `gone` and `closed` are remembered, not drawn. */
  phase: "waiting" | "shown" | "leaving" | "folding" | "gone" | "closed";
  /** When the phase began; of `leaving`, when the bar last started to run. */
  at: number;
  /** Of `leaving`: what the bar still has to run from `at`. */
  left: number;
  /** A condition's cause holds now. */
  present: boolean;
  /** It has been drawn once, so it comes back with a counter. */
  seen: boolean;
  /** When the cause last went (or the result was done with). */
  endedAt: number | null;
  closedAt: number | null;
  /** What follows `folding`. */
  next: "gone" | "closed" | "drop";
}

interface Scope {
  list: readonly Notice[];
  held: boolean;
}

const NONE: readonly Notice[] = [];

function fresh(
  type: Notice["type"],
  { id, tone, text }: NoticeCondition,
  now: number,
  phase: "waiting" | "shown",
): Notice {
  return {
    id,
    type,
    tone,
    text,
    count: 1,
    phase,
    at: now,
    left: NOTICE_LEAVE_MS,
    present: true,
    seen: phase === "shown",
    endedAt: null,
    closedAt: null,
    next: "gone",
  };
}

const recent = (notice: Notice, now: number) =>
  notice.endedAt !== null && now - notice.endedAt < NOTICE_AGAIN_MS;

/** The condition's cause holds again (or still). */
function back(notice: Notice, now: number): Notice {
  const held = { ...notice, present: true };
  switch (notice.phase) {
    case "leaving":
      return { ...held, phase: "shown", count: notice.count + 1 };
    case "folding":
      return notice.next === "gone" ? { ...held, phase: "shown", count: notice.count + 1 } : held;
    case "gone": {
      const waiting: Notice = { ...held, phase: "waiting", at: now };
      return recent(notice, now) ? waiting : { ...waiting, count: 1, seen: false };
    }
    default:
      return held;
  }
}

/** The cause of a condition is gone; null: nothing to remember. */
function ended(notice: Notice, now: number): Notice | null {
  if (!notice.present) return notice;
  const away = { ...notice, present: false };
  switch (notice.phase) {
    case "waiting":
      // One that never showed leaves nothing; an earlier one keeps when it went.
      return notice.seen ? { ...away, phase: "gone" } : null;
    case "shown":
      return { ...away, phase: "leaving", at: now, left: NOTICE_LEAVE_MS, endedAt: now };
    default:
      return { ...away, endedAt: now };
  }
}

/** Where the notice is at `now`; null: forgotten. */
function advance(notice: Notice, now: number, held: boolean): Notice | null {
  switch (notice.phase) {
    case "waiting":
      if (now - notice.at < NOTICE_HOLD_MS) return notice;
      return {
        ...notice,
        phase: "shown",
        at: now,
        seen: true,
        count: notice.seen ? notice.count + 1 : notice.count,
      };
    case "leaving":
      if (held || now - notice.at < notice.left) return notice;
      return { ...notice, phase: "folding", at: now, next: "gone" };
    case "folding":
      if (now - notice.at < NOTICE_FOLD_MS) return notice;
      return notice.next === "drop" ? null : { ...notice, phase: notice.next };
    case "gone":
      return !notice.present && !recent(notice, now) ? null : notice;
    case "closed":
      if (notice.endedAt === null || now - (notice.closedAt ?? now) < NOTICE_SILENCE_MS) {
        return notice;
      }
      return notice.present ? fresh("condition", notice, now, "waiting") : null;
    default:
      return notice;
  }
}

/** When `advance` next changes it; null: not by time alone. */
function deadline(notice: Notice, held: boolean): number | null {
  switch (notice.phase) {
    case "waiting":
      return notice.at + NOTICE_HOLD_MS;
    case "leaving":
      return held ? null : notice.at + notice.left;
    case "folding":
      return notice.at + NOTICE_FOLD_MS;
    case "closed":
      // Only one whose cause is back has something to show then.
      return notice.present && notice.endedAt !== null && notice.closedAt !== null
        ? notice.closedAt + NOTICE_SILENCE_MS
        : null;
    default:
      return null;
  }
}

export class NoticeStore {
  private readonly scopes = new Map<string, Scope>();
  private readonly listeners = new Set<() => void>();

  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The clock's reading. */
  time(): number {
    return this.now();
  }

  /** How far the bar of a leaving notice has run; a bar mounted late starts there. */
  barRun(scope: string, notice: Notice): number {
    const held = this.scopes.get(scope)?.held === true;
    const left = held ? notice.left : notice.left - (this.now() - notice.at);
    return Math.min(NOTICE_LEAVE_MS, Math.max(0, NOTICE_LEAVE_MS - left));
  }

  /** The same array until something of this scope changes. */
  list(scope: string): readonly Notice[] {
    return this.scopes.get(scope)?.list ?? NONE;
  }

  /** The conditions that hold now; one that is not named has ended. */
  setConditions(scope: string, conditions: readonly NoticeCondition[]): void {
    const now = this.now();
    this.update(scope, (list, held) => {
      const wanted = new Map(conditions.map((c) => [c.id, c]));
      const next = list.flatMap((old) => {
        if (old.type !== "condition") return [old];
        const notice = advance(old, now, held);
        const condition = wanted.get(old.id);
        wanted.delete(old.id);
        if (notice === null) {
          return condition ? [fresh("condition", condition, now, "waiting")] : [];
        }
        if (!condition) return ended(notice, now) ?? [];
        const { tone, text } = condition;
        const same = notice.present && notice.tone === tone && notice.text === text;
        return [same ? notice : back({ ...notice, tone, text }, now)];
      });
      for (const condition of wanted.values()) {
        next.push(fresh("condition", condition, now, "waiting"));
      }
      return next;
    });
  }

  /** An action of the user failed: shown at once. */
  report(scope: string, id: string, tone: NoticeTone, text: string): void {
    const now = this.now();
    this.update(scope, (list) => {
      const old = list.find((n) => n.id === id);
      const repeated = old !== undefined && old.text === text && (old.present || recent(old, now));
      const notice = fresh("result", { id, tone, text }, now, "shown");
      if (repeated) notice.count = old.count + 1;
      return [...list.filter((n) => n.id !== id), notice];
    });
  }

  /** The action succeeded: its result goes; it counts on if it fails again soon. */
  clear(scope: string, id: string): void {
    this.dismiss(scope, id, false);
  }

  /** The user's ×. */
  close(scope: string, id: string): void {
    this.dismiss(scope, id, true);
  }

  private dismiss(scope: string, id: string, byUser: boolean): void {
    const now = this.now();
    this.update(scope, (list) =>
      list.map((n): Notice => {
        if (n.id !== id || (!byUser && n.type !== "result")) return n;
        if (n.phase !== "shown" && n.phase !== "leaving") return n;
        const folding: Notice = { ...n, phase: "folding", at: now };
        if (n.type === "result") {
          return { ...folding, present: false, endedAt: now, next: byUser ? "drop" : "gone" };
        }
        return { ...folding, next: "closed", closedAt: now };
      }),
    );
  }

  /** The pointer or the focus is on the lines: their bars stop. */
  hold(scope: string, held: boolean): void {
    const entry = this.scopes.get(scope);
    if (!entry || entry.held === held) return;
    const now = this.now();
    this.put(scope, {
      held,
      list: entry.list.map((n) => {
        if (n.phase !== "leaving") return n;
        return held ? { ...n, left: Math.max(0, n.left - (now - n.at)) } : { ...n, at: now };
      }),
    });
  }

  /** The chat left the screen: nothing holds it, and nobody sees a condition hold from now on. */
  leave(scope: string): void {
    this.hold(scope, false);
    this.update(scope, (list) =>
      list.flatMap((n): Notice[] => {
        if (n.phase !== "waiting") return [n];
        return n.seen ? [{ ...n, phase: "gone", present: false }] : [];
      }),
    );
  }

  tick(scope: string): void {
    const now = this.now();
    this.update(scope, (list, held) => list.flatMap((n) => advance(n, now, held) ?? []));
  }

  /** How long until `tick` has something to do; null: nothing is waiting. */
  nextIn(scope: string): number | null {
    const entry = this.scopes.get(scope);
    if (!entry) return null;
    const times = entry.list.flatMap((n) => deadline(n, entry.held) ?? []);
    return times.length === 0 ? null : Math.max(0, Math.min(...times) - this.now());
  }

  private update(
    scope: string,
    change: (list: readonly Notice[], held: boolean) => readonly Notice[],
  ): void {
    const { list, held } = this.scopes.get(scope) ?? { list: NONE, held: false };
    const next = change(list, held);
    if (next.length === list.length && next.every((n, i) => n === list[i])) return;
    this.put(scope, { list: next, held });
  }

  private put(scope: string, entry: Scope): void {
    if (entry.list.length === 0) this.scopes.delete(scope);
    else this.scopes.set(scope, entry);
    for (const listener of this.listeners) listener();
  }
}

/**
 * Ticks the scope while anything of it waits for time. A timer that fired early by the wall
 * clock changes nothing, so it arms the next one itself. Returns the stop.
 */
export function runClock(store: NoticeStore, scope: string): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    const wait = store.nextIn(scope);
    if (wait === null) return;
    timer = setTimeout(() => {
      store.tick(scope);
      arm();
    }, wait + 10);
  };
  arm();
  return () => clearTimeout(timer);
}

export const notices = new NoticeStore();
