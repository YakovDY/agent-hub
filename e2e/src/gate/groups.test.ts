import { describe, expect, it } from "vitest";
import { GATE_GROUPS, parseOnly } from "./groups.ts";

describe("parseOnly", () => {
  it("runs every group by default", () => {
    expect(parseOnly([], {})).toEqual([...GATE_GROUPS]);
  });

  it("keeps gate order and ignores case and spaces", () => {
    expect(parseOnly(["--only", "e04, E01"], {})).toEqual(["E01", "E04"]);
  });

  it("reads the environment when the flag is absent", () => {
    expect(parseOnly([], { AGENT_HUB_E2E_ONLY: "E06" })).toEqual(["E06"]);
  });

  it("rejects an unknown group", () => {
    expect(() => parseOnly(["--only", "E09"], {})).toThrow(/unknown group "E09"/);
  });
});
