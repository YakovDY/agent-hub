import {
  type Project,
  type Session,
  SLIME_SHAPES,
  type SubagentSummary,
} from "@agent-hub/contract";
import { isProjectActive } from "../../state/inactive.ts";
import { variantCount } from "../art/variants.ts";
import { isWaitStatus } from "../art/wait-frames.ts";
import { isEnd, playMs, type SlimeAnim } from "./anim.ts";
import { Dormitory, type Pt, YAWN_MIN_PX } from "./dormitory.ts";
import { homeFraction, type Rect } from "./layout.ts";
import { fnv1a, mulberry32 } from "./prng.ts";
import { type Selection, sameSelection, slimeId, subId } from "./select.ts";
import { applyRaw, isUrgent, type Smooth, showNow, tickSmooth } from "./smoothing.ts";
import { mapStatus, mapSubagent } from "./status-map.ts";
import { IDLE_TURN_MS, idleTurnAt, pickVariant } from "./variant.ts";
import {
  advanceWait,
  exitMs,
  hasExit,
  hasTake,
  resumeWait,
  startExit,
  startWait,
  type WaitState,
} from "./wait.ts";

export { slimeId, subId };

/** Colour of a session whose project is not in the roster (a palette grey). */
export const FALLBACK_COLOR = "#8B8D98";

/** The art's shape index of a project's `shape`; absent or unknown draws as a dome (AD-93). */
export function shapeIndex(shape: string | undefined): number {
  const i = (SLIME_SHAPES as readonly string[]).indexOf(shape ?? "dome");
  return Math.max(i, 0);
}

/** What the scene reads of the roster store. */
export interface SceneInput {
  projects: readonly Project[];
  sessions: readonly StatusSession[];
  /** The watchdog's subagents; absent counts as none. */
  subagents?: readonly SubStatus[];
  /** The roster's phase; absent counts as `live`. */
  phase?: string;
}

/** A session as the scene reads it: identity plus what the status map needs. */
export type StatusSession = Pick<Session, "sessionId" | "projectId" | "state"> &
  Partial<
    Pick<
      Session,
      "activity" | "alert" | "unseenTurnEndAt" | "toolErrorAt" | "backgroundTasks" | "stateSince"
    >
  >;

/** A subagent as the scene reads it. */
export type SubStatus = Pick<SubagentSummary, "sessionId" | "agentId" | "projectId"> & {
  state: string;
  endReason?: string | null;
};

/** One slime as the scene knows it; the renderer never sees roster data (AD-82). */
export interface Slime extends Smooth {
  /** `s:<sessionId>` for a main slime, `a:<sessionId>:<agentId>` for a subagent (AD-83). */
  id: string;
  kind: "main" | "sub";
  sessionId: string;
  /** Subagent slimes only. */
  agentId?: string;
  projectId: string;
  color: string;
  /** The art's shape index (`shapeIndex` of the project's shape); a subagent takes its parent's. */
  shape: number;
  /** When the slime appeared, for the fade-in (ms, the engine's clock). */
  bornAt: number;
  /** An end is playing; the slime leaves when it finishes. */
  leaving: boolean;
  /** Set while the slime waits, undrawn, for the art of its arrival: the time (ms) it fades in instead. */
  arrivalDeadline?: number;
  /** The latest raw animation, before smoothing and the awake rule. */
  raw: SlimeAnim;
  /** Main slimes: the session has an update nobody has seen (FB-26). */
  unseen: boolean;
  /** Main slimes: shows `idle` instead of `sleep` until then (ms), after a deselect (OQ-E05-5). */
  awakeUntil?: number;
  awakeCount: number;
  /** The variant of the shown animation, 0-based (row `<anim>.<variant + 1>`), drawn on entry (AD-86). */
  variant: number;
  /** How many animations the slime has entered: the seed of the next variant. */
  entries: number;
  /**
   * When the frames of the shown animation started (ms). Separate from smoothing's `since`, so
   * an idle turn restarts the frames without touching the hold.
   */
  frameSince: number;
  /** Main slimes: when the next idle turn is due (ms) while `idle` shows. */
  idleTurnAt?: number;
  idleTurns: number;
  /** Main slimes: the last `toolErrorAt` seen (ms), or null. */
  toolErrorAt: number | null;
  /** Main slimes: the status the roster maps to; `raw` is `oops` while a flinch plays (story 5). */
  mapped: SlimeAnim;
  /** Main slimes: until when `raw` is `oops` (ms). */
  errUntil?: number;
  /** Bookkeeping: the animation and `since` the last entry was recorded for. */
  enteredAnim: SlimeAnim | null;
  enteredSince: number;
  /**
   * Main slimes: the latest change of the raw animation arrived with a first snapshot or a
   * resync, so its entry part is skipped (the loop shows at once, as for `appear`).
   */
  quiet: boolean;
  /**
   * Main slimes showing a wait animation (FB-54 part 2): which part of the take is drawn now
   * (entry, the sub-animations of a cycle, the exit) and when the next one begins. Presentation
   * only: smoothing never sees it, except that an exit counts toward the hold.
   */
  wait?: WaitState;
  /** Main slimes: when the session's state last changed (ms), 0 when unknown (orders the pile). */
  stateSince?: number;
  /** Main slimes: the dormitory this slime belongs to or walks to (FB-58). */
  dorm?: DormState;
  /** Main slimes: wake-ups out of the dormitory so far (seeds the leave point's jitter). */
  leaves?: number;
  /** Main slimes: yawns so far (seeds which take plays). */
  yawns?: number;
  /**
   * Main slimes: a sleeper that was activated or handled owes the way to sleep (FB-122): the
   * yawn, the walk to its slot, sleep. It plays once nothing keeps the slime awake or held.
   */
  bedtime?: boolean;
}

