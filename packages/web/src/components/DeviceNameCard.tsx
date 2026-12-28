import { type FormEvent, useState } from "react";
import { configureHub } from "../api/hub.ts";
import { useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { t } from "../i18n/uk.ts";
import { SettingsCard } from "./SettingsCard.tsx";

/** FB-126: "Ім'я пристрою" of the hub that is open. Nothing is shown for an older core. */
export function DeviceNameCard() {
  const { deviceName, deviceNameCustom } = useRoster();
  const custom = deviceNameCustom ? (deviceName ?? "") : "";
  const [draft, setDraft] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  if (deviceName === null) return null;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (draft === null) return;
    setFailed(false);
    try {
      await session.authed((token) => configureHub(token, draft.trim()));
      setDraft(null);
    } catch {
      setFailed(true);
    }
  }

  return (
    <SettingsCard title={t("settings.deviceName")}>
      <form className="inline" onSubmit={save}>
        <input
          name="device-name"
          aria-label={t("settings.deviceName")}
          value={draft ?? custom}
          placeholder={deviceNameCustom ? "" : deviceName}
          maxLength={64}
          autoComplete="off"
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" disabled={draft === null || draft.trim() === custom}>
          {t("settings.deviceName.save")}
        </button>
      </form>
      <p className="muted small">{t("settings.deviceName.hint")}</p>
      {failed && (
        <p className="error small" role="alert">
          {t("settings.deviceName.failed")}
        </p>
      )}
    </SettingsCard>
  );
}
