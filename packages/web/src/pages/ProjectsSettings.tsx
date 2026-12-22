import {
  PALETTE,
  type Project,
  type Session,
  SLIME_SHAPES,
  type SlimeShape,
} from "@agent-hub/contract";
import {
  type ComponentType,
  type CSSProperties,
  type FormEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { HexColorPicker } from "react-colorful";
import { ApiError, NetworkError } from "../api/client.ts";
import { listMachineFolders, registerMachineProject } from "../api/machines.ts";
import {
  listFolders,
  registerProject,
  removeProject,
  setProjectActive,
  updateProject,
} from "../api/projects.ts";
import { useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { ComputerPicker, computerBlockedText } from "../components/ComputerPicker.tsx";
import { FolderBrowser } from "../components/FolderBrowser.tsx";
import { type IdleChange, IdleSettings } from "../components/IdleSettings.tsx";
import { MachineLabel } from "../components/MachineLabel.tsx";
import { useNow } from "../components/SessionRow.tsx";
import { SettingsCard } from "../components/SettingsCard.tsx";
import { Toggle } from "../components/Toggle.tsx";
import { useProjectRight } from "../components/use-project-right.ts";
import { type PlainKey, t } from "../i18n/uk.ts";
import { loadMachines } from "../machines-wiring.ts";
import { useMeadowSettings } from "../meadow-settings/store.ts";
import {
  checkProjectPath,
  type PathCheck,
  pathFormKey,
  pathPlaceholderKey,
} from "../project-path.ts";
import { effectiveProviders, providerOf, type WebProvider } from "../providers/capabilities.ts";
import { projectMachine } from "../providers/machines.ts";
import { useProviders } from "../providers/use-providers.ts";
import { useMachines } from "../state/machines.ts";

/** What the core's rejection codes mean to the user; the code itself is always shown. */
const CODE_TEXT: Record<string, PlainKey> = {
  path_not_found: "errors.project.path_not_found",
  path_not_directory: "errors.project.path_not_directory",
  path_not_readable: "errors.project.path_not_readable",
  path_forbidden: "errors.project.path_forbidden",
  path_already_registered: "errors.project.path_already_registered",
  path_overlaps: "errors.project.path_overlaps",
  color_invalid: "errors.project.color_invalid",
  ignored_folders_invalid: "errors.project.ignored_folders_invalid",
  sleep_sweep_invalid: "errors.project.sleep_sweep_invalid",
  project_not_found: "errors.project.project_not_found",
  bad_request: "errors.project.bad_request",
  // FB-104: a project of another computer.
  right_missing: "errors.project.right_missing",
  unknown_outcome: "errors.project.unknown_outcome",
  machine_not_found: "errors.project.machine_not_found",
  machine_unreachable: "errors.project.machine_unreachable",
  machine_outdated: "errors.project.machine_outdated",
  hub_outdated: "errors.project.hub_outdated",
  pairing_unavailable: "errors.project.pairing_unavailable",
  rate_limited: "errors.project.rate_limited",
};

export function projectFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    const key = Object.hasOwn(CODE_TEXT, error.code) ? CODE_TEXT[error.code] : undefined;
    return t("errors.withCode", { text: t(key ?? "errors.coreRefused"), code: error.code });
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.generic");
}

/** Accepts any case; the core stores upper-case `#RRGGBB`. */
export function isHexColor(value: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(value);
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

const SHAPE_NAME = {
  dome: "projects.shape.dome",
  drop: "projects.shape.drop",
  cube: "projects.shape.cube",
  eared: "projects.shape.eared",
} as const satisfies Record<SlimeShape, PlainKey>;

type PreviewProps = { shape: SlimeShape; color: string; translucency: number };

/**
 * The meadow's own art code draws the previews. It loads on first use and never for the phone
 * (AD-96): until it is there, or if it fails to load, the buttons show only the names.
 */
function usePreview(): ComponentType<PreviewProps> | null {
  const [preview, setPreview] = useState<ComponentType<PreviewProps> | null>(null);
  useEffect(() => {
    let live = true;
    import("../meadow/ShapePreview.tsx")
      .then((module) => {
        if (live) setPreview(() => module.default);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return preview;
}

/** The four slime shapes (E05, AD-93), each a button with a pixel preview in the project's colour. */
export function ShapePicker({
  value,
  onChange,
  color,
  label,
}: {
  value: SlimeShape;
  onChange: (shape: SlimeShape) => void;
  color: string;
  label: string;
}) {
  const Preview = usePreview();
  const { translucency } = useMeadowSettings();
  return (
    <fieldset className="shapes">
      <legend>{label}</legend>
      {SLIME_SHAPES.map((shape) => (
        <button
          key={shape}
          type="button"
          className="shape"
          data-shape={shape}
          aria-pressed={value === shape}
          onClick={() => onChange(shape)}
        >
          {Preview !== null && <Preview shape={shape} color={color} translucency={translucency} />}
          <span>{t(SHAPE_NAME[shape])}</span>
        </button>
      ))}
    </fieldset>
  );
}

export function RegisterForm({ shapes }: { shapes: boolean }) {
  const { coreOs, epoch } = useRoster();
  // FB-104: the computer the project is on; the picker shows once another one is paired.
  const { support, items } = useMachines();
  const machines = support === "yes" ? items : [];
  const [chosenId, setChosenId] = useState<string | null>(null);
  const machine = machines.find((item) => item.id === chosenId) ?? null;
  const machineId = machine?.id ?? null;
  const now = useNow(15_000);
  const blocked = machine === null ? null : computerBlockedText(machine, now);
  const right = useProjectRight(blocked === null ? machineId : null);
  const os = machine === null ? coreOs : machine.os;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again after a core restart
  useEffect(() => {
    loadMachines();
  }, [epoch]);
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [color, setColor] = useState<string | null>(null);
  // Null until chosen: another computer's project then follows this hub's own rule.
  const [shape, setShape] = useState<SlimeShape | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // FB-104: why the right could not be asked for; shown at its button.
  const [askError, setAskError] = useState<string | null>(null);
  // FB-96: the path's wrong form, with the right path when it can be worked out.
  const [problem, setProblem] = useState<Extract<PathCheck, { ok: false }> | null>(null);
  // FB-97: the folder browser; `unsupported` once the core turned out to have no such route.
  const [browsing, setBrowsing] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const pathId = useId();
  const formId = useId();
  const pathRef = useRef<HTMLInputElement>(null);
  const browseRef = useRef<HTMLButtonElement>(null);
  const formKey = pathFormKey(os);
  // The path the browser returned is used as it is (a folder name may end with a space).
  const chosenRef = useRef<string | null>(null);

  /** A path belongs to one computer: it and the browser do not follow to another. */
  function chooseComputer(id: string | null) {
    setChosenId(id);
    editPath("");
    setError(null);
    setAskError(null);
    setBrowsing(false);
    setUnsupported(false);
  }

  // The chosen computer was removed: its path must not be registered on this one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when it goes away
  useEffect(() => {
    if (chosenId !== null && machine === null) chooseComputer(null);
  }, [chosenId, machine === null]);

  function loadFolders(folder: string | undefined, hidden: boolean) {
    return session.authed((token) =>
      machineId === null
        ? listFolders(token, folder, hidden)
        : listMachineFolders(token, machineId, folder, hidden),
    );
  }

  async function askRight() {
    setAskError(null);
    try {
      await right.ask();
    } catch (failure) {
      setAskError(projectFailureText(failure));
    }
  }

  function editPath(value: string) {
    setPath(value);
    setProblem(null);
    chosenRef.current = null;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const checked: PathCheck =
      path === chosenRef.current ? { ok: true, path } : checkProjectPath(os, path);
    if (!checked.ok) {
      setError(null);
      setProblem(checked);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const look = {
        path: checked.path,
        ...(name === "" ? {} : { name }),
        ...(color === null ? {} : { color }),
      };
      await session.authed<unknown>((token) =>
        machineId === null
          ? registerProject(token, { ...look, shape: shape ?? "dome" })
          : registerMachineProject(token, {
              ...look,
              id: machineId,
              ...(shape === null ? {} : { shape }),
            }),
      );
      setPath("");
      setName("");
      setColor(null);
      setShape(null);
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "right_missing") {
        right.missing();
        return;
      }
      setError(
        failure instanceof ApiError && failure.code === "bad_request"
          ? t("projects.pathRejected")
          : projectFailureText(failure),
      );
    } finally {
      setBusy(false);
    }
  }

  function closeBrowser() {
    setBrowsing(false);
    browseRef.current?.focus();
  }

  return (
    <form className="form register" onSubmit={submit} aria-label={t("projects.registerForm")}>
      {machines.length > 0 && (
        <ComputerPicker machines={machines} value={machineId} now={now} onChange={chooseComputer} />
      )}
      {machine !== null && blocked !== null && (
        <p className="muted" role="status">
          {blocked}
        </p>
      )}
      {machine !== null && right.right !== "ok" && (
        <div className="right-missing" role="status">
          {right.right === "asked" ? (
            <p>{t("projects.rightAsked", { name: machine.label })}</p>
          ) : (
            <>
              <p>{t("projects.rightMissing", { name: machine.label })}</p>
              <button type="button" onClick={() => void askRight()}>
                {t("projects.rightAsk")}
              </button>
              {askError && (
                <p className="error" role="alert">
                  {askError}
                </p>
              )}
            </>
          )}
        </div>
      )}
      <div className="path-field">
        <label htmlFor={pathId}>
          {formKey ? t("projects.directoryShort") : t("projects.directory")}
        </label>
        <div className="inline">
          <input
            id={pathId}
            ref={pathRef}
            name="path"
            value={path}
            onChange={(e) => editPath(e.target.value)}
            placeholder={t(pathPlaceholderKey(os))}
            aria-describedby={formKey ? `${formId}-form` : undefined}
            autoComplete="off"
            spellCheck={false}
          />
          <button
            type="button"
            ref={browseRef}
            className="fb-open"
            aria-expanded={browsing}
            disabled={unsupported || blocked !== null}
            onClick={() => setBrowsing(!browsing)}
          >
            {unsupported ? t("folders.chooseNeedsUpdate") : t("folders.choose")}
          </button>
        </div>
        {formKey && (
          <p id={`${formId}-form`} className="muted path-form">
            {t(formKey)}
          </p>
        )}
        {problem && (
          <div className="error path-problem" role="alert">
            <p>{t(problem.reason)}</p>
            {problem.suggestion && (
              <>
                {problem.suggestion.note && <p>{t(problem.suggestion.note)}</p>}
                <button
                  type="button"
                  className="path-suggest"
                  onClick={() => {
                    editPath(problem.suggestion?.path ?? path);
                    pathRef.current?.focus();
                  }}
                >
                  {t("projects.pathUse", { path: problem.suggestion.path })}
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {browsing && !unsupported && blocked === null && (
        <FolderBrowser
          key={machineId ?? ""}
          os={os}
          load={loadFolders}
          onRightMissing={() => {
            right.missing();
            setBrowsing(false);
          }}
          startText={path}
          onClose={closeBrowser}
          onUnsupported={() => {
            setUnsupported(true);
            setBrowsing(false);
          }}
          onChoose={(chosen) => {
            setBrowsing(false);
            editPath(chosen);
            chosenRef.current = chosen;
            pathRef.current?.focus();
          }}
        />
      )}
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
      {shapes && (
        <ShapePicker
          value={shape ?? "dome"}
          onChange={setShape}
          color={color ?? (PALETTE[11] as string)}
          label={t("projects.shape")}
        />
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy || blocked !== null || right.right !== "ok"}>
        {t("projects.register")}
      </button>
    </form>
  );
}

/**
 * The agents whose data a removed project leaves alone (FB-49): the providers of its sessions,
 * else every connected one, named in full; the generic word when none has a name.
 */
export function projectAgentNames(
  project: Pick<Project, "projectId">,
  sessions: readonly Session[],
  providers: readonly WebProvider[],
): string {
  const own = sessions.filter((s) => s.projectId === project.projectId);
  const used =
    own.length > 0
      ? own.map((s) => providerOf(providers, s))
      : providers.filter((p) => p.state === "on" && p.machine === undefined);
  const names = [...new Set(used.map((p) => p.name).filter((name) => name !== ""))];
  return names.length > 0 ? names.join(", ") : t("projects.removeAgentsGeneric");
}

export function ProjectItem({
  project,
  sessions = [],
  shapes = true,
  providers = effectiveProviders(null),
}: {
  /** The roster's providers (FB-49), for the agent names in the remove confirmation. */
  providers?: readonly WebProvider[];
  project: Project;
  sessions?: readonly Session[];
  /** The slime shape picker; off on the phone, which has no meadow (AD-96, FB-81). */
  shapes?: boolean;
}) {
  const [name, setName] = useState(project.name);
  const [hex, setHex] = useState(project.color);
  const [advanced, setAdvanced] = useState(false);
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
    setAdvanced(false);
    setEditing(!editing);
  }

  function toggleAdvanced() {
    // The panel starts from the saved colour; closing it drops an unsaved choice (the preview ends).
    setHex(project.color);
    setAdvanced(!advanced);
  }

  // FB-83: another computer's project: its folders are that computer's, and it cannot be removed.
  const machine = projectMachine(providers, project);

  // FB-71: while the advanced panel is open, a valid hex previews live on the row and the shapes.
  const previewColor = advanced && isHexColor(hex) ? hex.toUpperCase() : project.color;

  async function update(
    change: { name?: string; color?: string; shape?: SlimeShape } & IdleChange,
  ) {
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
    if (
      !window.confirm(
        t("projects.removeConfirm", {
          name: project.name,
          agents: projectAgentNames(project, sessions, providers),
        }),
      )
    ) {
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
    <li className="project" data-project-id={project.projectId} style={swatchStyle(previewColor)}>
      <div className="project-head">
        <span className="color-bar" aria-hidden="true" />
        <div className="project-text">
          <div className={machine === null ? "project-line" : "project-line has-machine"}>
            <strong className="project-name" title={project.name}>
              {project.name}
              <MachineLabel machine={machine} />
            </strong>
            <div className="project-actions">
              <Toggle
                className="small"
                checked={project.active}
                onChange={(next) => void switchActive(next)}
                label={t("projects.active")}
              />
              <button type="button" onClick={toggleEditing} aria-expanded={editing}>
                {editing ? t("projects.done") : t("projects.edit")}
              </button>
              {machine === null && (
                <button type="button" onClick={remove}>
                  {t("projects.remove")}
                </button>
              )}
            </div>
          </div>
          <div className="muted small path" title={project.rootPath}>
            {project.rootPath}
          </div>
        </div>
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
              if (color === null) return;
              setAdvanced(false);
              void update({ color });
            }}
            allowAuto={false}
            label={t("projects.colourOf", { name: project.name })}
          />
          {shapes && (
            <ShapePicker
              value={project.shape ?? "dome"}
              onChange={(shape) => void update({ shape })}
              color={previewColor}
              label={t("projects.shapeOf", { name: project.name })}
            />
          )}
          <button
            type="button"
            className="advanced-colour-toggle"
            aria-expanded={advanced}
            onClick={toggleAdvanced}
          >
            {t("projects.advancedColour")}
          </button>
          {advanced && (
            <div className="advanced-colour">
              <HexColorPicker
                color={isHexColor(hex) ? hex : project.color}
                onChange={(next) => setHex(next.toUpperCase())}
              />
              <form
                className="inline"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!isHexColor(hex)) return;
                  void update({ color: hex.toUpperCase() }).then((ok) => {
                    if (ok) setAdvanced(false);
                  });
                }}
              >
                <input
                  aria-label={t("projects.hexColour")}
                  name="hex"
                  value={hex}
                  onChange={(e) => setHex(e.target.value)}
                  spellCheck={false}
                />
                <button type="submit" disabled={!isHexColor(hex)}>
                  {t("projects.setColour")}
                </button>
              </form>
            </div>
          )}
        </div>
      )}
      {machine !== null && (
        <p className="muted small machine-keep">
          {t("machines.project.keep", { name: machine.label })}
        </p>
      )}
      <IdleSettings
        foldersOwner={machine?.label}
        project={project}
        sessions={sessions}
        onChange={(change) => void update(change)}
      />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/**
 * `/settings` projects: register, rename, recolour, remove; the list is the live roster. The
 * phone settings (FB-81) show it without the slime shapes (`shapes={false}`): no meadow there.
 */
export function ProjectsSettings({ shapes = true }: { shapes?: boolean } = {}) {
  const { projects, sessions, phase } = useRoster();
  const providers = useProviders();
  return (
    <SettingsCard title={t("projects.heading")} flush>
      {phase === "loading" && projects.length === 0 && (
        <p className="muted settings-pad">{t("common.loading")}</p>
      )}
      {phase !== "loading" && projects.length === 0 && (
        <p className="muted settings-pad">{t("projects.none")}</p>
      )}
      <ul className="projects">
        {projects.map((project) => (
          <ProjectItem
            key={project.projectId}
            project={project}
            sessions={sessions}
            shapes={shapes}
            providers={providers}
          />
        ))}
      </ul>
      <div className="card-body">
        <h3>{t("projects.registerHeading")}</h3>
        <RegisterForm shapes={shapes} />
      </div>
    </SettingsCard>
  );
}
