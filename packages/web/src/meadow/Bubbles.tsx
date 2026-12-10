import {
  askFailureText,
  askReasonText,
  steerFailureText,
  steerReasonText,
} from "../command-text.ts";
import { titleLabel } from "../components/SessionRow.tsx";
import { t } from "../i18n/uk.ts";
import { continueFailureText } from "../pages/continueFailure.ts";
import type { BubbleView } from "./model/prompt.ts";

/** A bubble and where it goes over the canvas (CSS px of the field, the point above the head). */
export interface PlacedBubble {
  view: BubbleView;
  x: number;
  y: number;
}

/** The words of a bubble; the agent's title is shown as written, every other string is `t()`. */
export function bubbleText(view: BubbleView): string {
  switch (view.kind) {
    case "pending":
      return view.command === "continue"
        ? t("meadow.bubble.wake", { title: titleLabel(view.title, view.target.sessionId) })
        : t("meadow.bubble.ask");
    case "sending":
      return view.command === "continue" ? t("meadow.bubble.waking") : t("meadow.bubble.sending");
    case "asked":
      return t("meadow.bubble.asked");
    case "changed":
      return t("meadow.bubble.changed");
    case "cooldown":
      return t("meadow.bubble.cooldown", { seconds: view.secondsLeft });
    case "refused": {
      const reason = view.reason;
      if (reason?.kind === "phpstorm") return t("meadow.bubble.phpstorm");
      if (reason?.kind === "ask") return askReasonText(reason.code);
      return steerReasonText(reason?.code ?? null) ?? t("errors.steer.cannot");
    }
    case "failed":
      return view.command === "continue"
        ? continueFailureText(view.error)
        : view.command === "ask"
          ? askFailureText(view.error)
          : steerFailureText(view.error);
  }
}

/**
 * The bubbles over the meadow (AD-92, AD-97): DOM elements in a polite live region, so a screen
 * reader hears each one. A pending send shows a shrinking 3 s bar and a "Cancel" button that keeps
 * focus where it was (a press does not take it) and is reachable by Tab.
 */
export function Bubbles(props: {
  bubbles: readonly PlacedBubble[];
  onCancel: (key: string) => void;
}) {
  return (
    <div className="meadow-bubbles" aria-live="polite" role="status">
      {props.bubbles.map(({ view, x, y }) => (
        <div key={view.key} className="meadow-bubble" style={{ left: x, top: y }}>
          <div className="meadow-bubble-row">
            <span>{bubbleText(view)}</span>
            {view.kind === "pending" ? (
              <button
                type="button"
                className="meadow-bubble-cancel"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => props.onCancel(view.key)}
              >
                {t("meadow.bubble.cancel")}
              </button>
            ) : null}
          </div>
          {view.kind === "pending" ? <div className="meadow-bubble-bar" /> : null}
        </div>
      ))}
    </div>
  );
}
