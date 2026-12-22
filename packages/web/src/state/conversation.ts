/**
 * One open conversation: the store lives in `@agent-hub/client`, which keeps a failed read as an
 * error value. Here it becomes the Ukrainian words the page shows.
 */
import type { ConversationState as BaseState } from "@agent-hub/client";
import {
  type ConversationDeps as BaseDeps,
  ConversationStore as BaseStore,
} from "@agent-hub/client/internal";
import { t } from "../i18n/uk.ts";

export type { ConversationPhase } from "@agent-hub/client";
export {
  appendNew,
  type ConversationSocket,
  JUMP_PAGE_LIMIT,
  type LoadUntilResult,
} from "@agent-hub/client/internal";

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
