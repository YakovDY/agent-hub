import type { EffortLevel, PermissionMode, ProjectModels } from "@agent-hub/contract";
import {
  type CSSProperties,
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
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
import { ModelEffortPicker } from "../components/ModelEffortPicker.tsx";
import { PermissionPicker } from "../components/PermissionPicker.tsx";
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

/** Permission modes offered at launch, each with its one-line explanation; bypass is never offered. */
export const LAUNCH_MODES: ReadonlyArray<{
  value: PermissionMode | "";
  label: string;
  hint: string;
}> = [
  { value: "", label: t("launch.mode.settings"), hint: t("launch.perm.settings") },
  { value: "default", label: t("launch.mode.default"), hint: t("launch.perm.default") },
  { value: "acceptEdits", label: t("launch.mode.acceptEdits"), hint: t("launch.perm.acceptEdits") },
  { value: "plan", label: t("launch.mode.plan"), hint: t("launch.perm.plan") },
  { value: "auto", label: t("launch.mode.auto"), hint: t("launch.perm.auto") },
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
 * FB-72: the model and effort option field (the shared picker) with its popover. When the list
 * could not be loaded the model is FB-68's free-text field with a hint and no effort choice.
 */
export function ModelPickers({
  state,
  values,
  onChange,
  sheet,
}: {
  state: ModelsState;
  /** FB-81: force the bottom sheet (the phone shell); default follows the screen width. */
  sheet?: boolean;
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
      <div className="picker">
        <button type="button" className="option-field" disabled>
          <span className="option-label">{t("picker.title")}</span>
          <span className="option-value">{t("picker.loading")}</span>
        </button>
      </div>
    );
  }
  return (
    <ModelEffortPicker
      models={state}
      value={values}
      onChange={onChange}
      {...(sheet !== undefined ? { sheet } : {})}
    />
  );
}

/** The launch card: project head, prompt box, options and a sticky foot with the launch button. */
export function LaunchForm({
  projectName,
  projectRoot,
  projectColor,
  busy,
  error,
  onSubmit,
  commands,
  models,
  hideTerminalOnly = false,
  phone = false,
}: {
  /** FB-81: the phone shell: the model picker is a bottom sheet. */
  phone?: boolean;
  /** FB-45: the project folder's commands for the first message's autocomplete. */
  commands?: CommandsSource;
  /** FB-68: loads the project's models; without it the model is a free-text field. */
  models?: () => Promise<ProjectModels>;
  /** Commands that need the terminal are left out (the phone). */
  hideTerminalOnly?: boolean;
  projectName: string;
  /** Shown under the name in the card head. */
  projectRoot?: string;
  projectColor?: string | undefined;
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
  const shownError = attachError ?? error;
  // A refused launch (or a failed upload) takes focus so it is read at once.
  const errorBlock = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (shownError) errorBlock.current?.focus();
  }, [shownError]);
  function submit(event?: FormEvent) {
    event?.preventDefault();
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
  const pending = busy || waiting;
  const uploading = waiting || attach.items.some((item) => item.status === "uploading");
  return (
    <form
      className="launch-card"
      onSubmit={submit}
      onKeyDown={(event) => {
        // ⌘↵ / Ctrl↵ launches; Enter alone adds a line.
        if (
          event.key === "Enter" &&
          (event.metaKey || event.ctrlKey) &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          submit();
        }
      }}
      aria-label={t("launch.formLabel", { project: projectName })}
      style={projectColor ? ({ "--project-color": projectColor } as CSSProperties) : undefined}
      {...drop.handlers}
      data-dropping={drop.dragging ? "true" : undefined}
    >
      <header className="launch-head">
        <h3 title={projectRoot ? `${projectName}\n${projectRoot}` : projectName}>
          <span className="launch-dot" aria-hidden="true" />
          {projectName}
        </h3>
        {projectRoot && <p className="launch-root">{projectRoot}</p>}
      </header>
      <fieldset className="launch-body" disabled={busy}>
        <div className="prompt-box">
          <label htmlFor={promptId} className="visually-hidden">
            {t("launch.prompt")}
          </label>
          <CommandTextarea
            id={promptId}
            rows={5}
            value={values.prompt}
            placeholder={t("launch.promptPlaceholder")}
            onChange={(prompt) => set({ prompt })}
            source={commands}
            hideTerminalOnly={hideTerminalOnly}
          />
          <div className="prompt-foot">
            <AttachButton disabled={busy} onFiles={(files) => attach.controller.add(files)} />
            <span className="prompt-hint muted small">{t("launch.hint")}</span>
          </div>
        </div>
        {(attach.items.length > 0 || drop.dragging) && (
          <div className="attach-row">
            <AttachmentStripView
              items={attach.items}
              onRemove={(id) => attach.controller.remove(id)}
            />
          </div>
        )}
        {drop.dragging && <p className="attach-drop muted small">{t("attach.dropHere")}</p>}
        <label className="form-row">
          {t("launch.title")}
          <input
            maxLength={200}
            value={values.title}
            onChange={(e) => set({ title: e.target.value })}
          />
        </label>
        <div className="option-row">
          <ModelPickers
            state={modelsState}
            values={values}
            onChange={set}
            sheet={phone ? true : undefined}
          />
          <PermissionPicker
            options={LAUNCH_MODES}
            value={values.permissionMode}
            onChange={(permissionMode) => set({ permissionMode })}
          />
        </div>
      </fieldset>
      {shownError && (
        <p className="error launch-error" role="alert" tabIndex={-1} ref={errorBlock}>
          {shownError}
        </p>
      )}
      <footer className="launch-foot">
        <span className="muted small launch-foot-note">{t("launch.foot")}</span>
        <button
          type="submit"
          className="btn-primary"
          disabled={pending || !hasInput}
          title={hasInput ? `${t("launch.submit")} (⌘↵)` : t("launch.needsInput")}
        >
          {busy ? (
            <>
              <span className="spinner" aria-hidden="true" />
              {t("launch.starting")}
            </>
          ) : uploading ? (
            t("launch.waitingFiles")
          ) : (
            t("launch.submit")
          )}
        </button>
      </footer>
    </form>
  );
}

/** The card's placeholder while the roster loads; its accessible name is the loading text. */
export function LaunchSkeleton() {
  return (
    <div className="launch-card launch-skeleton" role="status" aria-label={t("common.loading")}>
      <div className="launch-head">
        <span className="skeleton-bar" />
      </div>
      <div className="launch-body">
        <span className="skeleton-box" />
      </div>
    </div>
  );
}

/**
 * `/projects/:projectId/launch`: on accept, the new session opens in the conversation panel.
 * FB-81: the phone shell (`/m/launch/:projectId`) passes its own home and session paths.
 */
export function LaunchPage({
  projectId,
  home = "/",
  sessionHref = sessionPath,
  phone = false,
}: {
  projectId: string;
  /** Where "back" goes. */
  home?: string;
  /** Where the new session opens. */
  sessionHref?: (sessionId: string) => string;
  /** The phone shell: picker as a sheet, no terminal-only commands. */
  phone?: boolean;
}) {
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
      navigate(sessionHref(sessionId));
    } catch (failure) {
      setError(launchFailureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="launch-page">
      <div className="launch-page-head">
        <a
          href={home}
          className="icon-back"
          aria-label={t("launch.backToSessions")}
          title={t("launch.backToSessions")}
          onClick={linkTo(home)}
        >
          ←
        </a>
        <h2>{t("launch.heading")}</h2>
      </div>
      {project ? (
        <LaunchForm
          projectName={project.name}
          projectRoot={project.rootPath}
          projectColor={project.color}
          busy={busy}
          error={error}
          models={loadModels}
          phone={phone}
          hideTerminalOnly={phone}
          commands={{
            // The project id keys the list; no session exists yet (FB-45).
            sessionId: projectId,
            load: () => session.authed((token) => getProjectCommands(token, projectId)),
          }}
          onSubmit={(values, attachments) => void launch(values, attachments)}
        />
      ) : phase === "loading" ? (
        <LaunchSkeleton />
      ) : (
        <div className="launch-card launch-unknown">
          <p className="launch-body">{t("launch.unknownProject")}</p>
          <p className="launch-body">
            <a href={home} className="btn-ghost btn" onClick={linkTo(home)}>
              {t("launch.backToSessions")}
            </a>
          </p>
        </div>
      )}
    </section>
  );
}
