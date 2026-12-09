import { describe, expect, it } from "vitest";
import { Project } from "../src/v1/projects.ts";

const base = {
  projectId: "prj_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  name: "demo",
  rootPath: "/tmp/demo",
  color: "#E5484D",
  active: true,
  createdAt: "2026-12-09T10:00:00.000Z",
  updatedAt: "2026-12-09T10:00:00.000Z",
};

describe("Project.shape is open on the wire (E05 AD-93)", () => {
  it("keeps a known shape", () => {
    expect(Project.parse({ ...base, shape: "eared" }).shape).toBe("eared");
  });

  it("reads a missing shape (an older core) as dome", () => {
    expect(Project.parse(base).shape).toBe("dome");
  });

  it("reads an unknown shape (a newer core) as dome instead of failing the roster", () => {
    expect(Project.parse({ ...base, shape: "star" }).shape).toBe("dome");
  });
});
