/** FB-120: the sent messages the agent has not read yet, under the conversation (desktop and /m/). */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { t } from "../i18n/uk.ts";
import {
  checkPending,
  PENDING_QUIET_MS,
  type PendingMessage,
  pendingMessages,
  shownPending,
} from "../state/pending-messages.ts";
import { Markdown } from "./Markdown.tsx";

export function usePendingMessages({
  sessionId,
  items,
  hasOlder,
  ready,
  quiet,
  read,
  reload,
}: {
  /** Null: a view that sends nothing (a subagent trace). */
  sessionId: string | null;
  items: ReadonlyArray<{ itemId: string }>;
  hasOlder: boolean;
  /** The newest page is loaded: before it nothing is drawn. */
  ready: boolean;
  /** No turn is running. */
  quiet: boolean;
  /** A read of the newest page that leaves the view as it is. */
  read: () => Promise<{ items: ReadonlyArray<{ itemId: string }> }>;
  reload: () => unknown;
}): readonly PendingMessage[] {
  const snapshot = () => pendingMessages.list(sessionId ?? "");
  const messages = useSyncExternalStore(pendingMessages.subscribe, snapshot, snapshot);
  useEffect(() => {
    if (ready && sessionId !== null && messages.length > 0) {
      pendingMessages.settle(sessionId, items, hasOlder);
    }
  }, [ready, sessionId, messages, items, hasOlder]);
  const calls = useRef({ read, reload });
  calls.current = { read, reload };
  // The ids still waiting: a new one starts the quiet time again.
  const waiting = messages
    .filter((m) => m.phase !== "unseen")
    .map((m) => m.agentMessageId)
    .join("\n");
  useEffect(() => {
    if (!ready || !quiet || sessionId === null || waiting === "") return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void checkPending(
        pendingMessages,
        sessionId,
        waiting.split("\n"),
        () => calls.current.read(),
        () => calls.current.reload(),
        () => cancelled,
      );
    }, PENDING_QUIET_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [ready, quiet, sessionId, waiting]);
  return ready ? shownPending(messages, items) : [];
}

function ClockIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

/** Its own list: no `data-item-id` and no `data-kind` of a message, so no jump counts it. */
export function PendingList({ messages }: { messages: readonly PendingMessage[] }) {
  if (messages.length === 0) return null;
  return (
    <ol className="conversation conversation-pending" aria-label={t("conversation.pending.label")}>
      {messages.map((message) => (
        <li key={message.agentMessageId} data-kind="pending">
          <div className={`item item-user item-pending item-pending-${message.phase}`}>
            <div className="item-head">
              <strong>{t("conversation.user.hub")}</strong>
            </div>
            {message.text !== "" && <Markdown text={message.text} breaks highlight={null} />}
            {message.files.length > 0 && (
              <ul className="attachments" aria-label={t("attachments.label")}>
                {message.files.map((name, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: two files may share a name
                  <li key={index} className="attachment">
                    <span className="chip attachment-chip">
                      <span className="attachment-name">{name}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="pending-mark" role="status">
              {message.phase === "waiting" && <ClockIcon />}
              {message.phase === "waiting"
                ? t("conversation.pending.waiting")
                : t("conversation.pending.unseen")}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}
