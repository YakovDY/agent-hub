import { describe, expect, it } from "vitest";
import { ProjectsUpdate } from "../src/v1/commands.ts";
import { DEFAULT_SLEEP_SWEEP_MS, Project } from "../src/v1/projects.ts";

const base = {
  projectId: "prj_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  name: "demo",
  rootPath: "/tmp/demo",
  color: "#E5484D",
  active: true,
  createdAt: "2026-12-10T10:00:00.000Z",
  updatedAt: "2026-12-10T10:00:00.000Z",
};

describe("Project idle and noise settings are open on the wire (FB-50)", () => {
  it("keeps known values, including null for never", () => {
    const project = Project.parse({
      ...base,
      ignoredFolders: ["sandbox"],
      sleepSweepMs: null,
      groupAsleep: false,
    });
    expect(project).toMatchObject({
      ignoredFolders: ["sandbox"],
      sleepSweepMs: null,
      groupAsleep: false,
    });
  });

  it("reads missing fields (an older core) as none, 24 hours, grouped", () => {
    expect(Project.parse(base)).toMatchObject({
      ignoredFolders: [],
      sleepSweepMs: DEFAULT_SLEEP_SWEEP_MS,
      groupAsleep: true,
    });
  });

  it("reads unknown or malformed values (a newer core) as the defaults instead of failing", () => {
    expect(
      Project.parse({ ...base, ignoredFolders: "x", sleepSweepMs: "soon", groupAsleep: "yes" }),
    ).toMatchObject({
      ignoredFolders: [],
      sleepSweepMs: DEFAULT_SLEEP_SWEEP_MS,
      groupAsleep: true,
    });
  });
});

describe("ProjectsUpdate with the FB-50 fields", () => {
  const command = { commandId: "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5", projectId: "prj_x" };
  it("accepts any one of them alone", () => {
    for (const fields of [{ ignoredFolders: [] }, { sleepSweepMs: null }, { groupAsleep: false }]) {
      expect(ProjectsUpdate.safeParse({ ...command, ...fields }).success).toBe(true);
    }
  });
  it("still needs at least one field and rejects a non-integer duration", () => {
    expect(ProjectsUpdate.safeParse(command).success).toBe(false);
    expect(ProjectsUpdate.safeParse({ ...command, sleepSweepMs: 1.5 }).success).toBe(false);
  });
});
