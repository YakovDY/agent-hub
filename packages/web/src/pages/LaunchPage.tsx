import type { EffortLevel, PermissionMode, ProjectModel, ProjectModels } from "@agent-hub/contract";
import { type FormEvent, useCallback, useEffect, useId, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { getProjectCommands, getProjectModels } from "../api/session-commands.ts";
import { type LaunchRequest, launchSession } from "../api/sessions.ts";
import { useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import {
  AttachButton,
  AttachmentStripView,
  useAttachments,
  useFileDrop,
} from "../components/AttachmentStrip.tsx";
import { AttachmentsFailed } from "../components/attachments-model.ts";
import { type CommandsSource, CommandTextarea } from "../components/CommandTextarea.tsx";
import { type PlainKey, t } from "../i18n/uk.ts";
import { linkTo, navigate, sessionPath } from "../router.ts";

const LAUNCH_CODE_TEXT: Record<string, PlainKey> = {
  project_not_found: "errors.launch.project_not_found",
  host_limit_reached: "errors.launch.host_limit_reached",
  launch_failed: "errors.launch.launch_failed",
  bad_request: "errors.launch.bad_request",
};

/** What a failed launch means to the user; the core's code (and stage) is always shown. */
export function launchFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    const stage = error.details?.stage;
    const code = typeof stage === "string" ? `${error.code}: ${stage}` : error.code;
    const key = Object.hasOwn(LAUNCH_CODE_TEXT, error.code)
      ? LAUNCH_CODE_TEXT[error.code]
      : undefined;
    return t("errors.withCode", { text: t(key ?? "errors.coreRefused"), code });
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.generic");
}

/** Permission modes offered at launch; bypass is never offered here. */
export const LAUNCH_MODES: ReadonlyArray<{ value: PermissionMode | ""; label: string }> = [
  { value: "", label: t("launch.mode.settings") },
  { value: "default", label: t("launch.mode.default") },
  { value: "acceptEdits", label: t("launch.mode.acceptEdits") },
  { value: "plan", label: t("launch.mode.plan") },
  { value: "auto", label: t("launch.mode.auto") },
];

export interface LaunchFormValues {
  prompt: string;
  title: string;
  permissionMode: PermissionMode | "";
  /** "" = the project's own default (no `model` is sent). */
  model: string;
  /** "" = Claude Code's own default effort (no `effort` is sent). */
  effort: EffortLevel | "";
}

/** FB-68: the models the form can offer; `null` while loading, "failed" when it could not load. */
export type ModelsState = ProjectModels | "failed" | null;

/** The loaded list, or "failed" when there is nothing to pick from. */
export function modelsStateOf(result: ProjectModels): ModelsState {
  return result.source === "none" || result.models.length === 0 ? "failed" : result;
}

/** The model the selection means: the picked one, else the project's default (may be absent). */
export function chosenModel(models: ProjectModels, value: string): ProjectModel | undefined {
  return value === ""
    ? models.models.find((m) => m.isDefault)
    : models.models.find((m) => m.value === value);
}

/** Effort levels offered for the selection; empty hides the effort select. */
export function effortLevelsFor(state: ModelsState, model: string): EffortLevel[] {
  if (state === null || state === "failed") return [];
  return chosenModel(state, model)?.effortLevels ?? [];
}

/** The request for the core from the form: empty optional fields are left out. */
export function launchRequest(
  projectId: string,
  values: LaunchFormValues,
  attachments: readonly string[] = [],
): LaunchRequest {
  const request: LaunchRequest = { projectId, prompt: values.prompt };
  if (attachments.length > 0) request.attachments = [...attachments];
  if (values.title.trim()) request.title = values.title.trim();
  if (values.permissionMode) request.permissionMode = values.permissionMode;
  if (values.model.trim()) request.model = values.model.trim();
  if (values.effort) request.effort = values.effort;
  return request;
}

/**
 * FB-68: the model select (the project's default first) and, only when the selection supports
 * effort, the effort select. When the list could not be loaded the model is a free-text field
 * with a hint and no effort select.
 */
export function ModelPickers({
  state,
  values,
  onChange,
}: {
  state: ModelsState;
  values: Pick<LaunchFormValues, "model" | "effort">;
  onChange: (patch: Partial<Pick<LaunchFormValues, "model" | "effort">>) => void;
}) {
  if (state === "failed") {
    return (
      <label>
        {t("launch.model")}
        <input
          maxLength={100}
          placeholder={t("launch.modelPlaceholder")}
          value={values.model}
          onChange={(e) => onChange({ model: e.target.value })}
        />
        <span className="muted small">{t("launch.model.fallbackHint")}</span>
      </label>
    );
  }
  if (state === null) {
    return (
      <label>
        {t("launch.model")}
        <select disabled value="">
          <option value="">{t("launch.model.loading")}</option>
        </select>
      </label>
    );
  }
  const defaultModel = state.models.find((m) => m.isDefault);
  const levels = effortLevelsFor(state, values.model);
  // Claude Code's default effort is known only for the project's default model.
  const defaultEffort = values.model === "" ? state.defaultEffort : null;
  return (
    <>
      <label>
        {t("launch.model")}
        <select
          value={values.model}
          onChange={(e) => {
            const model = e.target.value;
            const keep = effortLevelsFor(state, model).includes(values.effort as EffortLevel);
            onChange({ model, ...(keep ? {} : { effort: "" as const }) });
          }}
        >
          <option value="">
            {defaultModel
              ? t("launch.model.defaultNamed", { name: defaultModel.displayName })
              : t("launch.model.default")}
          </option>
          {state.models.map((model) => (
            <option key={model.value} value={model.value} title={model.description}>
              {model.displayName}
            </option>
          ))}
        </select>
      </label>
      {levels.length > 0 && (
        <label>
          {t("launch.effort")}
          <select
            value={values.effort}
            onChange={(e) => onChange({ effort: e.target.value as EffortLevel | "" })}
          >
            <option value="">
              {defaultEffort && levels.includes(defaultEffort)
                ? t("launch.effort.defaultNamed", { level: defaultEffort })
                : t("launch.effort.default")}
            </option>
            {levels.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}

/** The launch form: prompt, optional title, permission mode, model and effort. */
export function LaunchForm({
  projectName,
  busy,
  error,
  onSubmit,
  commands,
  models,
  hideTerminalOnly = false,
}: {
  /** FB-45: the project folder's commands for the first message's autocomplete. */
  commands?: CommandsSource;
  /** FB-68: loads the project's models; without it the model is a free-text field. */
  models?: () => Promise<ProjectModels>;
  /** Commands that need the terminal are left out (the phone). */
  hideTerminalOnly?: boolean;
  projectName: string;
  busy: boolean;
  error: string | null;
  /** `attachments`: the staged upload ids (FB-62); the prompt may be empty then. */
  onSubmit: (values: LaunchFormValues, attachments: string[]) => void;
}) {
  const [values, setValues] = useState<LaunchFormValues>({
    prompt: "",
    title: "",
    permissionMode: "",
    model: "",
    effort: "",
  });
  const [modelsState, setModelsState] = useState<ModelsState>(models ? null : "failed");
  useEffect(() => {
    if (!models) return;
    let live = true;
    models().then(
      (result) => live && setModelsState(modelsStateOf(result)),
      () => live && setModelsState("failed"),
    );
    return () => {
      live = false;
    };
  }, [models]);
  const promptId = useId();
  // FB-62: files upload (staged) as soon as they are added; Send waits for them.
  const attach = useAttachments(null);
  const drop = useFileDrop((files) => attach.controller.add(files), true);
  const [waiting, setWaiting] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const hasInput = values.prompt.trim().length > 0 || attach.items.length > 0;
  const set = (patch: Partial<LaunchFormValues>) => setValues((v) => ({ ...v, ...patch }));
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!hasInput || busy || waiting) return;
    setWaiting(true);
    setAttachError(null);
    attach.controller.ready().then(
      (ids) => {
        setWaiting(false);
        onSubmit(values, ids);
      },
      (failure) => {
        setWaiting(false);
        setAttachError(
          failure instanceof AttachmentsFailed ? failure.message : t("errors.generic"),
        );
      },
    );
  }
  return (
    <form
      className="form launch"
      onSubmit={submit}
      aria-label={t("launch.formLabel", { project: projectName })}
      {...drop.handlers}
      data-dropping={drop.dragging ? "true" : undefined}
    >
      <label htmlFor={promptId}>
        {t("launch.prompt")}
        <CommandTextarea
          id={promptId}
          rows={6}
          value={values.prompt}
          placeholder=""
          onChange={(prompt) => set({ prompt })}
          source={commands}
          hideTerminalOnly={hideTerminalOnly}
        />
      </label>
      <div className="attach-row">
        <AttachButton disabled={busy} onFiles={(files) => attach.controller.add(files)} />
        <AttachmentStripView items={attach.items} onRemove={(id) => attach.controller.remove(id)} />
      </div>
      {drop.dragging && <p className="attach-drop muted small">{t("attach.dropHere")}</p>}
      {attachError && (
        <p className="error small" role="alert">
          {attachError}
        </p>
      )}
      <label>
        {t("launch.title")}
        <input
          maxLength={200}
          value={values.title}
          onChange={(e) => set({ title: e.target.value })}
        />
      </label>
      <label>
        {t("launch.mode")}
        <select
          value={values.permissionMode}
          onChange={(e) => set({ permissionMode: e.target.value as PermissionMode | "" })}
        >
          {LAUNCH_MODES.map((mode) => (
            <option key={mode.value} value={mode.value}>
              {mode.label}
            </option>
          ))}
        </select>
      </label>
      <ModelPickers state={modelsState} values={values} onChange={set} />
      <button type="submit" disabled={busy || waiting || !hasInput}>
        {busy || waiting ? t("launch.starting") : t("launch.submit")}
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** `/projects/:projectId/launch`: on accept, the new session opens in the conversation panel. */
export function LaunchPage({ projectId }: { projectId: string }) {
  const { projects, phase } = useRoster();
  const project = projects.find((p) => p.projectId === projectId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Stable per project so the form loads the list once.
  const loadModels = useCallback(
    () => session.authed((token) => getProjectModels(token, projectId)),
    [projectId],
  );

  async function launch(values: LaunchFormValues, attachments: string[]) {
    setBusy(true);
    setError(null);
    try {
      const { sessionId } = await session.authed((token) =>
        launchSession(token, launchRequest(projectId, values, attachments)),
      );
      navigate(sessionPath(sessionId));
    } catch (failure) {
      setError(launchFailureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <p className="muted small">
        <a href="/" onClick={linkTo("/")}>
          {t("common.back")}
        </a>
      </p>
      <h2>{project ? t("launch.headingIn", { project: project.name }) : t("launch.heading")}</h2>
      {project ? (
        <>
          <p className="muted small" title={project.rootPath}>
            {t("launch.runsAt", { path: project.rootPath })}
          </p>
          <LaunchForm
            projectName={project.name}
            busy={busy}
            error={error}
            models={loadModels}
            commands={{
              // The project id keys the list; no session exists yet (FB-45).
              sessionId: projectId,
              load: () => session.authed((token) => getProjectCommands(token, projectId)),
            }}
            onSubmit={(values, attachments) => void launch(values, attachments)}
          />
        </>
      ) : (
        <p className="muted">
          {phase === "loading" ? t("common.loading") : t("launch.unknownProject")}
        </p>
      )}
    </section>
  );
}
