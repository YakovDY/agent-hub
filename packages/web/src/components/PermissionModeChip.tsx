/**
 * FB-110: the permission mode chip of the composer row, beside the model chip. A live session
 * switches at once with `sessions.setPermissionMode` and the chip shows the mode in effect; a
 * resting one hands its choice to the next `sessions.continue`; where the hub cannot switch, the
 * chip is read-only and says why. The choices are the launch form's `permissions` option.
 */
import type {
  PermissionMode,
  ProjectLaunch,
  Session,
  SessionsSetPermissionModeAccepted,
} from "@agent-hub/contract";
import { type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError } from "../api/client.ts";
import { getProjectLaunch } from "../api/projects.ts";
import { setSessionPermissionMode } from "../api/sessions.ts";
import { session as auth } from "../auth/session.ts";
import { t } from "../i18n/uk.ts";
import { can, providerText, type WebProvider } from "../providers/capabilities.ts";
import { ChipPopover } from "./ChipPopover.tsx";
import { PermissionModeGlyph } from "./PermissionModeGlyph.tsx";
import {
  modeChoices,
  modeName,
  modeReasonText,
  permissionsDescriptor,
} from "./permission-mode-model.ts";

export type ModeChipSession = Pick<Session, "sessionId" | "projectId" | "steer" | "permissionMode">;

export interface PermissionModeChipProps {
  session: ModeChipSession;
  /** The session's provider: without the `permissionMode` capability there is no chip. */
  provider: WebProvider;
  /** The composer can continue a resting session. */
  canContinue: boolean;
  /** A resting session's choice for `sessions.continue`; null = the user's settings. */
  onContinueChoice: (mode: PermissionMode | null) => void;
  /** A switch was applied: the conversation page is read again. */
  onApplied: () => void;
  /** The inline message under the composer; null clears it. */
  onError: (message: string | null) => void;
  loadLaunch?: (projectId: string) => Promise<ProjectLaunch>;
  switchMode?: (
    sessionId: string,
    mode: PermissionMode,
  ) => Promise<Pick<SessionsSetPermissionModeAccepted["result"], "permissionMode">>;
}

const loadViaCore = (projectId: string) =>
  auth.authed((token) => getProjectLaunch(token, projectId));
const switchViaCore = (sessionId: string, mode: PermissionMode) =>
  auth.authed((token) => setSessionPermissionMode(token, sessionId, mode));

