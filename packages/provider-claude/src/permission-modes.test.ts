/** FB-110: the last mode of each session survives in the plugin's storage, the newest 200. */
import { describe, expect, it } from "vitest";
import { PERMISSION_MODES_KEY, PermissionModes } from "./permission-modes.ts";
import { memoryStorage } from "./storage.ts";

describe("PermissionModes", () => {
  it("keeps a mode across a restart and forgets it on null", () => {
    const storage = memoryStorage();
    const modes = new PermissionModes(storage);
    modes.set("s1", "plan");
    expect(new PermissionModes(storage).get("s1")).toBe("plan");
    modes.set("s1", null);
    expect(new PermissionModes(storage).get("s1")).toBeNull();
  });

  it("keeps only the newest 200 sessions and skips damaged entries", () => {
    const storage = memoryStorage({
      [PERMISSION_MODES_KEY]: [["ok", "auto"], ["bad", 1], "x", ["long", "a".repeat(65)]],
    });
    const modes = new PermissionModes(storage);
    expect([modes.get("ok"), modes.get("bad"), modes.get("long")]).toEqual(["auto", null, null]);
    for (let i = 0; i < 200; i += 1) modes.set(`s${i}`, "plan");
    expect(modes.get("ok")).toBeNull();
    expect(modes.get("s0")).toBe("plan");
  });
});
