/**
 * FB-49 P5: the Claude plugin's read ops answer from the parts `prepare` built, and map a
 * missing session to `session_not_found`.
 */
import type { ProjectModels, SessionCommands } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { createReadOps, type ReadSide } from "./read-ops.ts";

const COMMANDS: SessionCommands = { source: "host", fetchedAt: null, commands: [] };
const MODELS: ProjectModels = {
  source: "listing",
  fetchedAt: null,
  models: [],
  defaultEffort: null,
};

function side(): ReadSide {
  return {
    commands: {
      get: async (id) => (id === "known" ? COMMANDS : null),
      getByCwd: async () => ({ ...COMMANDS, source: "listing" }),
    },
    models: { get: async () => MODELS },
  };
}

describe("read ops: commands and models", () => {
  it("lists a session's or a project's commands and a project's models", async () => {
    const ops = createReadOps(() => side());
    await expect(ops["commands.list"]({ sessionId: "known" })).resolves.toEqual(COMMANDS);
    await expect(ops["commands.list"]({ projectRoot: "/p" })).resolves.toMatchObject({
      source: "listing",
    });
    await expect(ops["models.list"]({ projectRoot: "/p" })).resolves.toEqual(MODELS);
  });

  it("refuses an unknown session and answers internal before prepare", async () => {
    const ready = createReadOps(() => side());
    await expect(ready["commands.list"]({ sessionId: "other" })).rejects.toMatchObject({
      code: "session_not_found",
    });
    const early = createReadOps(() => null);
    await expect(early["models.list"]({ projectRoot: "/p" })).rejects.toMatchObject({
      code: "internal",
    });
  });
});
