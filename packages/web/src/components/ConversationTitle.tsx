import type { CSSProperties } from "react";

/**
 * The conversation header's title block (FB-61): a small muted line with the project's colour
 * mark and name above the session title (titles repeat, the project says who is talking). A
 * subagent trace passes its own heading in `title`, so it reads project, session, subagent.
 */
export function ConversationTitle({
  title,
  projectName,
  projectColor,
}: {
  title: string;
  projectName?: string;
  projectColor?: string;
}) {
  return (
    <div className="conversation-titles">
      {projectName && (
        <div
          className="conversation-crumb"
          title={projectName}
          style={projectColor ? ({ "--project-color": projectColor } as CSSProperties) : undefined}
        >
          <span className="conversation-crumb-mark" aria-hidden="true" />
          <span className="conversation-crumb-name">{projectName}</span>
        </div>
      )}
      <h2 title={title}>{title}</h2>
    </div>
  );
}