/**
 * Where a main slime stands in the dormitory (FB-58). `gather`: walking to its slot (after
 * `delay` seconds; the yawn of story S3 plays in that time). `rest`: standing in its slot.
 * `leave`: stepping out of the pile after waking, to `to` (a fraction of the field). `out`: asleep
 * but not in the pile (handled or activated and not on its way back yet, or no room). Presentation only: smoothing never sees it.
 */
export interface DormState {
  phase: "gather" | "rest" | "leave" | "out";
  /** The slot index while the slime holds one (`gather`, `rest`). */
  slot: number | null;
  since: number;
  /** Seconds before the gather walk starts (the yawn plays in that time). */
  delay: number;
  /** `gather` only: the yawn take (0-based variant of the `yawn` row) played before the walk. */
  yawn?: number;
  /** `leave` only: the target as a fraction of the field. */
  to?: { fx: number; fy: number };
}

/** What the scene needs of the engine to place sleepers: the field, positions and held slimes. */
export interface DormHost {
  /** The walkable field a project's slimes stand on, or null before the first layout. */
  field(projectId: string): Rect | null;
  /** A main slime's ground point, art px. */
  position(id: string): Pt | undefined;
  /** Whether a hand, a landing or a bubble holds the slime still. */
  held(id: string): boolean;
  /** Whether the yawn can play for this slime (its extra atlas is baked); default yes. */
  canYawn?(slime: Slime): boolean;
}

/** Oldest first: the order a batch of sleepers is placed in, and the oldest outsider re-founds. */
const byAge = (a: Slime, b: Slime): number =>
  (a.stateSince ?? 0) - (b.stateSince ?? 0) || (a.sessionId < b.sessionId ? -1 : 1);

/** The FB-26 dot shows over an idle or asleep main slime whose session has an unseen update. */
export const showsDot = (s: Slime): boolean =>
  s.kind === "main" &&
  s.unseen &&
  (s.anim === "idle" || isWaitStatus(s.anim) || s.anim === "sleep");

/** How long a new slime waits, undrawn, for its arrival art to bake before it fades in instead (ms). */
export const ARRIVAL_WAIT_MS = 1500;

/** The fade-in of a slime that first shows, ms; also the fade of a far gather walk. */
export const FADE_MS = 300;
const AWAKE_MIN_MS = 10_000;
const AWAKE_SPAN_MS = 20_000;

/**
 * The slime set: one per non-ended session of an active project, in its project's colour
 * (R2; AD-82), each showing the smoothed animation of its status (AD-86, AD-87), plus one small
 * slime per live subagent of a shown session. A session that becomes `ended` (or a subagent
 * `finished`) while the roster stays `live` plays its end once and then leaves; so does a session
 * that vanishes from a live roster (swept, project removed or deactivated; FB-30). A change that
 * arrives with a first snapshot or a resync (the phase was not `live` just before) removes the
 * slime at once, and a session's subagents leave with it. Rebuilt only when the roster
 * changes; `tick` runs per frame.
 */
export interface SceneOptions {
  /** Span of the idle turns, ms; the benchmark and the showcase compress it (not a setting). */
  idleTurnMs?: readonly [number, number];
}

/** What `apply` needs of the engine besides the roster. */
export interface ApplyOptions {
  /** The animation speed factor (the flinch and the arrival hold for their own play). */
  speed?: number;
  /** Whether the arrival can play for this slime (its extra atlas is baked); default yes. */
  canAppear?: (slime: Slime) => boolean;
  /** Whether the entry part of a waiting take can play (the slime's `wait` atlas is baked); default yes. */
  canWait?: (slime: Slime) => boolean;
  /** Whether the bulb's exit part can play for this slime (its extra atlas is baked); default yes (FB-92). */
  canExit?: (slime: Slime) => boolean;
}

