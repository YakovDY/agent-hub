/**
 * The history sources of a test hub: Claude's real `history.list` (the plugin's read ops) over a
 * transcript reader of the test's own, as the gateway would call it (tests only).
 */
import { createReadOps, type ReadSide } from "@agent-hub/provider-claude/read-ops";
import type { TranscriptReader } from "@agent-hub/provider-claude/transcript/types";
import type { HistoryPlugins } from "../../src/domain/history.ts";

export function claudeHistory(
  reader: TranscriptReader,
  options: {
    onHistory?: (ok: boolean) => void;
    heldTitle?: (sessionId: string) => string | null;
  } = {},
): HistoryPlugins {
  const ops = createReadOps(
    () =>
      ({
        transcriptReader: reader,
        heldTitle: options.heldTitle ?? (() => null),
        onHistory: options.onHistory ?? (() => {}),
      }) as unknown as ReadSide,
  );
  return {
    first: () => "claude",
    providers: (owner) => (owner === null || owner === undefined ? ["claude"] : []),
    list: (_provider, args) => ops["history.list"](args),
    coreId: (_provider, ownId) => ownId,
    ownId: (_provider, coreId) => coreId,
  };
}
