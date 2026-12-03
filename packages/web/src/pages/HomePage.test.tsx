/** FB-13: "Remove all asleep" in the sidebar groups. */
import type { Session } from "@agent-hub/contract";
import { describe, expect, it, vi } from "vitest";
import { hasAsleep, removeAllAsleep } from "./HomePage.tsx";

function s(extra: Partial<Session>): Session {
  return { state: "asleep", live: false, ...extra } as Session;
}

describe("remove all asleep", () => {
  it("is offered only when the group has a not-live asleep or ended session", () => {
    expect(hasAsleep([])).toBe(false);
    expect(hasAsleep([s({ state: "idle", live: true }), s({ state: "working", live: true })])).toBe(
      false,
    );
    expect(hasAsleep([s({ state: "idle", live: true }), s({ state: "asleep" })])).toBe(true);
    expect(hasAsleep([s({ state: "ended" })])).toBe(true);
  });

  it("sends nothing when the confirm is cancelled", async () => {
    const send = vi.fn(async () => 1);
    expect(await removeAllAsleep("Shop", "prj_A", () => false, send)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("names the project and sends the command when confirmed", async () => {
    const send = vi.fn(async () => 1);
    const confirm = vi.fn((_message: string) => true);
    expect(await removeAllAsleep("Shop", "prj_A", confirm, send)).toBe(true);
    expect(confirm.mock.calls[0]?.[0]).toContain("Shop");
    expect(send).toHaveBeenCalledWith("prj_A");
  });
});
