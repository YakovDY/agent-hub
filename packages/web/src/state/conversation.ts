/**
 * One open conversation: the store lives in `@agent-hub/client`, which keeps a failed read as an
 * error value. Here it becomes the Ukrainian words the page shows.
 */
import {
  type ConversationDeps as BaseDeps,
  type ConversationState as BaseState,
  ConversationStore as BaseStore,
} from "@agent-hub/client";
import { t } from "../i18n/uk.ts";

export {
  appendNew,
  type ConversationPhase,
  type ConversationSocket,
  JUMP_PAGE_LIMIT,
  type LoadUntilResult,
} from "@agent-hub/client";

export type ConversationState = BaseState<string>;
export type ConversationDeps = BaseDeps<string>;

export class ConversationStore extends BaseStore<string> {
  constructor(deps: ConversationDeps) {
    super({
      ...deps,
      describeError: (error) => deps.describeError?.(error) ?? t("conversation.readFailed"),
    });
  }
}
