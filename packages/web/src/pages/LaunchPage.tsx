import type {
  EffortLevel,
  OptionDescriptor,
  ProjectLaunch,
  ProjectModels,
} from "@agent-hub/contract";
import { ErrorCodes } from "@agent-hub/contract";
import {
  type CSSProperties,
  type FormEvent,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { getProjectLaunch } from "../api/projects.ts";
import { getProjectCommands, getProjectModels } from "../api/session-commands.ts";
import { type LaunchRequest, launchSession } from "../api/sessions.ts";
import { useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { launchWarningText, trustExplainText } from "../components/AccountAlert.tsx";
import {
  AttachButton,
  AttachmentStripView,
  useAttachments,
  useFileDrop,
} from "../components/AttachmentStrip.tsx";
import { AttachmentsFailed } from "../components/attachments-model.ts";
import { type CommandsSource, CommandTextarea } from "../components/CommandTextarea.tsx";
import { ModelEffortPicker } from "../components/ModelEffortPicker.tsx";
import { OptionField, optionInitial } from "../components/OptionField.tsx";
import { armAutoRetry } from "../components/project-models.ts";
import { type PlainKey, t } from "../i18n/uk.ts";
import { shortcutText } from "../keyboard.ts";
import {
  can,
  LEGACY_PROVIDER,
  launchProviders,
  onlyImages,
  providerById,
  requestProviderId,
  uploadsImagesOnly,
  type WebProvider,
} from "../providers/capabilities.ts";
import { LEGACY_LAUNCH_OPTIONS, legacyLaunchBody } from "../providers/legacy-claude.ts";
import { machineName, projectMachine } from "../providers/machines.ts";
import { useProviders } from "../providers/use-providers.ts";
import { linkTo, navigate, sessionPath } from "../router.ts";
import {
  acceptTrust,
  coreDemandedTrust,
  declineTrust,
  pressLaunch,
  TRUST_START,
  type TrustState,
  type TrustStep,
} from "./launch-trust.ts";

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

/** One agent the launch form can start: its provider, its option fields and whether the project looks set up for it. */
export interface LaunchChoice {
  provider: WebProvider;
  options: readonly OptionDescriptor[];
  markersMatch: boolean;
  /** FB-95: a launch is likely to fail for this reason (`signed_out`); warns, never blocks. */
  warningCode?: string;
  /** FB-95: the first launch here asks the user to trust the folder. */
  trustRequired?: boolean;
}

/** The only choice of a core without providers: Claude with today's permissions picker. */
export const LEGACY_CHOICE: LaunchChoice = {
  provider: LEGACY_PROVIDER,
  options: LEGACY_LAUNCH_OPTIONS,
  markersMatch: false,
};

/** The launch choices the route answered, else (route failed) every provider that can launch. */
export function deriveChoices(
  providers: readonly WebProvider[],
  fetched: ProjectLaunch | "failed",
): LaunchChoice[] {
  if (fetched === "failed") {
    // FB-83: another computer never serves this hub's own project.
    const own = providers.filter((provider) => provider.machine === undefined);
    return launchProviders(own).map((provider) => ({
      provider,
      options: [],
      markersMatch: false,
    }));
  }
  return fetched.providers.flatMap((candidate) => {
    const provider = providerById(providers, candidate.provider);
    if (provider === undefined || provider.state !== "on" || !candidate.available) return [];
    return [
      {
        provider,
        options: candidate.options,
        markersMatch: candidate.markersMatch,
        ...(candidate.warningCode ? { warningCode: candidate.warningCode } : {}),
        ...(candidate.trustRequired ? { trustRequired: true } : {}),
      },
    ];
  });
}

/** The agent the form starts on: the last used here, else the first whose markers match, else the first. */
export function defaultChoice(choices: readonly LaunchChoice[], lastUsed: string | null): string {
  const used = choices.find((choice) => choice.provider.id === lastUsed);
  if (used) return used.provider.id;
  return (choices.find((choice) => choice.markersMatch) ?? choices[0])?.provider.id ?? "";
}

const lastUsedKey = (projectId: string) => `agent-hub.launch.provider.${projectId}`;

function readLastUsed(projectId: string): string | null {
  try {
    return window.localStorage.getItem(lastUsedKey(projectId));
  } catch {
    return null;
  }
}

function writeLastUsed(projectId: string, providerId: string): void {
  try {
    window.localStorage.setItem(lastUsedKey(projectId), providerId);
  } catch {
    // Storage may be off (private mode): the default then follows the markers.
  }
}

function initialOptions(choice: LaunchChoice): Record<string, string> {
  return Object.fromEntries(choice.options.map((d) => [d.id, optionInitial(d)]));
}

export interface LaunchFormValues {
  prompt: string;
  title: string;
  /** The provider's option values by descriptor id; "" = the agent's own settings (not sent). */
  options: Record<string, string>;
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

/**
 * FB-84: whether the form shows the model field. A legacy form always does (free text when the
 * list failed); a provider does when it has the `models` capability and a loader, also while
 * the list is failed (the field then offers a retry); one without the capability never does
 * (AD-100): the capability tells the two cases apart, not the empty list.
 */
export function showsModelField(
  provider: WebProvider,
  hasLoader: boolean,
  state: ModelsState,
): boolean {
  if (provider.legacy) return true;
  return can(provider, "models") && (state !== "failed" || hasLoader);
}

/**
 * The request for the core from the form: empty optional fields are left out. A core without
 * providers (the legacy provider) gets `permissionMode` and no `provider`/`options`; a real
 * provider gets `provider` and `options`.
 */
export function launchRequest(
  projectId: string,
  values: LaunchFormValues,
  attachments: readonly string[] = [],
  provider: WebProvider = LEGACY_PROVIDER,
): LaunchRequest {
  const request: LaunchRequest = { projectId, prompt: values.prompt };
  if (attachments.length > 0) request.attachments = [...attachments];
  if (values.title.trim()) request.title = values.title.trim();
  const chosen = Object.fromEntries(Object.entries(values.options).filter(([, v]) => v !== ""));
  if (provider.legacy) {
    Object.assign(request, legacyLaunchBody(chosen));
  } else {
    request.provider = provider.id;
    request.options = chosen;
  }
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
  unavailable,
}: {
  state: ModelsState;
  /**
   * FB-84: a provider that offers models whose list could not be read: the field stays, says so
   * and offers a retry; launching without a model uses the project default.
   */
  unavailable?: { onRetry: () => void; retrying: boolean };
  /** FB-81: force the bottom sheet (the phone shell); default follows the screen width. */
  sheet?: boolean;
  values: Pick<LaunchFormValues, "model" | "effort">;
  onChange: (patch: Partial<Pick<LaunchFormValues, "model" | "effort">>) => void;
}) {
  if (unavailable && (state === "failed" || (state === null && unavailable.retrying))) {
    // One stable status wrapper and a button that stays mounted (aria-disabled while loading),
    // so a screen reader hears the change and the focus stays on the retry.
    return (
      <div className="picker">
        <div className="option-field ro">
          <span className="option-label">{t("launch.model")}</span>
          <span className="option-value muted" role="status">
            {state === null ? t("chip.listLoading") : t("launch.model.unavailable")}
          </span>
          <button
            type="button"
            className="btn-ghost option-field-retry"
            aria-disabled={state === null || undefined}
            onClick={() => {
              if (state !== null) unavailable.onRetry();
            }}
          >
            {t("launch.model.retry")}
          </button>
        </div>
      </div>
    );
  }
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

/**
 * FB-95: the folder-trust question; it takes the launch foot's place, takes focus, is a labelled
 * group for a screen reader, and Escape means "Не зараз".
 */
export function FolderTrustQuestion({
  projectRoot,
  provider,
  boxRef,
  onAccept,
  onDecline,
}: {
  /** The folder's full path. */
  projectRoot?: string | undefined;
  provider: WebProvider;
  boxRef?: RefObject<HTMLDivElement | null>;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const id = useId();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group that takes focus, not a fieldset
    <div
      className="launch-trust"
      role="group"
      aria-labelledby={`${id}-t`}
      aria-describedby={`${id}-d`}
      tabIndex={-1}
      ref={boxRef}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onDecline();
        }
      }}
    >
      <h4 id={`${id}-t`}>{t("launch.trust.title")}</h4>
      {projectRoot && <code className="launch-trust-path">{projectRoot}</code>}
      <p id={`${id}-d`}>{trustExplainText(provider)}</p>
      <div className="launch-trust-actions">
        <button type="button" className="btn-ghost" onClick={onDecline}>
          {t("launch.trust.decline")}
        </button>
        <button type="button" className="btn-primary" onClick={onAccept}>
          {t("launch.trust.accept")}
        </button>
      </div>
    </div>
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
  choices = [LEGACY_CHOICE],
  initialProviderId,
  trustDemand = null,
}: {
  /**
   * FB-95: the core refused the launch `folder_trust_required` (a new object each time): the
   * form then shows the folder-trust question for this agent.
   */
  trustDemand?: { agentId: string } | null;
  /** FB-81: the phone shell: the model picker is a bottom sheet. */
  phone?: boolean;
  /** FB-49: the agents the project can be launched with; the form is the chosen one's. */
  choices?: readonly LaunchChoice[];
  /** FB-49: the agent the form starts on (default: the first choice). */
  initialProviderId?: string;
  /**
   * FB-45: the project folder's commands for the first message's autocomplete; a function takes
   * the chosen provider's (FB-49). Offered only to a provider with `commands`.
   */
  commands?: CommandsSource | ((provider: WebProvider) => CommandsSource);
  /**
   * FB-68: loads the project's models for the chosen provider. Without it a legacy form has the
   * free-text model field and any other provider no model field.
   */
  models?: (provider: WebProvider, refresh?: boolean) => Promise<ProjectModels>;
  /** Commands that need the terminal are left out (the phone). */
  hideTerminalOnly?: boolean;
  projectName: string;
  /** Shown under the name in the card head. */
  projectRoot?: string;
  projectColor?: string | undefined;
  busy: boolean;
  error: string | null;
  /** `attachments`: the staged upload ids (FB-62); the prompt may be empty then. */
  onSubmit: (
    values: LaunchFormValues,
    attachments: string[],
    provider: WebProvider,
    trustFolder: boolean,
  ) => void;
}) {
  const [choiceId, setChoiceId] = useState(
    () =>
      choices.find((c) => c.provider.id === initialProviderId)?.provider.id ??
      choices[0]?.provider.id ??
      "",
  );
  const choice = choices.find((c) => c.provider.id === choiceId) ?? choices[0];
  const latestProvider = choice?.provider ?? LEGACY_PROVIDER;
  // A provider.updated that changes only notices rebuilds the object; keep the identity while
  // the id and capabilities are the same so the model and command lists do not reload.
  const stable = useRef(latestProvider);
  if (
    stable.current.id !== latestProvider.id ||
    JSON.stringify(stable.current.capabilities) !== JSON.stringify(latestProvider.capabilities)
  ) {
    stable.current = latestProvider;
  }
  const provider = stable.current;
  const shown = provider;
  const [values, setValues] = useState<LaunchFormValues>(() => ({
    prompt: "",
    title: "",
    options: choice ? initialOptions(choice) : {},
    model: "",
    effort: "",
  }));
  // A legacy form keeps FB-68's free-text fallback; any other provider shows the picker or nothing.
  const wantsModels = provider.legacy || can(provider, "models");
  const [modelsState, setModelsState] = useState<ModelsState>(
    models && wantsModels ? null : "failed",
  );
  const [modelsTry, setModelsTry] = useState(0);
  const [autoTries, setAutoTries] = useState(0);
  const [everFailed, setEverFailed] = useState(false);
  const refreshNext = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new agent starts the retry state over
  useEffect(() => {
    setEverFailed(false);
    setAutoTries(0);
  }, [models, provider]);
  useEffect(() => {
    if (modelsState === "failed") setEverFailed(true);
  }, [modelsState]);
  // The list is also asked again by itself after the core's back-off (visible page, few tries).
  const listFailedHere = modelsState === "failed" && !!models && wantsModels && !provider.legacy;
  useEffect(() => {
    if (!listFailedHere) return;
    return (
      armAutoRetry(autoTries, () => {
        setAutoTries((n) => n + 1);
        setModelsTry((n) => n + 1);
      }) ?? undefined
    );
  }, [listFailedHere, autoTries]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `modelsTry` re-runs the load (FB-84)
  useEffect(() => {
    if (!models || !wantsModels) {
      setModelsState("failed");
      return;
    }
    let live = true;
    setModelsState(null);
    const refresh = refreshNext.current;
    refreshNext.current = false;
    models(provider, refresh).then(
      (result) => live && setModelsState(modelsStateOf(result)),
      () => live && setModelsState("failed"),
    );
    return () => {
      live = false;
    };
  }, [models, provider, wantsModels, modelsTry]);
  const commandsSource = useMemo(
    () =>
      !can(provider, "commands")
        ? undefined
        : typeof commands === "function"
          ? commands(provider)
          : commands,
    [commands, provider],
  );
  const uploads = can(provider, "uploads");
  const imagesOnly = uploadsImagesOnly(provider);
  const promptId = useId();
  const agentId = useId();
  // FB-62: files upload (staged) as soon as they are added; Send waits for them.
  const attach = useAttachments(null);
  const addFiles = (files: File[]) => attach.controller.add(imagesOnly ? onlyImages(files) : files);
  const drop = useFileDrop(addFiles, uploads);
  const [waiting, setWaiting] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const hasInput = values.prompt.trim().length > 0 || attach.items.length > 0;
  const set = (patch: Partial<LaunchFormValues>) => setValues((v) => ({ ...v, ...patch }));
  /** Another agent: its own fields start fresh (model, effort and options do not carry over). */
  function chooseAgent(next: LaunchChoice) {
    if (next.provider.id === shown.id) return;
    for (const item of attach.items) attach.controller.remove(item.localId);
    setChoiceId(next.provider.id);
    setValues((v) => ({ ...v, model: "", effort: "", options: initialOptions(next) }));
  }
  // FB-95: the folder-trust question takes the foot's place; once accepted it never comes back.
  const [trust, setTrust] = useState<TrustState>(TRUST_START);
  const { asking } = trust;
  const trustBox = useRef<HTMLDivElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const refocusSubmit = useRef(false);
  useEffect(() => {
    if (asking) {
      // Focus first, then scroll the whole question into view (clear of the phone's tab bar).
      trustBox.current?.focus({ preventScroll: true });
      trustBox.current?.scrollIntoView?.({ block: "nearest" });
    } else if (refocusSubmit.current) {
      refocusSubmit.current = false;
      submitButton.current?.focus();
    }
  }, [asking]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new refusal asks
  useEffect(() => {
    if (trustDemand !== null && shown.id === trustDemand.agentId) {
      setTrust(coreDemandedTrust);
    }
  }, [trustDemand]);
  // The question and the warning follow the chosen agent.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the agent changed
  useEffect(() => setTrust((state) => ({ ...state, asking: false })), [shown.id]);
  const shownError = attachError ?? error;
  // A refused launch (or a failed upload) takes focus so it is read at once.
  const errorBlock = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (shownError) errorBlock.current?.focus();
  }, [shownError]);
  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!hasInput || busy || waiting) return;
    // The first launch in a folder the agent asks about: ask, send nothing yet.
    run(pressLaunch(trust, choice?.trustRequired === true));
  }
  function run(step: TrustStep) {
    setTrust(step.state);
    if (step.send === false) return;
    const { trustFolder } = step.send;
    setWaiting(true);
    setAttachError(null);
    attach.controller.ready().then(
      (ids) => {
        setWaiting(false);
        onSubmit(values, ids, provider, trustFolder);
      },
      (failure) => {
        setWaiting(false);
        setAttachError(
          failure instanceof AttachmentsFailed ? failure.message : t("errors.generic"),
        );
      },
    );
  }
  function decline() {
    refocusSubmit.current = true;
    run(declineTrust(trust));
  }
  function accept() {
    if (!hasInput || busy || waiting) return;
    refocusSubmit.current = true;
    run(acceptTrust());
  }
  const pending = busy || waiting;
  const uploading = waiting || attach.items.some((item) => item.status === "uploading");
  const submitKeys = phone ? null : shortcutText("submit");
  const submitTitle = submitKeys ? `${t("launch.submit")} (${submitKeys})` : t("launch.submit");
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
        {choices.length >= 2 && (
          <div className="form-row launch-agent">
            <span id={agentId} className="form-row-label">
              {t("launch.agentLabel")}
            </span>
            <span className="seg" role="radiogroup" aria-labelledby={agentId}>
              {choices.map((entry) => (
                // biome-ignore lint/a11y/useSemanticElements: a button with the WAI-ARIA radio pattern
                <button
                  key={entry.provider.id}
                  type="button"
                  role="radio"
                  aria-checked={entry.provider.id === shown.id}
                  onClick={() => chooseAgent(entry)}
                >
                  {entry.provider.name}
                </button>
              ))}
            </span>
          </div>
        )}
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
            source={commandsSource}
            hideTerminalOnly={hideTerminalOnly}
          />
          <div className="prompt-foot">
            {uploads && (
              <AttachButton
                disabled={busy}
                onFiles={addFiles}
                {...(imagesOnly ? { accept: "image/*" } : {})}
              />
            )}
            <span className="prompt-hint muted small">
              {submitKeys ? t("launch.hint", { keys: submitKeys }) : t("launch.hintPhone")}
            </span>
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
          {showsModelField(provider, models !== undefined, modelsState) && (
            <ModelPickers
              state={modelsState}
              values={values}
              onChange={set}
              {...(provider.legacy
                ? {}
                : {
                    unavailable: {
                      onRetry: () => {
                        refreshNext.current = true;
                        setModelsTry((n) => n + 1);
                      },
                      retrying: modelsState === null && everFailed,
                    },
                  })}
              sheet={phone ? true : undefined}
            />
          )}
          {choice?.options.map((descriptor) => (
            <OptionField
              key={`${provider.id}:${descriptor.id}`}
              descriptor={descriptor}
              provider={provider}
              value={values.options[descriptor.id] ?? optionInitial(descriptor)}
              onChange={(value) => set({ options: { ...values.options, [descriptor.id]: value } })}
            />
          ))}
        </div>
      </fieldset>
      {shownError && (
        <p className="error launch-error" role="alert" tabIndex={-1} ref={errorBlock}>
          {shownError}
        </p>
      )}
      {choice?.warningCode && (
        <p className="launch-warning" role="status" data-warning={choice.warningCode}>
          {launchWarningText(choice.warningCode, provider)}
        </p>
      )}
      {asking ? (
        <FolderTrustQuestion
          projectRoot={projectRoot}
          provider={provider}
          boxRef={trustBox}
          onAccept={accept}
          onDecline={decline}
        />
      ) : (
        <footer className="launch-foot">
          <span className="muted small launch-foot-note">{t("launch.foot")}</span>
          <button
            type="submit"
            className="btn-primary"
            ref={submitButton}
            disabled={pending || !hasInput}
            title={hasInput ? submitTitle : t("launch.needsInput")}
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
      )}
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
  const providers = useProviders();
  const project = projects.find((p) => p.projectId === projectId);
  // FB-83: nothing is started on another computer from here yet.
  const machine = projectMachine(providers, project);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trustDemand, setTrustDemand] = useState<{ agentId: string } | null>(null);
  const legacy = providers.some((p) => p.legacy);

  // FB-49: a core with providers answers which of them can start an agent in this project.
  const [fetched, setFetched] = useState<ProjectLaunch | "failed" | null>(null);
  const asks = !legacy && machine === null && launchProviders(providers).length > 0;
  useEffect(() => {
    if (!asks) return;
    let live = true;
    setFetched(null);
    session
      .authed((token) => getProjectLaunch(token, projectId))
      .then(
        (answer) => live && setFetched(answer),
        () => live && setFetched("failed"),
      );
    return () => {
      live = false;
    };
  }, [asks, projectId]);
  const choices = useMemo<readonly LaunchChoice[] | null>(() => {
    if (legacy) return [LEGACY_CHOICE];
    if (!asks) return [];
    return fetched === null ? null : deriveChoices(providers, fetched);
  }, [legacy, asks, fetched, providers]);
  const [lastUsed] = useState(() => readLastUsed(projectId));

  // Stable per project so the form loads the list once per agent.
  const loadModels = useCallback(
    (provider: WebProvider, refresh = false) =>
      session.authed((token) =>
        getProjectModels(token, projectId, undefined, requestProviderId(provider), refresh),
      ),
    [projectId],
  );
  const commandsFor = useCallback(
    (provider: WebProvider): CommandsSource => ({
      // The project id (and the agent) key the list; no session exists yet (FB-45).
      sessionId: provider.legacy ? projectId : `${projectId}|${provider.id}`,
      load: () =>
        session.authed((token) =>
          getProjectCommands(token, projectId, undefined, requestProviderId(provider)),
        ),
    }),
    [projectId],
  );

  async function launch(
    values: LaunchFormValues,
    attachments: string[],
    provider: WebProvider,
    trustFolder: boolean,
  ) {
    setBusy(true);
    setError(null);
    try {
      const request = launchRequest(projectId, values, attachments, provider);
      if (trustFolder) request.trustFolder = true;
      const { sessionId } = await session.authed((token) => launchSession(token, request));
      if (!provider.legacy) writeLastUsed(projectId, provider.id);
      navigate(sessionHref(sessionId));
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === ErrorCodes.folderTrustRequired) {
        // Not a failure: the form asks the user (FB-95).
        setTrustDemand({ agentId: provider.id });
      } else {
        setError(launchFailureText(failure));
      }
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
      {project && machine !== null ? (
        <p className="muted launch-none">
          {t("machines.readOnly", { name: machineName(machine) })}
        </p>
      ) : project ? (
        choices === null ? (
          <LaunchSkeleton />
        ) : choices.length === 0 ? (
          <p className="muted launch-none">{t("launch.noAgent")}</p>
        ) : (
          <LaunchForm
            projectName={project.name}
            projectRoot={project.rootPath}
            projectColor={project.color}
            busy={busy}
            error={error}
            choices={choices}
            initialProviderId={defaultChoice(choices, lastUsed)}
            trustDemand={trustDemand}
            models={loadModels}
            phone={phone}
            hideTerminalOnly={phone}
            commands={commandsFor}
            onSubmit={(values, attachments, provider, trust) =>
              void launch(values, attachments, provider, trust)
            }
          />
        )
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
