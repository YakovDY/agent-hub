import { useState } from "react";
import { pushAlerts, useAlertsNote, useSession } from "../app-state.ts";
import { t } from "../i18n/uk.ts";
import type { AlertsView, PushAlerts } from "../notify/push.ts";
import { Toggle } from "./Toggle.tsx";

/**
 * The "Alerts" switch (E06 AD-74): push alerts to this device, off until turned on. The alert
 * says only that an agent needs attention; the request opens through the hub after the tap.
 */
export function AlertsSwitchView({
  view,
  note,
  busy,
  onToggle,
  onTest,
  level = 3,
  heading = true,
}: {
  level?: 2 | 3;
  /** Show the section heading; false where a card already carries it. */
  heading?: boolean;
  view: AlertsView;
  note: string | null;
  busy: boolean;
  onToggle: (on: boolean) => void;
  onTest: () => void;
}) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <>
      {heading && <Heading>{t("alerts.heading")}</Heading>}
      <Toggle
        className="notify-toggle"
        checked={view.on}
        disabled={!view.supported || busy}
        onChange={onToggle}
        label={t("alerts.toggle")}
      />
      {view.on && (
        <p>
          <button type="button" onClick={onTest} disabled={busy}>
            {t("alerts.sendTest")}
          </button>
        </p>
      )}
      {(note ?? view.note) && <p className="muted small">{note ?? view.note}</p>}
    </>
  );
}

/** The live switch of this device; `alerts` is a test seam. */
export function AlertsSwitch({
  alerts = pushAlerts,
  level,
  heading,
}: {
  alerts?: PushAlerts;
  level?: 2 | 3;
  heading?: boolean;
}) {
  useSession(); // re-render when the core's view of this device changes
  const note = useAlertsNote();
  const [busy, setBusy] = useState(false);

  function run(action: () => Promise<void>) {
    setBusy(true);
    // Called straight from the click handler: the permission request needs the user's click.
    void action().finally(() => setBusy(false));
  }

  return (
    <AlertsSwitchView
      {...(level === undefined ? {} : { level })}
      {...(heading === undefined ? {} : { heading })}
      view={alerts.view()}
      note={note}
      busy={busy}
      onToggle={(on) => run(() => (on ? alerts.turnOn() : alerts.turnOff()))}
      onTest={() => run(() => alerts.sendTest())}
    />
  );
}
