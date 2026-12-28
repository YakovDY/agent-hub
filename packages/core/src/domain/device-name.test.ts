import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanDeviceName, DeviceName } from "./device-name.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ah-name-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("DeviceName (FB-126)", () => {
  it("takes 1 to 64 characters after trimming, without control characters", () => {
    expect(cleanDeviceName("  Study ")).toBe("Study");
    for (const bad of ["", "  ", "a".repeat(65), "a\nb", 5])
      expect(cleanDeviceName(bad)).toBeNull();
  });

  it("writes config.json, keeps the other keys, and empty means the system's name", () => {
    const path = join(dir, "config.json");
    writeFileSync(path, JSON.stringify({ apiPort: 1 }));
    const name = new DeviceName(path, undefined, "host");
    expect(name.current()).toEqual({ deviceName: "host", deviceNameCustom: false });
    name.set("Study");
    expect(name.current()).toEqual({ deviceName: "Study", deviceNameCustom: true });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ apiPort: 1, deviceName: "Study" });
    name.set("");
    expect(name.current()).toEqual({ deviceName: "host", deviceNameCustom: false });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ apiPort: 1 });
  });
});
