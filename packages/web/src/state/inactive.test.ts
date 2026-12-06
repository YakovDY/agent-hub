import { describe, expect, it } from "vitest";
import { isProjectActive, splitByProject } from "./inactive.ts";

const projects = [
  { projectId: "a", active: true },
  { projectId: "b", active: false },
];

describe("inactive helpers", () => {
  it("treats unknown projects as active", () => {
    expect(isProjectActive(projects, "a")).toBe(true);
    expect(isProjectActive(projects, "b")).toBe(false);
    expect(isProjectActive(projects, "zzz")).toBe(true);
  });

  it("splits items keeping order", () => {
    const items = [
      { projectId: "b", n: 1 },
      { projectId: "a", n: 2 },
      { projectId: "x", n: 3 },
      { projectId: "b", n: 4 },
    ];
    const { active, inactive } = splitByProject(items, projects);
    expect(active.map((i) => i.n)).toEqual([2, 3]);
    expect(inactive.map((i) => i.n)).toEqual([1, 4]);
  });
});
