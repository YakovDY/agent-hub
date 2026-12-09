import type { Project, Session } from "@agent-hub/contract";
import { isProjectActive } from "../../state/inactive.ts";
import type { MainAnim } from "../art/frames.ts";

/** Colour of a session whose project is not in the roster (a palette grey). */
export const FALLBACK_COLOR = "#8B8D98";

/** What the scene reads of the roster store. */
export interface SceneInput {
  projects: readonly Project[];
  sessions: readonly Session[];
}

/** One main slime as the scene knows it; the renderer never sees roster data (AD-82). */
export interface Slime {
  /** `s:<sessionId>` (AD-83). */
  id: string;
  sessionId: string;
  projectId: string;
  color: string;
  /** The animation the roster asks for; smoothing and the full status map arrive with S1b. */
  anim: MainAnim;
  /** When the slime appeared, for the fade-in (ms, the engine's clock). */
  bornAt: number;
  /** When the shown animation started (ms). */
  since: number;
}

export const slimeId = (sessionId: string): string => `s:${sessionId}`;

/**
 * The slime set: one per non-ended session of an active project, in its project's colour
 * (R2; AD-82). Rebuilt only when the roster changes. S1a has no `end` animation, so an ended
 * session, a removed one or one of an inactive project leaves at once and is never drawn
 * again until it qualifies.
 */
export class Scene {
  readonly slimes = new Map<string, Slime>();

  /** Diffs the roster into the slime set; true when the set, a colour or a project changed. */
  apply(input: SceneInput, now: number): boolean {
    let changed = false;
    const wanted = new Set<string>();
    const colors = new Map(input.projects.map((p) => [p.projectId, p.color]));
    for (const session of input.sessions) {
      if (session.state === "ended") continue;
      if (!isProjectActive(input.projects, session.projectId)) continue;
      const id = slimeId(session.sessionId);
      wanted.add(id);
      const color = colors.get(session.projectId) ?? FALLBACK_COLOR;
      const slime = this.slimes.get(id);
      if (slime === undefined) {
        this.slimes.set(id, {
          id,
          sessionId: session.sessionId,
          projectId: session.projectId,
          color,
          anim: "idle",
          bornAt: now,
          since: now,
        });
        changed = true;
      } else if (slime.color !== color || slime.projectId !== session.projectId) {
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
}
