/**
 * FB-72 S2b: the model and effort chip of the composer action row. It shows what the session
 * runs with and opens the shared picker; a live hub session switches at once with
 * `sessions.setModel`, a resting one hands its choice to the next `sessions.continue`, and a
 * session the hub cannot switch shows the chip read-only with the reason.
 */
import type {
  EffortLevel,
  ProjectModels,
  Session,
  SessionsSetModelAccepted,
} from "@agent-hub/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { setSessionModel } from "../api/sessions.ts";
import { session as auth } from "../auth/session.ts";
import { t } from "../i18n/uk.ts";
import { shortcutText } from "../keyboard.ts";
import {
  can,
  LEGACY_PROVIDER,
  providerText,
  requestProviderId,
  type WebProvider,
} from "../providers/capabilities.ts";
import {
  chipMode,
  chipView,
  continueChoice,
  EMPTY_MODELS,
  performSwitch,
  pickerValueOf,
  settingsReasonText,
  switchOf,
} from "./composer-chip-model.ts";
import { ModelEffortPicker } from "./ModelEffortPicker.tsx";
import { effortWord, type PickerValue } from "./model-effort-picker-model.ts";
import {
  forgetProjectModels,
  loadProjectModels,
  retryOnOpen,
  watchFailedList,
} from "./project-models.ts";

type LoadModels = (
  projectId: string,
  provider?: string,
  refresh?: boolean,
  sessionId?: string,
) => Promise<ProjectModels>;

type Listing =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; models: ProjectModels };

/**
 * Loads the project's model list once per project; `retry` is the user's "Спробувати ще" and
 * lists again past the core's back-off. A failed list is also retried by itself (FB-84) after
 * the back-off, only while the page is visible and at most a few times (`watchFailedList`);
 * opening the picker retries it too (`retryQuietly`).
 */
