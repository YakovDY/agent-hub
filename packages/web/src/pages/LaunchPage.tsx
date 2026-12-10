import type { PermissionMode } from "@agent-hub/contract";
import { type FormEvent, useId, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { getProjectCommands } from "../api/session-commands.ts";
import { type LaunchRequest, launchSession } from "../api/sessions.ts";
import { useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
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
  model: string;
}

/** The request for the core from the form: empty optional fields are left out. */
export function launchRequest(projectId: string, values: LaunchFormValues): LaunchRequest {
  const request: LaunchRequest = { projectId, prompt: values.prompt };
  if (values.title.trim()) request.title = values.title.trim();
  if (values.permissionMode) request.permissionMode = values.permissionMode;
  if (values.model.trim()) request.model = values.model.trim();
  return request;
}

/** The launch form: prompt, optional title, permission mode and model. */
export function LaunchForm({
  projectName,
  busy,
  error,
  onSubmit,
  commands,
  hideTerminalOnly = false,
}: {
  /** FB-45: the project folder's commands for the first message's autocomplete. */
  commands?: CommandsSource;
  /** Commands that need the terminal are left out (the phone). */
  hideTerminalOnly?: boolean;
  projectName: string;
  busy: boolean;
  error: string | null;
  onSubmit: (values: LaunchFormValues) => void;
}) {
  const [values, setValues] = useState<LaunchFormValues>({
    prompt: "",
    title: "",
    permissionMode: "",
    model: "",
  });
  const promptId = useId();
  const set = (patch: Partial<LaunchFormValues>) => setValues((v) => ({ ...v, ...patch }));
  function submit(event: FormEvent) {
    event.preventDefault();
    if (values.prompt.trim().length === 0 || busy) return;
    onSubmit(values);
  }
  return (
    <form
      className="form launch"
      onSubmit={submit}
      aria-label={t("launch.formLabel", { project: projectName })}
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
      <label>
        {t("launch.model")}
        <input
          maxLength={100}
          placeholder={t("launch.modelPlaceholder")}
          value={values.model}
          onChange={(e) => set({ model: e.target.value })}
        />
      </label>
      <button type="submit" disabled={busy || values.prompt.trim().length === 0}>
        {busy ? t("launch.starting") : t("launch.submit")}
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

  async function launch(values: LaunchFormValues) {
    setBusy(true);
    setError(null);
    try {
      const { sessionId } = await session.authed((token) =>
        launchSession(token, launchRequest(projectId, values)),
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
            commands={{
              // The project id keys the list; no session exists yet (FB-45).
              sessionId: projectId,
              load: () => session.authed((token) => getProjectCommands(token, projectId)),
            }}
            onSubmit={(values) => void launch(values)}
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
