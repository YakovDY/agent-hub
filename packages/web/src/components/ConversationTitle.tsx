import type { CSSProperties, ReactNode } from "react";

/**
 * The conversation header's title block (FB-61): a small muted line with the project's colour
 * mark and name above the session title (titles repeat, the project says who is talking). A
 * subagent trace passes its own heading in `title`, so it reads project, session, subagent.
 * `children` replaces the plain heading (FB-57: the renameable heading of a main session).
 */
export function ConversationTitle({
  title,
  projectName,
  projectColor,
  machineLabel,
  machineIcon,
  status,
  usage,
  children,
}: {
  title: string;
  projectName?: string;
  projectColor?: string;
  /** FB-83: the computer the project is on, after its name. */
  machineLabel?: string | undefined;
  /** FB-125: the computer's system, before its name. */
  machineIcon?: ReactNode;
  /** FB-70: the short live-status chip, at the end of the crumb line. */
  status?: ReactNode;
  /** FB-91: the usage indicator (battery), left of the status; it draws nothing without data. */
  usage?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="conversation-titles">
      {(projectName || status || usage) && (
        <div className="conversation-crumb-line">
          {projectName && (
            <div
              className={machineLabel ? "conversation-crumb has-machine" : "conversation-crumb"}
              title={machineLabel ? `${projectName} · ${machineLabel}` : projectName}
              style={
                projectColor ? ({ "--project-color": projectColor } as CSSProperties) : undefined
              }
            >
              <span className="conversation-crumb-mark" aria-hidden="true" />
              <span className="conversation-crumb-name">{projectName}</span>
              {machineLabel && (
                <span className="machine-label">
                  · {machineIcon}
                  {machineLabel}
                </span>
              )}
            </div>
          )}
          {(status || usage) && (
            <div className="conversation-crumb-tools">
              {usage}
              {status}
            </div>
          )}
        </div>
      )}
      {children ? (
        <div className="conversation-title-line">{children}</div>
      ) : (
        <h2 title={title}>{title}</h2>
      )}
    </div>
  );
}