function useModelList(
  projectId: string,
  enabled: boolean,
  load: LoadModels,
  provider: string | undefined,
  sessionId: string | undefined,
): { listing: Listing; retry: () => void; retryQuietly: () => void } {
  const [listing, setListing] = useState<Listing>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [autoTries, setAutoTries] = useState(0);
  const refreshNext = useRef(false);
  const failed = listing.status === "failed";
  const reload = () => setAttempt((n) => n + 1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `reload` only sets state
  useEffect(
    () =>
      watchFailedList({
        enabled,
        failed,
        tries: autoTries,
        projectId,
        provider,
        sessionId,
        countTry: () => setAutoTries((n) => n + 1),
        reload,
      }),
    [enabled, failed, autoTries, projectId, provider, sessionId],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` re-runs the load
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const refresh = refreshNext.current;
    refreshNext.current = false;
    setListing({ status: "loading" });
    const read =
      sessionId === undefined
        ? load(projectId, provider, refresh)
        : load(projectId, provider, refresh, sessionId);
    read.then(
      (models) =>
        live &&
        setListing(models.source === "none" ? { status: "failed" } : { status: "ready", models }),
      () => live && setListing({ status: "failed" }),
    );
    return () => {
      live = false;
    };
  }, [projectId, enabled, load, provider, sessionId, attempt]);
  return {
    listing,
    retry: () => {
      refreshNext.current = true;
      forgetProjectModels(projectId, provider, sessionId);
      reload();
    },
    retryQuietly: () => retryOnOpen({ failed, projectId, provider, sessionId, reload }),
  };
}

type ChipSession = Pick<
  Session,
  "sessionId" | "projectId" | "steer" | "model" | "effort" | "effortSource"
>;

export interface SessionModelChipProps {
  session: ChipSession;
  /** The composer can continue a resting session (`onContinue` is wired). */
  canContinue: boolean;
  /** The session's provider (FB-49): no `models` capability, no chip; its texts word the notes. */
  provider?: WebProvider | undefined;
  /** A message or a continue is on its way: a pick now would not reach it. */
  locked?: boolean;
  /** A phone: the picker opens as a bottom sheet and no shortcut is named. */
  phone?: boolean;
  /** A change opens the popover (the ⌥M shortcut). */
  openRequest?: number;
  /** A resting session's choice for `sessions.continue`; null = defaults. */
  onContinueChoice: (choice: { model?: string; effort?: EffortLevel } | null) => void;
  /** A switch was applied: the conversation page is read again. */
  onApplied: () => void;
  /** The inline message under the composer; null clears it. */
  onError: (message: string | null) => void;
  loadModels?: LoadModels;
  switchModel?: (
    sessionId: string,
    change: { model?: string | null; effort?: EffortLevel | null },
  ) => Promise<Pick<SessionsSetModelAccepted["result"], "session">>;
}

const switchViaCore = (
  sessionId: string,
  change: { model?: string | null; effort?: EffortLevel | null },
) => auth.authed((token) => setSessionModel(token, sessionId, change));

export function SessionModelChip({
  session,
  provider = LEGACY_PROVIDER,
  canContinue,
  phone = false,
  locked = false,
  openRequest,
  onContinueChoice,
  onApplied,
  onError,
  loadModels = loadProjectModels,
  switchModel = switchViaCore,
}: SessionModelChipProps) {
  const mode = can(provider, "models")
    ? chipMode(session.steer, canContinue, session.model != null)
    : "hidden";
  const resting = !session.steer.message;
  const { listing, retry, retryQuietly } = useModelList(
    session.projectId,
    // A read-only chip needs the list too: it names the model (FB-103).
    mode !== "hidden",
    loadModels,
    requestProviderId(provider),
    // FB-83 R7: on another computer the list is the one of this session's agent.
    provider.machine === undefined ? undefined : session.sessionId,
  );
  const models = listing.status === "ready" ? listing.models : EMPTY_MODELS;

  // What a finished switch applied, until the roster's own copy catches up.
  const [override, setOverride] = useState<ChipSession | null>(null);
  const known = override ?? session;
  const syncKey = `${session.model?.value ?? ""}|${session.effort ?? ""}`;
  const lastSync = useRef(syncKey);
  useEffect(() => {
    if (lastSync.current === syncKey) return;
    lastSync.current = syncKey;
    setOverride(null);
  }, [syncKey]);

  const [pending, setPending] = useState<PickerValue | null>(null);
  const [chosen, setChosen] = useState<PickerValue | null>(null);
  const [announce, setAnnounce] = useState("");
  const base = pickerValueOf(known, models);
  const value = pending ?? chosen ?? base;

  const commit = useCallback(
    async (next: PickerValue) => {
      // The effort of a PhpStorm session is not ours to change.
      const target = mode === "model" ? { model: next.model, effort: value.effort } : next;
      if (resting) {
        setChosen(target);
        onContinueChoice(continueChoice(target));
        return;
      }
      const change = switchOf(value, target);
      if (change === null) return;
      setPending(target);
      setAnnounce("");
      onError(null);
      const done = await performSwitch((body) => switchModel(session.sessionId, body), change);
      setPending(null);
      if (!done.ok) {
        onError(done.message);
        return;
      }
      setOverride({ ...session, ...pickFields(done.session) });
      setAnnounce(announceText(models, target, change));
      onApplied();
    },
    [mode, resting, value, onContinueChoice, onError, onApplied, switchModel, session, models],
  );

  if (mode === "hidden") return null;
  const readOnly = mode === "readonly";
  const view = chipView(models, value, known, pending !== null, listing.status === "ready");
  const reason = readOnly ? settingsReasonText(session.steer.settingsReason, provider) : undefined;
  const keys = phone ? null : shortcutText("model");
  const shortcut = keys === null ? "" : ` (${keys})`;
  const title = readOnly
    ? (reason ?? "")
    : view.muted && view.defaultsText
      ? `${t("chip.defaultTooltip", { value: view.defaultsText })}${shortcut}`
      : keys === null
        ? t("chip.tooltipPhone", { value: view.text })
        : t("chip.tooltip", { value: view.text, keys });
  const note = resting
    ? t("chip.continueHint")
    : mode === "model"
      ? (providerText(provider, "chip.model_only_foot") ?? t("chip.modelOnlyFoot"))
      : t("chip.liveFoot");

  return (
    <>
      <ModelEffortPicker
        models={models}
        value={value}
        onChange={(next) => void commit(next)}
        readOnly={readOnly}
        sheet={phone ? true : undefined}
        locked={locked}
        note={note}
        {...(mode === "model"
          ? {
              effortNote:
                providerText(provider, "chip.effort_elsewhere") ?? t("chip.effortElsewhere"),
            }
          : {})}
        listState={listing.status === "ready" ? "ready" : listing.status}
        onOpen={retryQuietly}
        onRetry={retry}
        {...(openRequest !== undefined ? { openRequest } : {})}
        chip={{ view, busy: pending !== null, title, ...(reason ? { reason } : {}) }}
      />
      <span className="visually-hidden" aria-live="polite">
        {announce}
      </span>
    </>
  );
}

function pickFields(done: Session): Pick<Session, "model" | "effort" | "effortSource"> {
  return { model: done.model, effort: done.effort, effortSource: done.effortSource };
}

function announceText(
  models: ProjectModels,
  target: PickerValue,
  change: { model?: string | null; effort?: EffortLevel | null },
): string {
  if (change.model !== undefined) {
    const name =
      models.models.find((m) => (target.model === "" ? m.isDefault : m.value === target.model))
        ?.displayName ?? target.model;
    return t("chip.announceModel", { name });
  }
  return t("chip.announceEffort", {
    name: target.effort === "" ? t("picker.effort.default") : effortWord(target.effort),
  });
}
