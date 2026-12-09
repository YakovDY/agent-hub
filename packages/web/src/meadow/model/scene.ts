import {
  type Project,
  type Session,
  SLIME_SHAPES,
  type SubagentSummary,
} from "@agent-hub/contract";
import { isProjectActive } from "../../state/inactive.ts";
import { endDurationMs, isEnd, playMs, type SlimeAnim } from "./anim.ts";
import { fnv1a, mulberry32 } from "./prng.ts";
import { type Selection, sameSelection, slimeId, subId } from "./select.ts";
import { applyRaw, type Smooth, showNow, tickSmooth } from "./smoothing.ts";
import { mapStatus, mapSubagent } from "./status-map.ts";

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
  Partial<Pick<Session, "activity" | "alert" | "unseenTurnEndAt">>;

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
}

/** The FB-26 dot shows over an idle or asleep main slime whose session has an unseen update. */
export const showsDot = (s: Slime): boolean =>
  s.kind === "main" && s.unseen && (s.anim === "idle" || s.anim === "sleep");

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
export class Scene {
  readonly slimes = new Map<string, Slime>();
  selection: Selection = null;
  #prevPhase: string | null = null;

  /** Diffs the roster into the slime set; true when the main slimes, a colour or a project changed. */
  apply(input: SceneInput, now: number, holdMs = 2000): boolean {
    const phase = input.phase ?? "live";
    const observed = this.#prevPhase === "live" && phase === "live";
    this.#prevPhase = phase;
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
      const raw = mapStatus(session);
      const unseen = session.unseenTurnEndAt !== null && session.unseenTurnEndAt !== undefined;
      if (slime === undefined) {
        slime = {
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
        };
        if (raw === "sleep" && this.#awake(slime, now)) slime.anim = "idle";
        this.slimes.set(id, slime);
        changed = true;
        continue;
      }
      slime.unseen = unseen;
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
        if (slime.anim !== "idle") showNow(slime, "idle", now);
        else slime.pending = null;
      } else applyRaw(slime, raw, now, holdMs);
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
    return changed;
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
        slime = {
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
        };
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
        }
      }
    }
    return true;
  }

  /** Per frame: shows pending animations when their hold ends and removes finished ends. */
  tick(now: number, holdMs: number, speed: number): boolean {
    let removed = false;
    const endMs = endDurationMs(speed);
    for (const [id, slime] of this.slimes) {
      const sub = slime.kind === "sub";
      if (slime.leaving) {
        const ms = sub ? playMs(slime.anim, speed, true) : endMs;
        if (isEnd(slime.anim) && now - slime.since >= ms) {
          this.slimes.delete(id);
          if (!sub) removed = true;
        }
        continue;
      }
      if (sub) {
        if (slime.anim === "sub-in") {
          if (now - slime.since >= playMs("sub-in", speed, true)) showNow(slime, slime.raw, now);
        } else tickSmooth(slime, now, holdMs);
        continue;
      }
      if (
        slime.awakeUntil !== undefined &&
        this.selection?.sessionId !== slime.sessionId &&
        now >= slime.awakeUntil
      ) {
        // The awake window is over: a still-asleep session goes back to sleep (normal smoothing).
        slime.awakeUntil = undefined;
        applyRaw(slime, slime.raw, now, holdMs);
      }
      tickSmooth(slime, now, holdMs);
    }
    return removed;
  }
}
