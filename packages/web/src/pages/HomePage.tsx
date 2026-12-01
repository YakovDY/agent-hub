import type { Device } from "@agent-hub/contract";
import type { CSSProperties } from "react";
import { useRoster } from "../app-state.ts";
import { linkTo } from "../router.ts";

/**
 * The sidebar: one group per project in the core's order, with its colour bar, name and
 * session count. Session rows arrive with story 4.
 */
export function HomePage({ device }: { device: Device }) {
  const { projects, sessions, phase } = useRoster();
  return (
    <section>
      <p className="muted small">
        Signed in as <strong>{device.name}</strong> ·{" "}
        <a href="/settings" onClick={linkTo("/settings")}>
          Settings
        </a>
      </p>
      {phase === "loading" && projects.length === 0 && <p className="muted">Loading…</p>}
      {phase !== "loading" && projects.length === 0 && (
        <p className="muted">
          No projects yet.{" "}
          <a href="/settings" onClick={linkTo("/settings")}>
            Register one in Settings
          </a>
          .
        </p>
      )}
      <ul className="groups">
        {projects.map((project) => {
          const count = sessions.filter((s) => s.projectId === project.projectId).length;
          return (
            <li
              key={project.projectId}
              className="group"
              data-project-id={project.projectId}
              style={{ "--project-color": project.color } as CSSProperties}
            >
              <span className="color-bar" aria-hidden="true" />
              <span className="group-name" title={project.rootPath}>
                {project.name}
              </span>
              <span className="count" title={`${count} sessions`}>
                {count}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