/** The animations a flinch may interrupt: the working ones and `idle`. */
const FLINCHES: ReadonlySet<SlimeAnim> = new Set(["think", "write", "search", "run", "idle"]);

/** A slime with every bookkeeping field at its start value. */
function slimeOf(
  base: Omit<
    Slime,
    | "variant"
    | "entries"
    | "frameSince"
    | "idleTurns"
    | "enteredAnim"
    | "enteredSince"
    | "toolErrorAt"
    | "mapped"
    | "quiet"
  >,
  extra: Pick<Slime, "toolErrorAt" | "mapped">,
): Slime {
  return {
    ...base,
    ...extra,
    variant: 0,
    entries: 0,
    frameSince: base.since,
    idleTurns: 0,
    enteredAnim: null,
    enteredSince: Number.NaN,
    quiet: false,
  };
}

export class Scene {
  readonly slimes = new Map<string, Slime>();
  /** The asleep slimes' pile (FB-58). Idle until a host is attached. */
  readonly dorm = new Dormitory();
  #host: DormHost | null = null;
  selection: Selection = null;
  #prevPhase: string | null = null;
  #known: ReadonlySet<string> = new Set();
  readonly #idleTurnMs: readonly [number, number];
  #speed = 1;
  #canWait: (slime: Slime) => boolean = () => true;
  #canExit: (slime: Slime) => boolean = () => true;
  #canAppear: (slime: Slime) => boolean = () => true;

  constructor(options: SceneOptions = {}) {
    this.#idleTurnMs = options.idleTurnMs ?? IDLE_TURN_MS;
  }

  /** The engine lends the scene its field, positions and hand, so sleepers can gather (FB-58). */
  attachDorm(host: DormHost): void {
    this.#host = host;
  }

