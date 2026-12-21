import { t } from "../i18n/uk.ts";
import { updateReady, useUpdates } from "../state/updates.ts";

/** A quiet sign at the settings link that an update is ready (the unseen-dot style); else nothing. */
export function SettingsDot() {
  if (!updateReady(useUpdates())) return null;
  return (
    <span
      className="unseen-dot update-dot"
      role="img"
      title={t("updates.readyDot")}
      aria-label={t("updates.readyDot")}
    />
  );
}
