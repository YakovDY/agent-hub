import { useEffect, useId, useRef, useState } from "react";
import { useRoster } from "../app-state.ts";
import { t } from "../i18n/uk.ts";
import { updatesStore, useUpdates } from "../state/updates.ts";
import { SettingsCard } from "./SettingsCard.tsx";
import { Toggle } from "./Toggle.tsx";
import {
  ASK_START,
  type AskState,
  acceptAsk,
  coreDemandedConsent,
  declineAsk,
  pressAction,
} from "./update-ask.ts";
import { type UpdateView, updateErrorText, updateView } from "./update-model.ts";

/**
 * A question that takes the main button's place (the pattern of the launch form's folder trust):
 * a labelled group that takes focus when it appears; Escape means "Не зараз".
 */
export function UpdateAsk({
  title,
  explain,
  plan,
  accept,
  decline,
  onAccept,
  onDecline,
}: {
  title: string;
  explain: string;
  /** Text in a scrolling block (what is written outside the hub). */
  plan?: { label: string; text: string } | undefined;
  accept: string;
  decline: string;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    box.current?.focus();
  }, []);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group that takes focus, not a fieldset
    <div
      className="update-ask"
      role="group"
      aria-labelledby={`${id}-t`}
      aria-describedby={`${id}-d`}
      tabIndex={-1}
      ref={box}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onDecline();
        }
      }}
    >
      <h4 id={`${id}-t`}>{title}</h4>
      <p id={`${id}-d`}>{explain}</p>
      {plan !== undefined && (
        <>
          <span className="muted small">{plan.label}</span>
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling block must be reachable by keyboard */}
          <pre className="update-plan" tabIndex={0}>
            {plan.text}
          </pre>
        </>
      )}
      <div className="update-ask-actions">
        <button type="button" className="btn-ghost" onClick={onDecline}>
          {decline}
        </button>
        <button type="button" className="btn-primary" onClick={onAccept}>
          {accept}
        </button>
      </div>
    </div>
  );
}

export interface UpdatesCardViewProps {
  /** The version this core runs; null when unknown. */
  version: string | null;
  view: UpdateView | null;
  busy: boolean;
  /** The core's refusal code or `network`; null when none. */
  error: string | null;
  settingsAsking: boolean;
  rollbackAsking: boolean;
  onCheck: () => void;
  onAutoInstall: (on: boolean) => void;
  onInstall: () => void;
  onAcceptSettings: () => void;
  onDeclineSettings: () => void;
  onRollback: () => void;
  onAcceptRollback: () => void;
  onDeclineRollback: () => void;
}