  /**
   * How long the shown animation holds before a pending one shows: the common hold, except that
   * an arrival and a flinch hold for their own play (they are short and must be seen whole).
   */
  #hold(slime: Slime, holdMs: number): number {
    if (slime.anim === "appear" || slime.anim === "oops") {
      return playMs(slime.anim, this.#speed, false, slime.variant);
    }
    // A wait animation's exit counts toward the hold: the next status shows when it has played.
    if (slime.wait?.phase === "exit") {
      return Math.max(holdMs, slime.wait.exitSince - slime.since + exitMs(slime.wait, this.#speed));
    }
    return holdMs;
  }

  /**
   * Whether the shown animation's exit part plays now that the status moves on to `raw`. Never
   * for an urgent status (`call`, `end`). The bulb (FB-92, `think` variant 2) is lighter touch
   * than a waiting take: it also skips the tool-error flinch, a slime that is leaving, a change
   * that came with a first snapshot or a resync, and an atlas whose extra part is not baked.
   */
  #exitPlays(slime: Slime, wait: WaitState, raw: SlimeAnim): boolean {
    if (wait.phase === "exit" || !hasExit(slime.anim, slime.variant) || isUrgent(raw)) return false;
    if (wait.take !== "bulb") return true;
    return raw !== "oops" && !slime.leaving && !slime.quiet && this.#canExit(slime);
  }

  /**
   * A new raw animation for a main slime. An animation with an exit part (the spyglass, the
   * alarm clock, the bulb) plays it before the next status shows (see `#exitPlays`); the raw
   * status coming back to the same animation cancels the exit. Everything else is smoothing's
   * plain rule: whatever changes again during the exit shows after it, the latest one.
   */
  #applyRaw(slime: Slime, raw: SlimeAnim, now: number, holdMs: number): void {
    const wait = slime.wait;
    if (wait !== undefined) {
      wait.exitDue = undefined;
      if (raw === slime.anim) {
        if (wait.phase === "exit") resumeWait(wait, now, this.#speed);
      } else if (this.#exitPlays(slime, wait, raw)) {
        // The bulb's exit ends with the hold (FB-92); a wait's exit begins at once.
        const due = slime.since + holdMs - exitMs(wait, this.#speed);
        if (wait.take === "bulb" && due > now) wait.exitDue = due;
        else startExit(wait, now);
      }
    }
    applyRaw(slime, raw, now, this.#hold(slime, holdMs));
  }

  /**
   * Records an entry into the shown animation when it changed since the last look: draws its
   * variant from the slime's seeded generator, restarts the frame clock and sets the idle turn
   * (AD-86). Smoothing never sees any of it.
   */
  #touch(slime: Slime): void {
    if (slime.enteredAnim === slime.anim && slime.enteredSince === slime.since) return;
    const first = slime.enteredAnim === null;
    slime.enteredAnim = slime.anim;
    slime.enteredSince = slime.since;
    const sub = slime.kind === "sub";
    slime.variant = pickVariant(
      slime.id,
      slime.anim,
      slime.entries++,
      variantCount(slime.anim, sub),
    );
    slime.frameSince = slime.since;
    // A wait animation starts its take; its entry part plays only for a change seen live, and
    // only once its atlas is baked (the first sight of a slime shows the loop at once). The bulb
    // (`think` variant 2) gets a state too, for its exit.
    if (!sub && hasTake(slime.anim, slime.variant)) {
      slime.wait = startWait(
        slime.anim,
        slime.variant,
        `${slime.id}:wait:${slime.entries}`,
        slime.since,
        !first && !slime.quiet && this.#canWait(slime),
        this.#speed,
      );
    } else slime.wait = undefined;
    if (!sub && slime.anim === "idle") {
      slime.idleTurns = 0;
      slime.idleTurnAt = idleTurnAt(slime.id, 0, slime.since, this.#idleTurnMs);
    } else slime.idleTurnAt = undefined;
  }

  /** Diffs the roster into the slime set; true when the main slimes, a colour or a project changed. */
  apply(input: SceneInput, now: number, holdMs = 2000, opts: ApplyOptions = {}): boolean {
    this.#speed = opts.speed ?? this.#speed;
    this.#canWait = opts.canWait ?? this.#canWait;
    this.#canExit = opts.canExit ?? this.#canExit;
    this.#canAppear = opts.canAppear ?? this.#canAppear;
    const phase = input.phase ?? "live";
    const observed = this.#prevPhase === "live" && phase === "live";
    this.#prevPhase = phase;
    // Sessions the roster already held, live, at the last apply: one that only becomes visible now
    // (its project was made active again) fades in; a genuinely new or resumed (ended before)
    // session appears.
    const known = this.#known;
    this.#known = new Set(
      input.sessions.filter((s) => s.state !== "ended").map((s) => s.sessionId),
    );
    let changed = false;
    const born: Slime[] = [];
    const wanted = new Set<string>();
    const colors = new Map(input.projects.map((p) => [p.projectId, p.color]));
    const shapes = new Map(input.projects.map((p) => [p.projectId, shapeIndex(p.shape)]));
    for (const session of input.sessions) {
      if (!isProjectActive(input.projects, session.projectId)) continue;
      const id = slimeId(session.sessionId);
      let slime = this.slimes.get(id);
      if (session.state === "ended") {
        if (slime === undefined) continue;
        if (!slime.leaving) {
          if (!observed) continue;
          slime.leaving = true;
          slime.anim = "end";
          slime.since = now;
          slime.pending = null;
        }
        wanted.add(id);
        continue;
      }
      wanted.add(id);
      const color = colors.get(session.projectId) ?? FALLBACK_COLOR;
      const shape = shapes.get(session.projectId) ?? 0;
      const mapped = mapStatus(session);
      let raw: SlimeAnim = mapped;
      const unseen = session.unseenTurnEndAt !== null && session.unseenTurnEndAt !== undefined;
      const err = session.toolErrorAt ? Date.parse(session.toolErrorAt) : null;
      const stateSince = session.stateSince ? Date.parse(String(session.stateSince)) || 0 : 0;
      if (slime === undefined) {
        slime = slimeOf(
          {
            id,
            kind: "main",
            sessionId: session.sessionId,
            projectId: session.projectId,
            color,
            shape,
            anim: raw,
            bornAt: now,
            since: now,
            pending: null,
            leaving: false,
            raw,
            unseen,
            awakeCount: 0,
          },
          { toolErrorAt: err, mapped },
        );
        slime.stateSince = stateSince;
        if (raw === "sleep") born.push(slime);
        if (raw === "sleep" && this.#awake(slime, now)) slime.anim = "idle";
        else if (observed && !known.has(session.sessionId) && raw !== "call" && raw !== "sleep") {
          // A session that arrives while the meadow is open: the slime appears (round 3), then
          // shows its status. A first snapshot or a resync fades in instead (no 500 clouds).
          slime.anim = "appear";
          slime.pending = raw;
          slime.quiet = false;
          // Not baked yet: stay undrawn until it is (the engine bakes it), or fade in at the deadline.
          if (!this.#canAppear(slime)) slime.arrivalDeadline = now + ARRIVAL_WAIT_MS;
        }
        this.slimes.set(id, slime);
        this.#touch(slime);
        changed = true;
        continue;
      }
      slime.unseen = unseen;
      slime.stateSince = stateSince;
      if (this.#flinches(slime, mapped, err, observed, now)) raw = "oops";
      else if (slime.errUntil !== undefined) raw = slime.mapped === mapped ? "oops" : mapped;
      if (slime.errUntil !== undefined && raw !== "oops") slime.errUntil = undefined;
      slime.mapped = mapped;
      slime.toolErrorAt = err;
      if (raw !== slime.raw) slime.quiet = !observed;
      slime.raw = raw;
      if (slime.leaving) {
        // The session came back (resumed) while its end was playing.
        slime.leaving = false;
        slime.anim = raw;
        slime.since = now;
        slime.pending = null;
        continue;
      }
      if (raw === "sleep" && this.#awake(slime, now)) {
        // Selected (or just deselected): the sleeper shows awake at once, no hold.
        if (slime.anim === "idle") slime.pending = null;
        else if (slime.wait !== undefined && hasExit(slime.anim, slime.variant)) {
          // A wait with an exit part plays it before the awake idle shows.
          this.#applyRaw(slime, "idle", now, holdMs);
        } else showNow(slime, "idle", now);
      } else this.#applyRaw(slime, raw, now, holdMs);
      if (slime.color !== color || slime.shape !== shape || slime.projectId !== session.projectId) {
        slime.color = color;
        slime.shape = shape;
        slime.projectId = session.projectId;
        changed = true;
      }
    }
    for (const [id, slime] of [...this.slimes]) {
      if (slime.kind !== "main" || wanted.has(id)) continue;
      if (observed) {
        // The session left the roster while it was live and observed: a hub action removed it
        // (a swept asleep session, a removed or deactivated project). It plays `end` first; a
        // slime already ending finishes it. Its subagents leave at once (below).
        if (!slime.leaving) {
          slime.leaving = true;
          slime.anim = "end";
          slime.since = now;
          slime.pending = null;
        }
        continue;
      }
      // A first snapshot or a resync: no event was seen, so it goes at once.
      this.slimes.delete(id);
      this.dorm.release(id);
      changed = true;
    }
    this.#applySubagents(input.subagents ?? [], observed, now, holdMs);
    for (const slime of this.slimes.values()) this.#touch(slime);
    if (this.#host !== null) {
      this.#placeBorn(born, now);
      this.#dormPass(now);
    }
    return changed;
  }

  /**
   * Whether this roster update starts a flinch: the session's `toolErrorAt` moved forward on a
   * live roster, and the status the slime shows or is about to show is a working one or idle
   * (a waiting or sleeping slime does not flinch). Sets the window the flinch lasts.
   */
  #flinches(
    slime: Slime,
    mapped: SlimeAnim,
    err: number | null,
    observed: boolean,
    now: number,
  ): boolean {
    if (!observed || err === null || (slime.toolErrorAt !== null && err <= slime.toolErrorAt)) {
      return false;
    }
    if (!FLINCHES.has(mapped)) return false;
    slime.errUntil = now + playMs("oops", this.#speed);
    return true;
  }

  /** Subagent slimes, after the mains so the parents' presence is known. */
  #applySubagents(
    subagents: readonly SubStatus[],
    observed: boolean,
    now: number,
    holdMs: number,
  ): void {
    const wanted = new Set<string>();
    for (const sub of subagents) {
      const parent = this.slimes.get(slimeId(sub.sessionId));
      if (parent === undefined || parent.leaving) continue;
      const id = subId(sub.sessionId, sub.agentId);
      let slime = this.slimes.get(id);
      const raw = mapSubagent(sub);
      if (sub.state === "finished") {
        if (slime === undefined) continue;
        if (!slime.leaving) {
          if (!observed) continue;
          slime.leaving = true;
          slime.anim = raw;
          slime.since = now;
          slime.pending = null;
        }
        wanted.add(id);
        continue;
      }
      wanted.add(id);
      if (slime === undefined) {
        slime = slimeOf(
          {
            id,
            kind: "sub",
            sessionId: sub.sessionId,
            agentId: sub.agentId,
            projectId: parent.projectId,
            color: parent.color,
            shape: parent.shape,
            anim: "sub-in",
            bornAt: now,
            since: now,
            pending: null,
            leaving: false,
            raw,
            unseen: false,
            awakeCount: 0,
          },
          { toolErrorAt: null, mapped: raw },
        );
        this.slimes.set(id, slime);
        continue;
      }
      slime.color = parent.color;
      slime.shape = parent.shape;
      slime.projectId = parent.projectId;
      slime.raw = raw;
      if (slime.leaving) {
        // Back from `finished` (reopened) while its end was playing: the end is cancelled.
        slime.leaving = false;
        slime.anim = raw;
        slime.since = now;
        slime.pending = null;
      } else if (slime.anim !== "sub-in") applyRaw(slime, raw, now, holdMs);
    }
    for (const [id, slime] of [...this.slimes]) {
      if (slime.kind === "sub" && !wanted.has(id)) this.slimes.delete(id);
    }
  }

  /** Whether a sleeping main slime shows `idle`: its session is selected or was lately. */
  #awake(slime: Slime, now: number): boolean {
    if (this.selection?.sessionId === slime.sessionId) return true;
    return slime.awakeUntil !== undefined && now < slime.awakeUntil;
  }

  /**
   * The route's selection changed (AD-90). A selected asleep session shows `idle` at once; when
   * the selection leaves, it stays awake a seeded 10-30 s. True when the selection changed.
   */
  select(next: Selection, now: number): boolean {
    const prev = this.selection;
    if (sameSelection(prev, next)) return false;
    this.selection = next;
    if (prev !== null && prev.sessionId !== next?.sessionId) {
      const m = this.slimes.get(slimeId(prev.sessionId));
      if (m !== undefined && m.raw === "sleep") {
        m.bedtime = true;
        const rnd = mulberry32(fnv1a(`${m.sessionId}:awake:${m.awakeCount++}`));
        m.awakeUntil = now + AWAKE_MIN_MS + rnd() * AWAKE_SPAN_MS;
      }
    }
    if (next !== null) {
      const m = this.slimes.get(slimeId(next.sessionId));
      if (m !== undefined && !m.leaving) {
        m.awakeUntil = undefined;
        if (m.raw === "sleep") {
          m.bedtime = true;
          this.#interrupt(m, now);
          if (m.anim !== "idle") showNow(m, "idle", now);
          else m.pending = null;
          this.#touch(m);
        }
      }
    }
    return true;
  }

  /** Per frame: shows pending animations when their hold ends and removes finished ends. */
  tick(now: number, holdMs: number, speed: number): boolean {
    this.#speed = speed;
    let removed = false;
    for (const [id, slime] of this.slimes) {
      const sub = slime.kind === "sub";
      if (slime.leaving) {
        const ms = playMs(slime.anim, speed, sub, slime.variant);
        if (isEnd(slime.anim) && now - slime.since >= ms) {
          this.slimes.delete(id);
          if (!sub) this.dorm.release(id);
          if (!sub) removed = true;
        }
        continue;
      }
      if (sub) {
        if (slime.anim === "sub-in") {
          if (now - slime.since >= playMs("sub-in", speed, true, slime.variant)) {
            showNow(slime, slime.raw, now);
          }
        } else tickSmooth(slime, now, holdMs);
        this.#touch(slime);
        continue;
      }
      if (slime.errUntil !== undefined && now >= slime.errUntil) {
        // The flinch window is over: a pending flinch is dropped, the mapped status takes over.
        slime.errUntil = undefined;
        slime.raw = slime.mapped;
        this.#applyRaw(slime, slime.raw, now, holdMs);
      }
      if (
        slime.awakeUntil !== undefined &&
        this.selection?.sessionId !== slime.sessionId &&
        now >= slime.awakeUntil
      ) {
        // The awake window is over: a still-asleep session goes back to sleep (normal smoothing).
        slime.awakeUntil = undefined;
        this.#applyRaw(slime, slime.raw, now, holdMs);
      }
      if (slime.arrivalDeadline !== undefined) {
        if (slime.anim !== "appear") slime.arrivalDeadline = undefined;
        else if (this.#canAppear(slime)) {
          slime.arrivalDeadline = undefined;
          slime.since = now;
        } else if (now >= slime.arrivalDeadline) {
          // A slow bake never hides a session: the usual fade-in, with its status.
          slime.arrivalDeadline = undefined;
          slime.bornAt = now;
          showNow(slime, slime.raw, now);
        } else continue;
      }
      if (slime.wait?.exitDue !== undefined && now >= slime.wait.exitDue) {
        slime.wait.exitDue = undefined;
        if (this.#canExit(slime)) startExit(slime.wait, now);
      }
      tickSmooth(slime, now, this.#hold(slime, holdMs));
      this.#touch(slime);
      if (slime.wait !== undefined) advanceWait(slime.wait, now, speed);
      if (slime.anim === "idle" && slime.idleTurnAt !== undefined && now >= slime.idleTurnAt) {
        // An idle turn: the other idle variant, the frames restart; smoothing is untouched.
        const n = variantCount("idle", false);
        slime.variant = (slime.variant + 1) % n;
        slime.frameSince = now;
        slime.idleTurns++;
        slime.idleTurnAt = idleTurnAt(slime.id, slime.idleTurns, now, this.#idleTurnMs);
      }
    }
    if (this.#host !== null) this.#dormPass(now);
    return removed;
  }

  /**
   * Slimes that first appear asleep (a first snapshot, a resync, a project made active, a
   * session seen again) stand in the pile at once, with the usual fade-in and no walk (FB-58 D6).
   * With no pile the oldest founds it at its seeded home and the rest appear after it, oldest
   * nearest the middle.
   */
  #placeBorn(born: Slime[], now: number): void {
    if (born.length === 0) return;
    this.#settle();
    born.sort(byAge);
    const first = born[0] as Slime;
    const fresh = this.dorm.anchor === null;
    const slots = this.dorm.assignBatch(
      born.map((s) => s.id),
      homeFraction(first.sessionId),
    );
    for (const slime of born) {
      const slot = slots.get(slime.id) ?? null;
      slime.dorm =
        slot === null
          ? { phase: "out", slot: null, since: now, delay: 0 }
          : { phase: "rest", slot, since: now, delay: 0 };
      if (fresh && slime !== first) slime.bornAt = now + FADE_MS;
    }
  }

  /** Whether any slime sleeps outside the pile (carried away, or no room). */
  #hasOutsider(): boolean {
    for (const slime of this.slimes.values()) if (slime.dorm?.phase === "out") return true;
    return false;
  }

  /**
   * No pile but an outsider still sleeps (the pile emptied around it, or its only member was
   * carried off): the oldest outsider that no hand holds founds the pile again where it stands.
   */
  #settle(): void {
    const host = this.#host;
    if (host === null || this.dorm.anchor !== null) return;
    let best: Slime | undefined;
    for (const slime of this.slimes.values()) {
      if (slime.dorm?.phase !== "out" || slime.leaving) continue;
      if (best === undefined || byAge(slime, best) < 0) best = slime;
    }
    if (best === undefined || host.held(best.id)) return;
    const at = host.position(best.id);
    const field = host.field(best.projectId);
    if (at === undefined || field === null) return;
    this.dorm.found(best.id, at, field);
    best.dorm = { phase: "rest", slot: 0, since: 0, delay: 0 };
  }

  /** A hand takes a slime: it leaves the pile at once (its slot frees once it is a pitch away). */
  lifted(id: string, now: number): void {
    const slime = this.slimes.get(id);
    if (slime === undefined) return;
    if (slime.kind === "main" && slime.raw === "sleep") slime.bedtime = true;
    if (slime.dorm === undefined) return;
    this.dorm.leave(id);
    const asleep = slime.raw === "sleep" || slime.anim === "sleep";
    slime.dorm = asleep ? { phase: "out", slot: null, since: now, delay: 0 } : undefined;
  }

  /** Whether a slime stands on the slot it holds. */
  #inSlot(slime: Slime): boolean {
    const to = this.dorm.pointOf(slime.id);
    const at = this.#host?.position(slime.id);
    return to !== null && at !== undefined && Math.hypot(to.x - at.x, to.y - at.y) < 1;
  }

  /**
   * A sleeper activated on its way to sleep (FB-122) stays awake where it is: in its slot it
   * rests there, elsewhere the slot is given up and it takes one again at bedtime.
   */
  #interrupt(slime: Slime, now: number): void {
    if (slime.dorm?.phase !== "gather") return;
    if (this.#inSlot(slime)) {
      slime.dorm = { phase: "rest", slot: slime.dorm.slot, since: now, delay: 0 };
      return;
    }
    this.dorm.release(slime.id);
    slime.dorm = { phase: "out", slot: null, since: now, delay: 0 };
  }

  /** A member whose status moved on and now shows it: it steps one pitch out of the pile. */
  #wake(slime: Slime, now: number): void {
    const host = this.#host;
    const d = slime.dorm;
    if (host === null || d === undefined || d.slot === null) return;
    const field = host.field(slime.projectId);
    const rnd = mulberry32(fnv1a(`${slime.sessionId}:leave:${slime.leaves ?? 0}`));
    slime.leaves = (slime.leaves ?? 0) + 1;
    const at = this.dorm.leavePoint(d.slot, rnd);
    this.dorm.leave(slime.id);
    slime.dorm =
      at === null || field === null
        ? undefined
        : {
            phase: "leave",
            slot: null,
            since: now,
            delay: 0,
            to: { fx: (at.x - field.x) / field.w, fy: (at.y - field.y) / field.h },
          };
  }

  /**
   * The yawn before the walk (FB-58 D5): played in place when the slime must walk at least
   * `YAWN_MIN_PX` to its slot, not for a slime whose change came with a first snapshot or a
   * resync, and not while its extra atlas is not baked. One of the two takes is drawn per yawn.
   * `delay` holds the walk back for the length of the take.
   */
  #yawn(slime: Slime, host: DormHost, bedtime = false): void {
    const d = slime.dorm;
    const to = this.dorm.pointOf(slime.id);
    const at = host.position(slime.id);
    if (d === undefined || to === null || at === undefined) return;
    // At bedtime (FB-122) it yawns wherever it stands, in its slot too.
    if (!bedtime && (slime.quiet || Math.hypot(to.x - at.x, to.y - at.y) < YAWN_MIN_PX)) return;
    if (host.canYawn?.(slime) === false) return;
    const n = variantCount("yawn", false);
    const take = fnv1a(`${slime.sessionId}:yawn:${slime.yawns ?? 0}`) % n;
    slime.yawns = (slime.yawns ?? 0) + 1;
    d.yawn = take;
    d.delay = playMs("yawn", this.#speed, false, take) / 1000;
  }

  /**
   * Dormitory membership, from what smoothing shows (FB-58 D4): a slime that shows `sleep`
   * founds the pile where it stands when there is none, else takes the nearest free slot and
   * gathers there; a gatherer whose raw status left `sleep` is cut; a member that woke steps out.
   * Runs after the roster and the hold have settled the shown animations.
   */
  #dormPass(now: number): void {
    const joiners: Slime[] = [];
    for (const slime of this.slimes.values()) {
      if (slime.kind !== "main") continue;
      const d = slime.dorm;
      if (slime.leaving) {
        // An end plays where it stands; a walk to the pile or out of it is dropped.
        if (d?.phase === "gather" || d?.phase === "leave") {
          this.dorm.release(slime.id);
          slime.dorm = undefined;
        }
        continue;
      }
      const asleep = slime.raw === "sleep";
      // A real change of state ends what was owed.
      if (!asleep) slime.bedtime = false;
      const shownSleep = slime.anim === "sleep";
      if (d === undefined) {
        if (shownSleep) joiners.push(slime);
      } else if (d.phase === "gather") {
        if (!asleep) {
          // Resumed or nudged on the way: it stands where it is and shows its new status. One
          // that yawns in its slot is still a member, and steps out as a resting one does.
          if (this.#inSlot(slime)) {
            slime.dorm = { phase: "rest", slot: d.slot, since: now, delay: 0 };
          } else {
            this.dorm.release(slime.id);
            slime.dorm = undefined;
          }
        }
      } else if (d.phase === "rest") {
        if (!asleep && !shownSleep) this.#wake(slime, now);
      } else if (d.phase === "leave") {
        if (asleep && shownSleep) {
          slime.dorm = undefined;
          joiners.push(slime);
        }
      } else if (!asleep && !shownSleep) slime.dorm = undefined;
    }
    this.#settle();
    this.#join(joiners, now);
    this.#bedtimePass(now);
  }

