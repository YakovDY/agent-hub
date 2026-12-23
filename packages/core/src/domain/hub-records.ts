/**
 * FB-94: the `hub` argument of `conversation.page` and `conversation.outline`: what only the hub
 * knows about one session. The provider that reads the transcript marks the items with it (sent
 * from the hub, where a question was answered, expired files). Hashes and ids only, never text.
 */
import { existsSync } from "node:fs";
import { toTime } from "@agent-hub/contract";
import type { HubRecords } from "@agent-hub/contract/provider/v2";
import { answeredToolUses } from "../store/attention.ts";
import type { Db } from "../store/db.ts";
import { listSessionUploads } from "../store/uploads.ts";
import type { AnswerLedger } from "./metrics/answers.ts";
import type { UploadService } from "./uploads.ts";

export interface HubRecordSources {
  db: Db;
  answers: Pick<AnswerLedger, "hubUuids" | "hubHashes">;
  uploads: Pick<UploadService, "pathOf">;
  /** A lookup failed: the read goes on without the records. */
  onError?: (error: unknown) => void;
}

export function hubRecords(sources: HubRecordSources, sessionId: string): HubRecords | undefined {
  try {
    const answers: HubRecords["answers"] = {};
    for (const { toolUseId, state } of answeredToolUses(sources.db, sessionId)) {
      answers[toolUseId] = state === "answered_in_hub" ? "hub" : "elsewhere";
    }
    const uploads: HubRecords["uploads"] = {};
    for (const row of listSessionUploads(sources.db, sessionId)) {
      uploads[row.id] = {
        kind: row.kind,
        bytes: row.bytes,
        expiresAt: toTime(row.expiresAt),
        gone: row.deletedAt !== null || !existsSync(sources.uploads.pathOf(row)),
      };
    }
    return {
      messages: {
        hashes: [...sources.answers.hubHashes(sessionId)],
        ids: [...sources.answers.hubUuids(sessionId)],
      },
      answers,
      uploads,
    };
  } catch (error) {
    sources.onError?.(error);
    return undefined;
  }
}
