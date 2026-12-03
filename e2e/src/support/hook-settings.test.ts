import { describe, expect, it } from "vitest";
import { hookSettings, readEvents, SHIM_PATH, shellQuote } from "./hook-settings.ts";

describe("harness hook settings", () => {
  it("has one command hook per events.json entry pointing at the dev shim and home", () => {
    const settings = hookSettings("/tmp/ah e2e", { allow: ["Read", "Edit"] });
    const events = readEvents();
    expect(Object.keys(settings.hooks)).toEqual(events.map((e) => e.event));
    expect(settings.hooks.PreToolUse).toEqual([
      {
        hooks: [
          {
            type: "command",
            command: `'${SHIM_PATH}' PreToolUse 3 '/tmp/ah e2e'`,
            async: true,
            timeout: 10,
          },
        ],
      },
    ]);
    expect(settings.hooks.PermissionRequest).toEqual([
      {
        hooks: [
          {
            type: "command",
            command: `'${SHIM_PATH}' PermissionRequest 86400 '/tmp/ah e2e'`,
            timeout: 86400,
          },
        ],
      },
    ]);
    expect(settings.permissions).toEqual({ allow: ["Read", "Edit"] });
    expect(hookSettings("/h")).not.toHaveProperty("permissions");
  });

  it("quotes words for sh", () => {
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
  });
});
