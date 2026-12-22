/** FB-83 R5: what is known of a command to another computer whose answer was lost. */
import type { ProviderMachine } from "@agent-hub/contract";
import { useEffect } from "react";
import { t } from "../i18n/uk.ts";
import type { OutcomeState } from "../state/outcomes.ts";
import { DropButton } from "./DropButton.tsx";
import { useNow } from "./SessionRow.tsx";

/** After this long without an answer the user may stop waiting. */
export const OUTCOME_DROP_AFTER_MS = 60_000;

export function OutcomeNotice({
  state,
  machine,
  launch = false,
  onDrop,
  text: boxText,
  hasFiles = false,
  onDismiss,
}: {
  /** The box's text; once it is empty, `never` and `unknown` have nothing to be about. */
  text: string;
  /** Files wait with the text: a message of files alone is not an emptied box. */
  hasFiles?: boolean;
  onDismiss: () => void;
  /** Takes the pending mark off; offered in the line's menu once the wait is long. */
  onDrop: () => void;
  state: OutcomeState | null;
  machine: ProviderMachine | null | undefined;
  /** A launch has no conversation yet to look in. */
  launch?: boolean;
}) {
  const now = useNow(5_000);
  const over =
    boxText.trim() === "" && !hasFiles && (state?.phase === "never" || state?.phase === "unknown");
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the emptied box matters
  useEffect(() => {
    if (over) onDismiss();
  }, [over]);
  const long = state?.phase === "unsettled" && now - state.since >= OUTCOME_DROP_AFTER_MS;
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
    <div className="outcome-notice">
      <p className="small" role="status">
        {text}
      </p>
      {long && (
        <DropButton
          items={[{ label: t("outcome.drop"), onClick: onDrop }]}
          menuLabel={t("outcome.actions")}
          placement="up"
        />
      )}
    </div>
  );
}
