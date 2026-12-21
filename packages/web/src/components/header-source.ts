import type { Project, Session } from "@agent-hub/contract";
import { fallbackLabel, sessionLabel, titleLabel } from "./SessionRow.tsx";

/** What a conversation header shows about the session: its project and its heading. */
export interface HeaderSource {
  /** The project of the session, when it is known (roster first, else the page's). */
  project: Project | undefined;
  projectId: string | undefined;
  title: string;
}

/**
 * FB-101: the roster's session wins (it is live); a session the roster lacks (opened from the
 * history, by a link or after a reload) takes its project and the history's title from the page
 * (`session`); with neither, the id's short form as before.
 */
export function headerSource(
  sessionId: string,
  rosterSession: Session | undefined,
  pageSession: { projectId: string; title: string | null } | null | undefined,
  projects: readonly Project[],
): HeaderSource {
  const projectId = rosterSession?.projectId ?? pageSession?.projectId;
  const project =
    projectId === undefined ? undefined : projects.find((p) => p.projectId === projectId);
  const name = project?.name;
  const title = rosterSession
    ? sessionLabel(rosterSession, name)
    : pageSession
      ? titleLabel(pageSession.title, sessionId, name)
      : fallbackLabel(sessionId, name);
  return { project, projectId, title };
}
