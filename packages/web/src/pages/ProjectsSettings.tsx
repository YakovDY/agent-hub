import { PALETTE, type Project } from "@agent-hub/contract";
import { type CSSProperties, type FormEvent, useEffect, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import {
  registerProject,
  removeProject,
  setProjectActive,
  updateProject,
} from "../api/projects.ts";
import { useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { type PlainKey, t } from "../i18n/uk.ts";

/** What the core's rejection codes mean to the user; the code itself is always shown. */
const CODE_TEXT: Record<string, PlainKey> = {
  path_not_found: "errors.project.path_not_found",
  path_not_directory: "errors.project.path_not_directory",
  path_forbidden: "errors.project.path_forbidden",
  path_already_registered: "errors.project.path_already_registered",
  path_overlaps: "errors.project.path_overlaps",
  color_invalid: "errors.project.color_invalid",
  project_not_found: "errors.project.project_not_found",
  bad_request: "errors.project.bad_request",
};

export function projectFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    const key = Object.hasOwn(CODE_TEXT, error.code) ? CODE_TEXT[error.code] : undefined;
    return t("errors.withCode", { text: t(key ?? "errors.coreRefused"), code: error.code });
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.generic");
}

function swatchStyle(color: string): CSSProperties {
  return { "--swatch": color } as CSSProperties;
}

/** Palette choice; `auto` (null) lets the core pick (register only). */
function PalettePicker({
  value,
  onChange,
  allowAuto,
  label,
}: {
  value: string | null;
  onChange: (color: string | null) => void;
  allowAuto: boolean;
  label: string;
}) {
  return (
    <fieldset className="palette">
      <legend className="visually-hidden">{label}</legend>
      {allowAuto && (
        <button
          type="button"
          aria-pressed={value === null}
          className="swatch auto"
          onClick={() => onChange(null)}
        >
          {t("projects.auto")}
        </button>
      )}
      {PALETTE.map((color) => (
        <button
          key={color}
          type="button"
          aria-pressed={value === color}
          aria-label={color}
          title={color}
          className="swatch"
          style={swatchStyle(color)}
          onClick={() => onChange(color)}
        />
      ))}
    </fieldset>
  );
}

function RegisterForm() {
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [color, setColor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await session.authed((token) =>
        registerProject(token, {
          path,
          ...(name === "" ? {} : { name }),
          ...(color === null ? {} : { color }),
        }),
      );
      setPath("");
      setName("");
      setColor(null);
    } catch (failure) {
      setError(projectFailureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="form register" onSubmit={submit} aria-label={t("projects.registerForm")}>
      <label>
        {t("projects.directory")}
        <input
          name="path"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder={t("projects.pathPlaceholder")}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <label>
        {t("projects.nameOptional")}
        <input
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("projects.namePlaceholder")}
        />
      </label>
      <PalettePicker value={color} onChange={setColor} allowAuto label={t("projects.colour")} />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy}>
        {t("projects.register")}
      </button>
    </form>
  );
}

function ProjectItem({ project }: { project: Project }) {
  const [name, setName] = useState(project.name);
  const [hex, setHex] = useState(project.color);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The hex field follows the project's colour as the core reports it (here or elsewhere).
  useEffect(() => setHex(project.color), [project.color]);

  function toggleEditing() {
    // Opening the editor starts from the current project, never from older input.
    if (!editing) {
      setName(project.name);
      setHex(project.color);
    }
    setEditing(!editing);
  }

  async function update(change: { name?: string; color?: string }) {
    setError(null);
    try {
      await session.authed((token) =>
        updateProject(token, { projectId: project.projectId, ...change }),
      );
      return true;
    } catch (failure) {
      setError(projectFailureText(failure));
      return false;
    }
  }

  async function switchActive(active: boolean) {
    setError(null);
    try {
      await session.authed((token) => setProjectActive(token, project.projectId, active));
    } catch (failure) {
      setError(projectFailureText(failure));
    }
  }

  async function remove() {
    if (!window.confirm(t("projects.removeConfirm", { name: project.name }))) {
      return;
    }
    setError(null);
    try {
      await session.authed((token) => removeProject(token, project.projectId));
    } catch (failure) {
      setError(projectFailureText(failure));
    }
  }

  return (
    <li className="project" data-project-id={project.projectId} style={swatchStyle(project.color)}>
      <div className="project-head">
        <span className="color-bar" aria-hidden="true" />
        <div className="project-text">
          <strong className="project-name">{project.name}</strong>
          <div className="muted small path">{project.rootPath}</div>
        </div>
        <label className="small">
          <input
            type="checkbox"
            checked={project.active}
            onChange={(e) => void switchActive(e.target.checked)}
          />{" "}
          {t("projects.active")}
        </label>
        <button type="button" onClick={toggleEditing} aria-expanded={editing}>
          {editing ? t("projects.done") : t("projects.edit")}
        </button>
        <button type="button" onClick={remove}>
          {t("projects.remove")}
        </button>
      </div>
      {editing && (
        <div className="project-edit">
          <form
            className="inline"
            onSubmit={(e) => {
              e.preventDefault();
              void update({ name });
            }}
          >
            <input
              aria-label={t("projects.name")}
              name="rename"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button type="submit">{t("projects.rename")}</button>
          </form>
          <PalettePicker
            value={project.color}
            onChange={(color) => {
              if (color !== null) void update({ color });
            }}
            allowAuto={false}
            label={t("projects.colourOf", { name: project.name })}
          />
          <form
            className="inline"
            onSubmit={(e) => {
              e.preventDefault();
              void update({ color: hex });
            }}
          >
            <input
              aria-label={t("projects.hexColour")}
              name="hex"
              value={hex}
              onChange={(e) => setHex(e.target.value)}
              spellCheck={false}
            />
            <button type="submit">{t("projects.setColour")}</button>
          </form>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** `/settings` projects: register, rename, recolour, remove; the list is the live roster. */
export function ProjectsSettings() {
  const { projects, phase } = useRoster();
  return (
    <>
      <h2>{t("projects.heading")}</h2>
      {phase === "loading" && projects.length === 0 && (
        <p className="muted">{t("common.loading")}</p>
      )}
      {phase !== "loading" && projects.length === 0 && (
        <p className="muted">{t("projects.none")}</p>
      )}
      <ul className="projects">
        {projects.map((project) => (
          <ProjectItem key={project.projectId} project={project} />
        ))}
      </ul>
      <h3>{t("projects.registerHeading")}</h3>
      <RegisterForm />
    </>
  );
}