/** The card's markup for a state: one status line, at most one main button, notes as text. */
export function UpdatesCardView(props: UpdatesCardViewProps) {
  const { view, busy } = props;
  const install = view?.button?.kind === "install" ? view.button : null;
  const settingsQuestion = props.settingsAsking && install !== null && view?.settingsPlan != null;
  const rollbackQuestion = props.rollbackAsking && view?.rollback != null;
  return (
    <SettingsCard
      title={t("updates.heading")}
      foot={
        view?.rollback != null && !rollbackQuestion ? (
          <button type="button" className="update-rollback" onClick={props.onRollback}>
            {t("updates.rollback", { version: view.rollback.version })}
          </button>
        ) : undefined
      }
    >
      {props.version !== null && (
        <p className="muted small update-version">
          {t("updates.version", { version: props.version })}
        </p>
      )}
      {view === null ? (
        <p className="muted">{t("common.loading")}</p>
      ) : (
        <>
          {view.line !== "" && (
            <p className="update-line" data-tone={view.tone} role="status">
              {view.line}
            </p>
          )}
          {view.checkDevices !== null && (
            <p className="update-line" data-tone="warn" role="alert">
              {view.checkDevices}
            </p>
          )}
          {view.lastCheck !== null && <p className="muted small">{view.lastCheck}</p>}
          {view.installed !== null && <p className="muted small">{view.installed}</p>}
          {view.notes !== null && (
            <details className="update-notes-box">
              <summary>{t("updates.notes", { version: view.notes.version })}</summary>
              {/* Text only: the notes are never markup. */}
              <pre className="update-notes">{view.notes.text}</pre>
            </details>
          )}
        </>
      )}
      {props.error !== null && (
        <p className="error" role="alert">
          {updateErrorText(props.error)}
        </p>
      )}
      {settingsQuestion && view?.settingsPlan != null ? (
        <UpdateAsk
          title={t("updates.settings.title")}
          explain={t("updates.settings.explain")}
          plan={{
            label: t("updates.settings.plan"),
            text: view.settingsPlan.plan ?? t("updates.settings.noPlan"),
          }}
          accept={t("updates.settings.accept")}
          decline={t("updates.settings.decline")}
          onAccept={props.onAcceptSettings}
          onDecline={props.onDeclineSettings}
        />
      ) : rollbackQuestion && view?.rollback != null ? (
        <UpdateAsk
          title={t("updates.rollback.title", { version: view.rollback.version })}
          explain={[
            t(view.rollback.losesData ? "updates.rollback.loses" : "updates.rollback.keeps"),
            ...(view.rollback.settingsChanged ? [t("updates.rollback.settings")] : []),
          ].join(" ")}
          accept={t("updates.rollback.accept")}
          decline={t("updates.rollback.decline")}
          onAccept={props.onAcceptRollback}
          onDecline={props.onDeclineRollback}
        />
      ) : (
        view?.button != null && (
          <div className="update-actions">
            <button
              type="button"
              className={view.button.kind === "install" ? "btn-primary" : undefined}
              disabled={busy}
              onClick={view.button.kind === "install" ? props.onInstall : props.onCheck}
            >
              {busy
                ? t("updates.working")
                : view.button.kind === "install"
                  ? t("updates.install", { version: view.button.version })
                  : t("updates.check")}
            </button>
          </div>
        )
      )}
      {view?.auto != null && (
        <div className="update-auto">
          <Toggle
            checked={view.auto.on}
            disabled={busy}
            onChange={props.onAutoInstall}
            label={t("updates.auto")}
          />
          <p className="muted small">{t("updates.auto.hint")}</p>
        </div>
      )}
    </SettingsCard>
  );
}

/** The "Оновлення" card of the desktop and the phone settings, wired to the updates store. */
export function UpdatesCard() {
  const state = useUpdates();
  const { coreVersion } = useRoster();
  const view = updateView(state);
  const [settingsAsk, setSettingsAsk] = useState<AskState>(ASK_START);
  const [rollbackAsk, setRollbackAsk] = useState<AskState>(ASK_START);

  // The core refused for consent although the card did not ask: ask now.
  useEffect(() => {
    if (state.consentDemanded) setSettingsAsk(coreDemandedConsent);
    if (state.dataLossDemanded) setRollbackAsk(coreDemandedConsent);
  }, [state.consentDemanded, state.dataLossDemanded]);

  const offer = view?.button?.kind === "install" ? view.button : null;
  const rollback = view?.rollback ?? null;

  return (
    <UpdatesCardView
      version={state.status?.version ?? coreVersion ?? null}
      view={view}
      busy={state.busy}
      error={state.error}
      settingsAsking={settingsAsk.asking}
      rollbackAsking={rollbackAsk.asking}
      onCheck={() => void updatesStore.check()}
      onAutoInstall={(on) => void updatesStore.configure(on)}
      onInstall={() => {
        if (offer === null) return;
        const step = pressAction(settingsAsk, view?.settingsPlan != null);
        setSettingsAsk(step.state);
        if (step.send) void updatesStore.install(offer.version, false);
      }}
      onAcceptSettings={() => {
        if (offer === null) return;
        setSettingsAsk(acceptAsk().state);
        void updatesStore.install(offer.version, true);
      }}
      onDeclineSettings={() => {
        setSettingsAsk(declineAsk().state);
        updatesStore.clearDemands();
      }}
      onRollback={() => setRollbackAsk(pressAction(rollbackAsk, true).state)}
      onAcceptRollback={() => {
        if (rollback === null) return;
        setRollbackAsk(acceptAsk().state);
        void updatesStore.rollback(rollback.version, rollback.losesData, rollback.settingsChanged);
      }}
      onDeclineRollback={() => {
        setRollbackAsk(declineAsk().state);
        updatesStore.clearDemands();
      }}
    />
  );
}
