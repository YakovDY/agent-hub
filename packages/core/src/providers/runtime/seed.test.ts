import { StoredOwnSession } from "@agent-hub/contract/provider/v2";
import { describe, expect, it } from "vitest";
import type { SessionRecord } from "../../store/sessions.ts";
import { storedOwnSession } from "./seed.ts";

describe("storedOwnSession", () => {
  it("carries the removal time and the stored activity, and passes the contract schema", () => {
    const record: SessionRecord = {
      sessionId: "s1",
      provider: "claude",
      projectId: "prj_A",
      cwd: "/w/a",
      relativeCwd: "",
      title: null,
      hubTitle: null,
      origin: "cli",
      kind: null,
      state: "asleep",
      stateSince: 1_000,
      waitingFor: null,
      activityKind: "idle",
      activitySince: 2_000,
      currentTool: "Bash",
      live: false,
      pid: null,
      backgroundId: null,
      backgroundState: null,
      holder: "none",
      endReason: null,
      removedAt: 3_000,
      firstSeenAt: 500,
      startedAt: null,
      lastActivityAt: 1_000,
      lastHookAt: null,
      alert: null,
      alertAt: null,
      lastTurnEndAt: null,
      seenTurnEndAt: null,
      prompted: true,
      warning: null,
      updatedAt: 1_000,
    };
    const stored = storedOwnSession(record, "s1");
    expect(stored.removedAt).toBe(new Date(3_000).toISOString());
    expect(stored.activityKind).toBe("idle");
    expect(stored.activitySince).toBe(new Date(2_000).toISOString());
    expect(stored.currentTool).toBe("Bash");
    expect(stored.projectId).toBe("prj_A");
    expect(stored.relativeCwd).toBe("");
    expect(stored.warning).toBeNull();
    expect(StoredOwnSession.safeParse(stored).success).toBe(true);
    expect(storedOwnSession({ ...record, removedAt: null }, "s1").removedAt).toBeNull();
  });
});
