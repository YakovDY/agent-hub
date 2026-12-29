import type {
  EffortLevel,
  OptionDescriptor,
  ProjectLaunch,
  ProjectModels,
  ProviderMachine,
} from "@agent-hub/contract";
import { ErrorCodes } from "@agent-hub/contract";
import {
  type CSSProperties,
  type FormEvent,
  type ReactNode,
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
import { machineFailureText } from "../command-text.ts";
import { launchWarningText, trustExplainText } from "../components/AccountAlert.tsx";
import {
  AttachButton,
  AttachmentStripView,
  useAttachments,
  useFileDrop,
} from "../components/AttachmentStrip.tsx";
import { AttachmentsFailed } from "../components/attachments-model.ts";
import { type CommandsSource, CommandTextarea } from "../components/CommandTextarea.tsx";
import { sendFileText } from "../components/file-failure.ts";
import { ModelEffortPicker } from "../components/ModelEffortPicker.tsx";
import { tooOldForFiles, useNoFiles } from "../components/no-files.ts";
import { OptionField, optionInitial } from "../components/OptionField.tsx";
import { OutcomeNotice } from "../components/OutcomeNotice.tsx";
import { armAutoRetry } from "../components/project-models.ts";
import { useNow } from "../components/SessionRow.tsx";
import { type PlainKey, t } from "../i18n/uk.ts";
import { shortcutText } from "../keyboard.ts";
import {
  can,
  LEGACY_PROVIDER,
  launchProviders,
  onlyImages,
  providerById,
  providerText,
  requestProviderId,
  uploadsImagesOnly,
  type WebProvider,
} from "../providers/capabilities.ts";
import { LEGACY_LAUNCH_OPTIONS, legacyLaunchBody } from "../providers/legacy-claude.ts";
import {
  machineAway,
  machineSessionText,
  type ProjectMachine,
  projectMachine,
  providersForProject,
} from "../providers/machines.ts";
import { useProviders } from "../providers/use-providers.ts";
import { linkTo, navigate, sessionPath } from "../router.ts";
import { type DraftUpload, loadDraft } from "../state/drafts.ts";
import { type OutcomeState, sessionIdOf } from "../state/outcomes.ts";
import { useDraftSaver } from "../state/use-draft-saver.ts";
import { outcomes, useOutcome } from "../state/use-outcome.ts";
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
  const machine = machineFailureText(error);
  if (machine !== null) return machine;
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
        // A kind of option a newer core added cannot be drawn; the agent's own setting stands.
        options: candidate.options.filter((option) => option.kind === "choice"),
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
  tracked,
}: {
  /**
   * FB-83 R5: a launch on another computer: the prompt is kept as a draft, the form waits while
   * a launch is unsettled, and `stateLine` takes the button's place while it cannot launch.
   */
  tracked?: TrackedLaunch | undefined;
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
  commands?: CommandsSource | ((provider: WebProvider, agent?: string) => CommandsSource);
  /**
   * FB-68: loads the project's models for the chosen provider. Without it a legacy form has the
   * free-text model field and any other provider no model field.
   */
  models?: (provider: WebProvider, refresh?: boolean, agent?: string) => Promise<ProjectModels>;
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
    /** The same files as a draft keeps them. */
    uploads: readonly DraftUpload[],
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
    prompt: tracked ? (loadDraft(tracked.draftKey)?.text ?? "") : "",
    title: "",
    options: choice ? initialOptions(choice) : {},
    model: "",
    effort: "",
  }));
  // A legacy form keeps FB-68's free-text fallback; any other provider shows the picker or nothing.
  // FB-83 R7: with several agents on the other computer, the lists are the chosen one's.
  const agent = tracked ? chosenAgent(choice?.options ?? [], values.options) : undefined;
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
  }, [models, provider, agent]);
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
    const read = agent === undefined ? models(provider, refresh) : models(provider, refresh, agent);
    read.then(
      (result) => live && setModelsState(modelsStateOf(result)),
      () => live && setModelsState("failed"),
    );
    return () => {
      live = false;
    };
  }, [models, provider, agent, wantsModels, modelsTry]);
  const commandsSource = useMemo(
    () =>
      !can(provider, "commands")
        ? undefined
        : typeof commands === "function"
          ? commands(provider, agent)
          : commands,
    [commands, provider, agent],
  );
  const uploads = can(provider, "uploads");
  const imagesOnly = uploadsImagesOnly(provider);
  const promptId = useId();
  const agentId = useId();
  // FB-62: files upload (staged) as soon as they are added; Send waits for them. FB-83 R6:
  // those of another computer's project go there and stay with its draft.
  const farName = tracked ? tracked.machine?.label || t("machines.unnamed") : null;
  const [restored] = useState(() => (tracked ? loadDraft(tracked.draftKey)?.uploads : undefined));
  const attach = useAttachments(null, restored, {
    machine: farName,
    projectId: tracked?.projectId,
  });
  const addFiles = (files: File[]) => {
    if (!tracked?.held) attach.controller.add(imagesOnly ? onlyImages(files) : files);
  };
  const drop = useFileDrop(addFiles, uploads);
  const [waiting, setWaiting] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const hasInput = values.prompt.trim().length > 0 || attach.items.length > 0;
  const set = (patch: Partial<LaunchFormValues>) => setValues((v) => ({ ...v, ...patch }));
  function removeFiles() {
    for (const item of attach.items) attach.controller.remove(item.localId);
  }
  /** Another agent: its own fields start fresh (model, effort and options do not carry over). */
  function chooseAgent(next: LaunchChoice) {
    if (next.provider.id === shown.id) return;
    removeFiles();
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
    if (!hasInput || busy || waiting || held || tracked?.stateLine) return;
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
        // What the fields show is what goes: the offer may be newer than the form.
        const sent = tracked
          ? Object.fromEntries(
              options.map((d) => [d.id, values.options[d.id] ?? optionInitial(d)] as const),
            )
          : values.options;
        discard();
        const kept = attach.controller.draftUploads();
        onSubmit({ ...values, options: sent }, ids, provider, trustFolder, kept);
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
    if (!hasInput || busy || waiting || held) return;
    refocusSubmit.current = true;
    run(acceptTrust());
  }
  const pending = busy || waiting;
  const uploading = waiting || attach.items.some((item) => item.status === "uploading");
  const held = tracked?.held === true;
  const discard = useDraftSaver(
    tracked?.draftKey,
    values.prompt,
    tracked ? attach.controller.draftUploads() : [],
  );
  const noFiles = useNoFiles(uploads ? undefined : tracked?.machine);
  // Delivered: the text is done with, and the form must not bring the draft back.
  const delivered = tracked != null && tracked.delivered === values.prompt;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the delivery clears
  useEffect(() => {
    if (!delivered) return;
    discard();
    set({ prompt: "" });
    attach.controller.clear();
  }, [delivered]);
  // The options shown; with several agents on the other computer, the chosen one's.
  const options = tracked
    ? visibleOptions(choice?.options ?? [], values.options)
    : (choice?.options ?? []);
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
      {...noFiles.handlers}
      data-dropping={drop.dragging ? "true" : undefined}
    >
      <header className="launch-head">
        <h3 title={projectRoot ? `${projectName}\n${projectRoot}` : projectName}>
          <span className="launch-dot" aria-hidden="true" />
          {projectName}
          {farName !== null && <span className="machine-label"> · {farName}</span>}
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
            menuSide="down"
            id={promptId}
            rows={5}
            value={values.prompt}
            placeholder={t("launch.promptPlaceholder")}
            onChange={(prompt) => set({ prompt })}
            readOnly={held}
            source={commandsSource}
            hideTerminalOnly={hideTerminalOnly}
          />
          <div className="prompt-foot">
            {uploads && (
              <AttachButton
                disabled={busy || held}
                onFiles={addFiles}
                {...(imagesOnly ? { accept: "image/*" } : {})}
              />
            )}
            {!uploads && tooOldForFiles(tracked?.machine) && (
              <AttachButton onFiles={addFiles} onRefused={noFiles.refuse} />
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
              machine={farName}
              locked={held}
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
          {options.map((descriptor) => (
            <OptionField
              key={`${provider.id}:${descriptor.id}`}
              descriptor={descriptor}
              provider={provider}
              value={values.options[descriptor.id] ?? optionInitial(descriptor)}
              onChange={(value) => {
                const otherAgentChosen = tracked && descriptor.id === AGENT_OPTION;
                if (otherAgentChosen) removeFiles();
                set({
                  options: { ...values.options, [descriptor.id]: value },
                  // As with an agent of this computer: a model and files do not carry over.
                  ...(otherAgentChosen ? { model: "", effort: "" } : {}),
                });
              }}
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
      {noFiles.notice && (
        <p className="muted small launch-note" role="status">
          {noFiles.notice}
        </p>
      )}
      {tracked && (
        <div className="launch-note">
          <OutcomeNotice
            state={tracked.state}
            machine={tracked.machine}
            text={values.prompt}
            hasFiles={attach.items.length > 0}
            onDrop={tracked.onDrop}
            onDismiss={tracked.onDismiss}
            launch
          />
        </div>
      )}
      {tracked?.stateLine ? (
        <div className="launch-note">{tracked.stateLine}</div>
      ) : asking ? (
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
            disabled={pending || held || !hasInput}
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

/** FB-83 R5: what the launch form of a computer's project is told about its tracked launch. */
export interface TrackedLaunch {
  draftKey: string;
  /** FB-83 R6: the project the files are staged for, on its computer. */
  projectId: string;
  machine: ProviderMachine | null | undefined;
  held: boolean;
  /** The prompt that was delivered: only that is cleared. */
  delivered: string | null;
  state: OutcomeState | null;
  onDrop: () => void;
  onDismiss: () => void;
  /** Why nothing can be launched there now; it takes the launch button's place. */
  stateLine: ReactNode;
}

/**
 * Which form the page draws. A computer that cannot launch now draws none, unless the user's
 * text is waiting there: then the form stays with the last offer, or with the bare provider.
 */
export function launchView(
  machine: ProjectMachine | null,
  choices: readonly LaunchChoice[] | null,
  offered: readonly LaunchChoice[],
  now: { away: boolean; held: boolean; provider: WebProvider | undefined },
): readonly LaunchChoice[] | "loading" | "none" {
  if (machine === null) {
    return choices === null ? "loading" : choices.length === 0 ? "none" : choices;
  }
  if (choices !== null && choices.length > 0) return choices;
  if (offered.length > 0) return offered;
  if (now.held && now.provider) {
    return [{ provider: now.provider, options: [], markersMatch: false }];
  }
  if (now.away) return "none";
  return choices === null ? "loading" : "none";
}

/**
 * FB-83 R5: with several agents on the other computer its options carry an `agent` choice, and
 * an option of one agent is named `<agent>.<option>`: only the chosen agent's are shown.
 */
export function visibleOptions(
  options: readonly OptionDescriptor[],
  values: Readonly<Record<string, string>>,
): readonly OptionDescriptor[] {
  const agent = options.find((d) => d.id === AGENT_OPTION);
  if (agent === undefined) return options;
  const chosen = values[AGENT_OPTION] || agent.default || agent.choices[0]?.value || "";
  return options.filter((d) => !d.id.includes(".") || d.id.startsWith(`${chosen}.`));
}

const AGENT_OPTION = "agent";

/** The agent of the other computer the form is set to; undefined when there is no choice. */
export function chosenAgent(
  options: readonly OptionDescriptor[],
  values: Readonly<Record<string, string>>,
): string | undefined {
  const agent = options.find((d) => d.id === AGENT_OPTION);
  if (agent === undefined) return undefined;
  return values[AGENT_OPTION] || agent.default || agent.choices[0]?.value;
}

/** How often a computer that is linked but offered no agent is asked again. */
export const OFFER_RETRY_MS = 10_000;

/**
 * `/projects/:projectId/launch`: on accept, the new session opens in the conversation panel.
 * FB-81: the phone shell (`/m/launch/:projectId`) passes its own home and session paths.
 */
export function LaunchPage({
  projectId,
  home = "/",
  sessionHref = sessionPath,
  phone = false,
  picker,
}: {
  projectId: string;
  /** Where "back" goes. */
  home?: string;
  /** Where the new session opens. */
  sessionHref?: (sessionId: string) => string;
  /** The phone shell: picker as a sheet, no terminal-only commands. */
  phone?: boolean;
  /** FB-121: the project's picker, when the page was opened without a project. */
  picker?: ReactNode;
}) {
  const { projects, phase } = useRoster();
  const providers = useProviders();
  const project = projects.find((p) => p.projectId === projectId);
  // FB-83 R5: a computer's project is launched on that computer, by its own provider.
  const machine = projectMachine(providers, project);
  const served = providersForProject(providers, project);
  const now = useNow(15_000);
  const away = machineAway(machine, now);
  const link = machine?.status?.link;
  const draftKey = machine === null ? null : `launch:${projectId}`;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trustDemand, setTrustDemand] = useState<{ agentId: string } | null>(null);
  const legacy = providers.some((p) => p.legacy);

  // FB-49: a core with providers answers which of them can start an agent in this project.
  const [answered, setAnswered] = useState<{
    projectId: string;
    value: ProjectLaunch | "failed";
  } | null>(null);
  const fetched = answered?.projectId === projectId ? answered.value : null;
  const asks = !legacy && launchProviders(served).length > 0;
  const [offerTry, setOfferTry] = useState(0);
  // What a computer's agents offered last: the form and its text stay while the link is away.
  const offered = useRef<{ projectId: string; choices: readonly LaunchChoice[] }>({
    projectId,
    choices: [],
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: a computer is asked again when its link changes
  useEffect(() => {
    if (!asks) return;
    let live = true;
    if (machine === null) setAnswered(null);
    session
      .authed((token) => getProjectLaunch(token, projectId))
      .then(
        (value) => live && setAnswered({ projectId, value }),
        () => live && setAnswered({ projectId, value: "failed" }),
      );
    return () => {
      live = false;
    };
  }, [asks, projectId, link, offerTry]);
  const choices = useMemo<readonly LaunchChoice[] | null>(() => {
    if (legacy) return [LEGACY_CHOICE];
    if (!asks) return [];
    return fetched === null ? null : deriveChoices(providers, fetched);
  }, [legacy, asks, fetched, providers]);
  // A slow answer (a computer waking up) counts as "no agent": it is asked again while linked.
  const offersNone = machine !== null && link === "online" && asks && choices?.length === 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each answer arms the next question
  useEffect(() => {
    if (!offersNone) return;
    const timer = setTimeout(() => setOfferTry((n) => n + 1), OFFER_RETRY_MS);
    return () => clearTimeout(timer);
  }, [offersNone, answered]);
  const [lastUsed] = useState(() => readLastUsed(projectId));

  // Stable per project so the form loads the list once per agent.
  const loadModels = useCallback(
    (provider: WebProvider, refresh = false, agent?: string) =>
      session.authed((token) =>
        getProjectModels(token, projectId, undefined, requestProviderId(provider), refresh, {
          agent,
        }),
      ),
    [projectId],
  );
  const commandsFor = useCallback(
    (provider: WebProvider, agent?: string): CommandsSource => ({
      // The project id (and the agent) key the list; no session exists yet (FB-45).
      sessionId: provider.legacy
        ? projectId
        : `${projectId}|${provider.id}${agent === undefined ? "" : `|${agent}`}`,
      load: () =>
        session.authed((token) =>
          getProjectCommands(token, projectId, undefined, requestProviderId(provider), false, {
            agent,
          }),
        ),
    }),
    [projectId],
  );

  if (offered.current.projectId !== projectId) offered.current = { projectId, choices: [] };
  if (machine !== null && choices !== null && choices.length > 0) {
    offered.current = { projectId, choices };
  }
  const outcome = useOutcome(draftKey, machine?.status, {
    onDelivered: (response) => {
      const id = sessionIdOf(response);
      if (id !== null) navigate(sessionHref(id));
    },
    onRejected: (failure) => refused(failure, served[0]?.id ?? ""),
  });
  function refused(failure: unknown, agentId: string) {
    if (failure instanceof ApiError && failure.code === ErrorCodes.folderTrustRequired) {
      // Not a failure: the form asks the user (FB-95).
      setTrustDemand({ agentId });
    } else {
      const name = machine?.status?.label;
      const far = machine === null ? null : sendFileText(failure, name || t("machines.unnamed"));
      setError(far ?? launchFailureText(failure));
    }
  }

  async function launch(
    values: LaunchFormValues,
    attachments: string[],
    provider: WebProvider,
    trustFolder: boolean,
    uploads: readonly DraftUpload[],
  ) {
    setBusy(true);
    setError(null);
    try {
      const request = launchRequest(projectId, values, attachments, provider);
      if (trustFolder) request.trustFolder = true;
      let sessionId: string;
      if (draftKey === null) {
        ({ sessionId } = await session.authed((token) => launchSession(token, request)));
      } else {
        const sent = await outcomes.send(
          draftKey,
          values.prompt,
          (id) => session.authed((token) => launchSession(token, request, id)),
          uploads,
        );
        if (!sent.delivered) return;
        sessionId = sent.value.sessionId;
      }
      if (!provider.legacy) writeLastUsed(projectId, provider.id);
      navigate(sessionHref(sessionId));
    } catch (failure) {
      refused(failure, provider.id);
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
      {picker}
      {project ? (
        (() => {
          const view = launchView(machine, choices, offered.current.choices, {
            away,
            held: draftKey !== null && (outcome.state !== null || loadDraft(draftKey) !== null),
            provider: served[0],
          });
          if (view === "loading") return <LaunchSkeleton />;
          const unavailable =
            fetched !== null && fetched !== "failed"
              ? fetched.providers.find((p) => !p.available)?.reasonCode
              : null;
          const why =
            machine === null
              ? null
              : (machineSessionText(machine, now, unavailable) ??
                (choices !== null && choices.length === 0
                  ? (providerText(served[0], unavailable ?? "") ?? t("launch.noAgent"))
                  : null));
          const stateLine = why === null ? null : <p className="muted small">{why}</p>;
          if (view === "none") {
            return <div className="muted launch-none">{stateLine ?? t("launch.noAgent")}</div>;
          }
          return (
            <LaunchForm
              key={draftKey}
              projectName={project.name}
              projectRoot={project.rootPath}
              projectColor={project.color}
              busy={busy}
              error={error}
              choices={view}
              initialProviderId={defaultChoice(view, lastUsed)}
              trustDemand={trustDemand}
              models={loadModels}
              phone={phone}
              hideTerminalOnly={phone}
              commands={commandsFor}
              tracked={
                draftKey === null
                  ? undefined
                  : {
                      draftKey,
                      projectId,
                      machine: machine?.status,
                      held: outcome.held,
                      delivered: outcome.state?.phase === "delivered" ? outcome.state.text : null,
                      state: outcome.state,
                      onDrop: outcome.drop,
                      onDismiss: outcome.dismiss,
                      stateLine,
                    }
              }
              onSubmit={(values, attachments, provider, trust, uploads) =>
                void launch(values, attachments, provider, trust, uploads)
              }
            />
          );
        })()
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
