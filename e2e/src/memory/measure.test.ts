import { describe, expect, it } from "vitest";
import {
  breakdown,
  checkLimits,
  descendants,
  formatTable,
  kindOf,
  type Limits,
  type Measurement,
  parseFootprint,
  parseLimits,
  parsePs,
} from "./measure.ts";

const PS = `
  100     1 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --app=http://x
  101   100 /Applications/Google Chrome.app/.../Google Chrome Helper (GPU) --type=gpu-process
  102   100 /Applications/Google Chrome.app/.../Google Chrome Helper --type=utility --utility-sub-type=network.mojom.NetworkService
  103   100 /Applications/Google Chrome.app/.../Google Chrome Helper (Renderer) --type=renderer
  104   103 /bin/odd child
  200     1 /usr/bin/other
  not a row
`;

describe("parsePs and descendants", () => {
  it("reads rows and skips malformed lines", () => {
    const rows = parsePs(PS);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toMatchObject({ pid: 100, ppid: 1 });
    expect(rows[0]?.args).toContain("--app=");
  });

  it("collects the root and everything below it, nothing else", () => {
    const pids = descendants(parsePs(PS), 100).map((r) => r.pid);
    expect(pids).toEqual([100, 101, 102, 103, 104]);
  });

  it("is empty for a root that is gone", () => {
    expect(descendants(parsePs(PS), 999)).toEqual([]);
  });
});

describe("parseFootprint", () => {
  const OUT = `zsh [1]: 64-bit    Footprint: 2015712 B (16384 bytes per page)\nAuxiliary data:\n    phys_footprint: 2,015,712 B\n    phys_footprint_peak: 2048480 B\n`;
  it("reads phys_footprint, not the peak", () => {
    expect(parseFootprint(OUT)).toBe(2015712);
    expect(parseFootprint("phys_footprint: 7 B")).toBe(7);
  });
  it("is null without the line", () => {
    expect(parseFootprint("no such process")).toBeNull();
  });
});

describe("kindOf and breakdown", () => {
  it("names Chromium processes", () => {
    const kinds = parsePs(PS).map((r) => kindOf(r.args));
    expect(kinds.slice(0, 4)).toEqual(["browser", "gpu", "network", "renderer"]);
    expect(kindOf("x --type=utility --utility-sub-type=storage.mojom.StorageService")).toBe(
      "storage",
    );
    expect(kindOf("x --type=crashpad-handler")).toBe("other");
  });

  it("sums bytes to MB in total and per kind", () => {
    const b = breakdown([
      { pid: 1, kind: "browser", bytes: 67_400_000 },
      { pid: 2, kind: "gpu", bytes: 252_600_000 },
      { pid: 3, kind: "renderer", bytes: 100_000_000 },
      { pid: 4, kind: "renderer", bytes: 65_000_000 },
    ]);
    expect(b).toMatchObject({ totalMb: 485, processes: 4 });
    expect(b.byKindMb).toMatchObject({ browser: 67.4, gpu: 252.6, renderer: 165, other: 0 });
  });
});

const LIMITS: Limits = {
  meadowOnMb: { typical: 500 },
  meadowOffMb: { typical: 250 },
  meadowShareMb: { typical: 300 },
};
const kinds = { browser: 0, renderer: 0, gpu: 0, network: 0, storage: 0, other: 0 };
const m = (meadow: "on" | "off", totalMb: number, scenario = "typical"): Measurement => ({
  scenario,
  meadow,
  totalMb,
  byKindMb: kinds,
});

describe("checkLimits", () => {
  it("passes at and under the limits", () => {
    expect(checkLimits([m("on", 500), m("off", 250)], LIMITS)).toEqual([]);
  });

  it("reports each exceeded limit, including the meadow's share", () => {
    const v = checkLimits([m("on", 560), m("off", 200)], LIMITS);
    expect(v.map((x) => x.what)).toEqual(["meadow on, total", "meadow share (on - off)"]);
    expect(v[1]).toMatchObject({ measuredMb: 360, limitMb: 300 });
  });

  it("fails when nothing was measured", () => {
    expect(checkLimits([], LIMITS)).toHaveLength(1);
  });

  it("fails a scenario that has no limits or only one side measured", () => {
    expect(checkLimits([m("on", 100, "new"), m("off", 50, "new")], LIMITS)).not.toEqual([]);
    expect(checkLimits([m("on", 400)], LIMITS).map((x) => x.what)).toEqual([
      "meadow on and off must both be measured",
    ]);
  });
});

describe("parseLimits", () => {
  it("reads the three tables", () => {
    expect(parseLimits(JSON.stringify({ ...LIMITS, note: "x" }))).toEqual(LIMITS);
  });
  it("rejects a missing table or a non-positive limit", () => {
    expect(() => parseLimits(JSON.stringify({ meadowOnMb: {} }))).toThrow(/meadowOffMb/);
    expect(() => parseLimits(JSON.stringify({ ...LIMITS, meadowOnMb: { typical: 0 } }))).toThrow(
      /positive/,
    );
  });
});

describe("formatTable", () => {
  it("prints one row per measurement with its limit", () => {
    const text = formatTable([m("on", 485.2), m("off", 163)], LIMITS);
    const lines = text.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("total MB");
    expect(lines[1]).toContain("485.2");
    expect(lines[1]).toContain("500");
    expect(lines[2]).toContain("250");
  });
});