  /** The new sleepers found the pile or gather to it, oldest first. */
  #join(joiners: Slime[], now: number): void {
    if (joiners.length === 0) return;
    joiners.sort(byAge);
    const host = this.#host as DormHost;
    for (const slime of joiners) {
      if (this.dorm.anchor === null) {
        const at = host.position(slime.id);
        const field = host.field(slime.projectId);
        // Nothing to found with yet, or a held outsider is about to: try again next frame.
        if (at === undefined || field === null || this.#hasOutsider()) continue;
        this.dorm.found(slime.id, at, field);
        slime.dorm = { phase: "rest", slot: 0, since: now, delay: 0 };
        continue;
      }
      const slot = this.dorm.assign(slime.id);
      if (slot === null) {
        slime.dorm = { phase: "out", slot: null, since: now, delay: 0 };
        continue;
      }
      slime.dorm = { phase: "gather", slot, since: now, delay: 0 };
      this.#yawn(slime, host);
    }
  }

  /**
   * The way to sleep for a slime that owes it (FB-122), once it shows `sleep` and neither the
   * awake time nor a hand, a landing or a bubble keeps it: it takes its slot (the one it holds,
   * else a free one), yawns and walks there; in its slot it only yawns. Owed once: it cannot
   * play again until the slime is activated or handled again.
   */
  #bedtimePass(now: number): void {
    const host = this.#host as DormHost;
    for (const slime of this.slimes.values()) {
      if (slime.bedtime !== true || slime.leaving || slime.anim !== "sleep") continue;
      if (this.#awake(slime, now) || host.held(slime.id)) continue;
      const d = slime.dorm;
      // No pile to join yet: next frame.
      if (d === undefined || d.phase === "leave") continue;
      slime.bedtime = false;
      let slot = d.slot;
      if (d.phase === "out") {
        // The slot it was carried from may still be blocked by itself.
        this.dorm.release(slime.id);
        slot = this.dorm.assign(slime.id);
        // No room in the field: it sleeps where it is.
        if (slot === null) continue;
      }
      // One that has just joined may have its yawn already.
      if (d.phase === "gather" && d.yawn !== undefined) continue;
      slime.dorm = { phase: "gather", slot, since: now, delay: 0 };
      this.#yawn(slime, host, true);
    }
  }
}
