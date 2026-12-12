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
import { fnv1a, mulberry32 } from "./prng.ts";
import { type Selection, sameSelection, slimeId, subId } from "./select.ts";
import { applyRaw, isUrgent, type Smooth, showNow, tickSmooth } from "./smoothing.ts";
import { mapStatus, mapSubagent } from "./status-map.ts";
import { IDLE_TURN_MS, idleTurnAt, pickVariant } from "./variant.ts";
import {
  advanceWait,
  exitMs,
  hasExit,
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
    Pick<Session, "activity" | "alert" | "unseenTurnEndAt" | "toolErrorAt" | "backgroundTasks">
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
}

/** The FB-26 dot shows over an idle or asleep main slime whose session has an unseen update. */
export const showsDot = (s: Slime): boolean =>
  s.kind === "main" &&
  s.unseen &&
  (s.anim === "idle" || isWaitStatus(s.anim) || s.anim === "sleep");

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
  selection: Selection = null;
  #prevPhase: string | null = null;
  #known: ReadonlySet<string> = new Set();
  readonly #idleTurnMs: readonly [number, number];
  #speed = 1;
  #canWait: (slime: Slime) => boolean = () => true;

  constructor(options: SceneOptions = {}) {
    this.#idleTurnMs = options.idleTurnMs ?? IDLE_TURN_MS;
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
      return Math.max(holdMs, slime.wait.exitSince - slime.since + exitMs(slime.anim, this.#speed));
    }
    return holdMs;
  }

  /**
   * A new raw animation for a main slime. A wait animation with an exit part (the spyglass, the
   * alarm clock) plays it before the next status shows, unless that status is urgent (`call`,
   * `end`); the raw status coming back to the same wait cancels the exit. Everything else is
   * smoothing's plain rule.
   */
  #applyRaw(slime: Slime, raw: SlimeAnim, now: number, holdMs: number): void {
    const wait = slime.wait;
    if (wait !== undefined) {
      if (raw === slime.anim) {
        if (wait.phase === "exit") resumeWait(wait, now, this.#speed);
      } else if (wait.phase !== "exit" && hasExit(slime.anim) && !isUrgent(raw)) {
        startExit(wait, now);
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
    // only once its atlas is baked (the first sight of a slime shows the loop at once).
    if (!sub && isWaitStatus(slime.anim)) {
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
    const phase = input.phase ?? "live";
    const observed = this.#prevPhase === "live" && phase === "live";
    this.#prevPhase = phase;
    // Sessions the roster already held at the last apply: one that only becomes visible now
    // (its project was made active again) fades in; only a genuinely new session appears.
    const known = this.#known;
    this.#known = new Set(input.sessions.map((s) => s.sessionId));
    let changed = false;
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
        if (raw === "sleep" && this.#awake(slime, now)) slime.anim = "idle";
        else if (
          observed &&
          !known.has(session.sessionId) &&
          raw !== "call" &&
          raw !== "sleep" &&
          (opts.canAppear?.(slime) ?? true)
        ) {
          // A session that arrives while the meadow is open: the slime appears (round 3), then
          // shows its status. A first snapshot or a resync fades in instead (no 500 clouds).
          slime.anim = "appear";
          slime.pending = raw;
          slime.quiet = false;
        }
        this.slimes.set(id, slime);
        this.#touch(slime);
        changed = true;
        continue;
      }
      slime.unseen = unseen;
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
        else if (slime.wait !== undefined && hasExit(slime.anim)) {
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
      changed = true;
    }
    this.#applySubagents(input.subagents ?? [], observed, now, holdMs);
    for (const slime of this.slimes.values()) this.#touch(slime);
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
        const rnd = mulberry32(fnv1a(`${m.sessionId}:awake:${m.awakeCount++}`));
        m.awakeUntil = now + AWAKE_MIN_MS + rnd() * AWAKE_SPAN_MS;
      }
    }
    if (next !== null) {
      const m = this.slimes.get(slimeId(next.sessionId));
      if (m !== undefined && !m.leaving) {
        m.awakeUntil = undefined;
        if (m.raw === "sleep") {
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
    return removed;
  }
}
