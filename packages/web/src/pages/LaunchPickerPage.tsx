/** FB-121: `/launch`, the form of a new session for a project chosen here. */
import { useState } from "react";
import { useRoster } from "../app-state.ts";
import { t } from "../i18n/uk.ts";
import { launchProviders } from "../providers/capabilities.ts";
import {
  machineAway,
  projectMachine,
  projectTitle,
  providersForProject,
} from "../providers/machines.ts";
import { useProviders } from "../providers/use-providers.ts";
import { linkTo } from "../router.ts";
import { LaunchPage } from "./LaunchPage.tsx";

export function LaunchPickerPage() {
  const { projects } = useRoster();
  const providers = useProviders();
  const [projectId, setProjectId] = useState("");
  const now = Date.now();
  // The projects the list's own launch button offers.
  const offered = projects.filter(
    (p) =>
      p.active !== false &&
      !machineAway(projectMachine(providers, p), now) &&
      launchProviders(providersForProject(providers, p)).length > 0,
  );
  const picker = (
    <label className="launch-project">
      <span>{t("launch.project")}</span>
      <select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
        <option value="" disabled>
          {t("launch.pickProject")}
        </option>
        {offered.map((p) => (
          <option key={p.projectId} value={p.projectId}>
            {projectTitle(p, projectMachine(providers, p))}
          </option>
        ))}
      </select>
    </label>
  );
  if (projectId !== "") {
    return <LaunchPage key={projectId} projectId={projectId} picker={picker} />;
  }
  return (
    <section className="launch-page">
      <div className="launch-page-head">
        <a
          href="/"
          className="icon-back"
          aria-label={t("launch.backToSessions")}
          title={t("launch.backToSessions")}
          onClick={linkTo("/")}
        >
          ←
        </a>
        <h2>{t("launch.heading")}</h2>
      </div>
      {picker}
    </section>
  );
}
