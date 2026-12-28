import { t } from "../i18n/uk.ts";

/**
 * FB-124: grey placeholders in the shape of messages, at the bottom of the chat where the newest
 * ones appear. The styles show them only after 200 ms, so a chat that opens at once does not
 * flash; the word is there for screen readers from the start.
 */
export function ConversationSkeleton() {
  return (
    <div role="status">
      <span className="visually-hidden">{t("common.loading")}</span>
      <div className="conversation-skeleton" aria-hidden="true">
        <div className="skeleton-message">
          <span className="bar bar-head" />
          <span className="bar bar-long" />
          <span className="bar bar-medium" />
        </div>
        <div className="skeleton-message skeleton-user">
          <span className="bar bar-medium" />
        </div>
        <div className="skeleton-message">
          <span className="bar bar-head" />
          <span className="bar bar-long" />
          <span className="bar bar-long" />
          <span className="bar bar-short" />
        </div>
      </div>
    </div>
  );
}
