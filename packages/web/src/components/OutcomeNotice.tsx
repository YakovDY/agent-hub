/** FB-83 R5: what is known of a command to another computer whose answer was lost. */
import type { ProviderMachine } from "@agent-hub/contract";
import { t } from "../i18n/uk.ts";
import type { OutcomeState } from "../state/outcomes.ts";

export function OutcomeNotice({
  state,
  machine,
  launch = false,
}: {
  state: OutcomeState | null;
  machine: ProviderMachine | null | undefined;
  /** A launch has no conversation yet to look in. */
  launch?: boolean;
}) {
  const text =
    state?.phase === "unsettled"
      ? t("outcome.unsettled", { name: machine?.label || t("machines.unnamed") })
      : state?.phase === "never"
        ? t("outcome.never")
        : state?.phase === "unknown"
          ? t(launch ? "outcome.unknownLaunch" : "outcome.unknown")
          : null;
  if (text === null) return null;
  return (
    <p className="small outcome-notice" role="status">
      {text}
    </p>
  );
}
