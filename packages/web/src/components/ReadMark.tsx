/** FB-128: whether the agent has read a message sent from the hub, at the end of its head. */
import { memo } from "react";
import { type PlainKey, t } from "../i18n/uk.ts";
import { IconTip } from "./IconTip.tsx";
import { moveAmong } from "./ItemTime.tsx";

export type ReadState = "waiting" | "unseen" | "read";

export const READ_LABEL = {
  waiting: "conversation.pending.waiting",
  unseen: "conversation.pending.unseen",
  read: "conversation.read",
} as const satisfies Record<ReadState, PlainKey>;

const ICONS = {
  waiting: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  unseen: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v6M12 16.6v.1" />
    </>
  ),
  read: <path d="M4.5 12.5l5 5L19.5 7" />,
} as const;

export const ReadMark = memo(function ReadMark({
  state,
  latest = false,
  pop = false,
  tabStop = false,
}: {
  state: ReadState;
  /** The newest read message: its tick is the bright one. */
  latest?: boolean;
  /** It turned read while on screen. */
  pop?: boolean;
  tabStop?: boolean;
}) {
  const old = state === "read" && !latest;
  const classes = [
    "read-mark",
    `read-mark-${state}`,
    old ? "read-mark-old" : "",
    pop ? "read-mark-pop" : "",
  ];
  return (
    <IconTip
      label={t(READ_LABEL[state])}
      className={classes.filter(Boolean).join(" ")}
      tabStop={tabStop}
      onKeyDown={(event) => moveAmong(event, ".read-mark", ".conversation-scroll, ol.conversation")}
    >
      <svg
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth={state === "read" && !old ? 3 : 2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {ICONS[state]}
      </svg>
    </IconTip>
  );
});
