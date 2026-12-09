import type { Project, Session } from "@agent-hub/contract";
import { isProjectActive } from "../../state/inactive.ts";
import { endDurationMs } from "./anim.ts";
import { applyRaw, type Smooth, tickSmooth } from "./smoothing.ts";
import { mapStatus } from "./status-map.ts";

/** Colour of a session whose project is not in the roster (a palette grey). */
export const FALLBACK_COLOR = "#8B8D98";

/** What the scene reads of the roster store. */
export interface SceneInput {
  projects: readonly Project[];
  sessions: readonly StatusSession[];
  /** The roster's phase; absent counts as `live`. */
  phase?: string;
}

/** A session as the scene reads it: identity plus what the status map needs. */
export type StatusSession = Pick<Session, "sessionId" | "projectId" | "state"> &
  Partial<Pick<Session, "activity" | "alert">>;

/** One main slime as the scene knows it; the renderer never sees roster data (AD-82). */
export interface Slime extends Smooth {
  /** `s:<sessionId>` (AD-83). */
  id: string;
  sessionId: string;
  projectId: string;
  color: string;
  /** When the slime appeared, for the fade-in (ms, the engine's clock). */
  bornAt: number;
  /** An observed end is playing; the slime leaves when it finishes. */
  leaving: boolean;
}

export const slimeId = (sessionId: string): string => `s:${sessionId}`;

/**
 * The slime set: one per non-ended session of an active project, in its project's colour
 * (R2; AD-82), each showing the smoothed animation of its status (AD-86, AD-87). A session
 * that becomes `ended` while the roster stays `live` plays `end` once and then leaves; any
 * other disappearance (removal, inactive project, an end seen in a first snapshot or a resync)
 * removes the slime at once. Rebuilt only when the roster changes; `tick` runs per frame.
 */
export class Scene {
  readonly slimes = new Map<string, Slime>();
  #prevPhase: string | null = null;

  /** Diffs the roster into the slime set; true when the set, a colour or a project changed. */
  apply(input: SceneInput, now: number, holdMs = 2000): boolean {
    const phase = input.phase ?? "live";
    const observed = this.#prevPhase === "live" && phase === "live";
    this.#prevPhase = phase;
    let changed = false;
    const wanted = new Set<string>();
    const colors = new Map(input.projects.map((p) => [p.projectId, p.color]));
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
      const raw = mapStatus(session);
      if (slime === undefined) {
        slime = {
          id,
          sessionId: session.sessionId,
          projectId: session.projectId,
          color,
          anim: raw,
          bornAt: now,
          since: now,
          pending: null,
          leaving: false,
        };
        this.slimes.set(id, slime);
        changed = true;
        continue;
      }
      if (slime.leaving) {
        // The session came back (resumed) while its end was playing.
        slime.leaving = false;
        slime.anim = raw;
        slime.since = now;
        slime.pending = null;
        continue;
      }
      applyRaw(slime, raw, now, holdMs);
      if (slime.color !== color || slime.projectId !== session.projectId) {
        slime.color = color;
        slime.projectId = session.projectId;
        changed = true;
      }
    }
    for (const id of [...this.slimes.keys()]) {
      if (!wanted.has(id)) {
        this.slimes.delete(id);
        changed = true;
      }
    }
    return changed;
  }

  /** Per frame: shows pending animations when their hold ends and removes finished `end`s. */
  tick(now: number, holdMs: number, speed: number): boolean {
    let removed = false;
    const endMs = endDurationMs(speed);
    for (const [id, slime] of this.slimes) {
      if (slime.leaving) {
        if (now - slime.since >= endMs) {
          this.slimes.delete(id);
          removed = true;
        }
      } else tickSmooth(slime, now, holdMs);
    }
    return removed;
  }
}
