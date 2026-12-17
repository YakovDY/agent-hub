import { describe, expect, it } from "vitest";
import { hookForm } from "../src/install/hook-form.ts";

describe("hookForm (FB-82 X2)", () => {
  const nodePath = "C:\\node\\node.exe";
  it("is the POSIX shim on darwin, linux and anything but win32", () => {
    for (const platform of ["darwin", "linux", "freebsd"]) {
      expect(hookForm({ platform, nodePath })).toEqual({ kind: "posix" });
    }
  });
  it("is the Node shim in exec form on win32", () => {
    expect(hookForm({ platform: "win32", nodePath })).toEqual({ kind: "node", nodePath });
  });
});
