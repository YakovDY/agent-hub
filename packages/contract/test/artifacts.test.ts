/** E02 story 6 contract additions: the artifact index row, its list and events (AD-45). */
import { describe, expect, it } from "vitest";
import {
  Artifact,
  ArtifactEventData,
  ArtifactId,
  ArtifactList,
  ErrorCodes,
  EventTypes,
  Session,
  v1Schemas,
} from "../src/index.ts";

const T = "2026-12-01T10:00:00.000Z";
const ARTIFACT = {
  artifactId: "art_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  sessionId: "11111111-1111-4111-8111-111111111111",
  projectId: "prj_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  path: "/w/proj/out.md",
  relativePath: "out.md",
  title: "Report",
  note: null,
  mime: "text/markdown",
  size: 12,
  sha256: "a".repeat(64),
  sharedAt: T,
  toolUseId: "toolu_1",
  state: "ok",
};

describe("artifacts contract", () => {
  it("parses an artifact and refuses bad ids, states and lengths", () => {
    expect(Artifact.parse(ARTIFACT)).toEqual(ARTIFACT);
    expect(ArtifactId.safeParse("art_nope").success).toBe(false);
    expect(Artifact.safeParse({ ...ARTIFACT, state: "gone" }).success).toBe(false);
    expect(Artifact.safeParse({ ...ARTIFACT, title: "x".repeat(201) }).success).toBe(false);
    expect(Artifact.safeParse({ ...ARTIFACT, note: "x".repeat(2001) }).success).toBe(false);
    expect(ArtifactList.parse({ items: [ARTIFACT] }).items).toHaveLength(1);
    expect(ArtifactEventData.parse({ artifact: ARTIFACT }).artifact.state).toBe("ok");
  });

  it("adds the events, error codes and Session.artifactCount", () => {
    expect(EventTypes.artifactShared).toBe("artifact.shared");
    expect(EventTypes.artifactUpdated).toBe("artifact.updated");
    expect([
      ErrorCodes.artifactNotFound,
      ErrorCodes.artifactMissing,
      ErrorCodes.artifactTooLarge,
      ErrorCodes.fileNotFound,
      ErrorCodes.pathOutsideProject,
    ]).toEqual([
      "artifact_not_found",
      "artifact_missing",
      "artifact_too_large",
      "file_not_found",
      "path_outside_project",
    ]);
    expect(Object.keys(Session.shape)).toContain("artifactCount");
    expect(Session.shape.artifactCount.safeParse(-1).success).toBe(false);
  });

  it("registers every new schema for schema/v1.json", () => {
    for (const name of [
      "ArtifactId",
      "ArtifactState",
      "Artifact",
      "ArtifactList",
      "ArtifactEventData",
    ]) {
      expect(Object.keys(v1Schemas)).toContain(name);
    }
  });
});
