import { isAccountAlert, SessionAlert } from "@agent-hub/contract";
import { t } from "../i18n/uk.ts";
import { LEGACY_PROVIDER, providerText, type WebProvider } from "../providers/capabilities.ts";

/** FB-95: what an account alert says and what to do, from the provider's words else generic ones. */
export interface AccountAlertWords {
  title: string;
  hint: string;
}

/** The words of an account alert (`signed_out`, `account_problem`); null for any other alert. */
export function accountAlertWords(
  alert: string | null | undefined,
  provider: WebProvider = LEGACY_PROVIDER,
): AccountAlertWords | null {
  if (!isAccountAlert(alert)) return null;
  if (alert === SessionAlert.signedOut) {
    return {
      title: providerText(provider, "alert.signed_out") ?? t("alert.signedOut"),
      hint: providerText(provider, "alert.signed_out.hint") ?? t("alert.signedOut.hint"),
    };
  }
  return {
    title: providerText(provider, "alert.account_problem") ?? t("alert.accountProblem"),
    hint: providerText(provider, "alert.account_problem.hint") ?? t("alert.accountProblem.hint"),
  };
}

/** The launch form's warning for a candidate's `warningCode` (never blocks the launch). */
export function launchWarningText(code: string, provider: WebProvider): string {
  if (code === "signed_out") {
    return providerText(provider, "launch.warning.signed_out") ?? t("launch.warning.signedOut");
  }
  return t("launch.warning.unknown", { code });
}

/** What the folder-trust question explains: the provider's words, else a generic text. */
export function trustExplainText(provider: WebProvider): string {
  return providerText(provider, "launch.trust.explain") ?? t("launch.trust.explain");
}

/** The sessions list's account line (desktop and phone): short text that wraps, not a button. */
export function AccountAlertLine({
  alert,
  provider = LEGACY_PROVIDER,
}: {
  alert: string | null | undefined;
  provider?: WebProvider;
}) {
  const words = accountAlertWords(alert, provider);
  if (words === null) return null;
  return (
    <span className="account-alert-line" data-alert={alert}>
      <strong>{words.title}.</strong> {words.hint}
    </span>
  );
}

/** The chat banner of a session with an account alert, above the composer. */
export function AccountAlertBanner({
  alert,
  provider = LEGACY_PROVIDER,
}: {
  alert: string | null | undefined;
  provider?: WebProvider;
}) {
  const words = accountAlertWords(alert, provider);
  if (words === null) return null;
  return (
    <p className="session-warning account-alert-banner" role="alert" data-alert={alert}>
      <strong>{words.title}.</strong> {words.hint}
    </p>
  );
}