export function PermissionModeChip({
  session,
  provider,
  canContinue,
  onContinueChoice,
  onApplied,
  onError,
  loadLaunch = loadViaCore,
  switchMode = switchViaCore,
}: PermissionModeChipProps) {
  const [open, setOpen] = useState(false);
  const [launch, setLaunch] = useState<ProjectLaunch | "failed" | null>(null);
  const [pending, setPending] = useState(false);
  const [chosen, setChosen] = useState<PermissionMode | null>(null);
  // What a finished switch applied, until the roster's own copy catches up.
  const [applied, setApplied] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const rows = useRef<Array<HTMLButtonElement | null>>([]);
  const popId = useId();
  const shown = can(provider, "permissionMode");

  const synced = useRef(session.permissionMode);
  useEffect(() => {
    if (synced.current === session.permissionMode) return;
    synced.current = session.permissionMode;
    setApplied(null);
  }, [session.permissionMode]);

  const close = useCallback(() => setOpen(false), []);
  const resting = !session.steer.message && session.steer.continue;
  const switchable = session.steer.permissionMode === true && (!resting || canContinue);
  const current = (resting ? chosen : applied) ?? session.permissionMode ?? null;

  useEffect(() => {
    if (!open || !switchable) return;
    let live = true;
    setLaunch(null);
    loadLaunch(session.projectId).then(
      (answer) => live && setLaunch(answer),
      () => live && setLaunch("failed"),
    );
    return () => {
      live = false;
    };
  }, [open, switchable, session.projectId, loadLaunch]);

  const descriptor =
    launch === null || launch === "failed" ? null : permissionsDescriptor(launch, provider);
  const choices = descriptor === null ? [] : modeChoices(descriptor, provider, resting);
  const selectedValue = resting ? (chosen ?? "") : (current ?? "");
  const selected = Math.max(
    0,
    choices.findIndex((choice) => choice.value === selectedValue),
  );

  // The chosen row takes the focus once the rows are there.
  const selectedAtOpen = useRef(selected);
  selectedAtOpen.current = selected;
  const listed = open && choices.length > 0;
  useEffect(() => {
    if (!listed) return;
    // The popover is placed (and visible) one frame after it opens.
    const frame = requestAnimationFrame(() => rows.current[selectedAtOpen.current]?.focus());
    return () => cancelAnimationFrame(frame);
  }, [listed]);

  if (!shown) return null;

  const name = current === null ? t("mode.unknown") : modeName(provider, current);
  const reason = switchable
    ? undefined
    : modeReasonText(session.steer.permissionModeReason, provider);
  const accessible = [
    current === null ? name : t("mode.name", { value: name }),
    switchable ? null : t("picker.readOnly"),
  ]
    .filter((part) => part !== null)
    .join(", ");

  async function pick(value: string) {
    setOpen(false);
    trigger.current?.focus();
    if (resting) {
      const mode = value === "" ? null : (value as PermissionMode);
      setChosen(mode);
      onContinueChoice(mode);
      return;
    }
    if (value === current) return;
    setPending(true);
    setAnnounce("");
    onError(null);
    try {
      const done = await switchMode(session.sessionId, value as PermissionMode);
      setApplied(done.permissionMode);
      if (done.permissionMode !== null) {
        setAnnounce(t("mode.name", { value: modeName(provider, done.permissionMode) }));
      }
      onApplied();
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.code : "network";
      onError(t("mode.failed", { code }));
    } finally {
      setPending(false);
    }
  }

  function onKey(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step === 0 || choices.length === 0) return;
    event.preventDefault();
    const at = rows.current.indexOf(event.target as HTMLButtonElement);
    rows.current[(at + step + choices.length) % choices.length]?.focus();
  }

  return (
    <div className="mode-chip" ref={root}>
      <button
        ref={trigger}
        type="button"
        className={`chipbtn mode-chipbtn${switchable ? "" : " ro"}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        aria-label={accessible}
        aria-description={reason}
        aria-busy={pending || undefined}
        title={reason === undefined ? accessible : `${accessible}. ${reason}`}
        disabled={pending}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={onKey}
      >
        {pending ? (
          <span className="spinner" aria-hidden="true" />
        ) : (
          <PermissionModeGlyph mode={current} />
        )}
        <span className="mode-chip-text">{name}</span>
      </button>
      <ChipPopover open={open} onClose={close} anchor={trigger} root={root}>
        <div
          id={popId}
          className="picker-pop"
          role="dialog"
          aria-label={t("mode.title")}
          onKeyDown={onKey}
        >
          <h4>{t("mode.title")}</h4>
          {current !== null && !choices.some((choice) => choice.value === current) && (
            <p className="picker-line">{t("mode.current", { name })}</p>
          )}
          {!switchable ? (
            <p className="picker-line muted">{reason}</p>
          ) : choices.length === 0 ? (
            <p className="picker-line muted" aria-live="polite">
              {launch === null ? t("mode.listLoading") : t("mode.listFailed")}
            </p>
          ) : (
            <>
              <div role="radiogroup" aria-label={t("mode.title")}>
                {choices.map((choice, index) => (
                  // biome-ignore lint/a11y/useSemanticElements: a two-line button row with the radio pattern
                  <button
                    key={choice.value || "settings"}
                    ref={(node) => {
                      rows.current[index] = node;
                    }}
                    type="button"
                    role="radio"
                    aria-checked={choice.value === selectedValue}
                    tabIndex={index === selected ? 0 : -1}
                    className="picker-row"
                    onClick={() => void pick(choice.value)}
                  >
                    <b>{choice.label}</b>
                    {choice.hint && <span>{choice.hint}</span>}
                  </button>
                ))}
              </div>
              <p className="picker-line muted small">
                {resting ? t("chip.continueHint") : t("chip.liveFoot")}
              </p>
            </>
          )}
        </div>
      </ChipPopover>
      <span className="visually-hidden" aria-live="polite">
        {announce}
      </span>
    </div>
  );
}
