/**
 * FB-49 P5: the Claude plugin's read ops answer from the parts `prepare` built, and map a
 * missing session to `session_not_found`.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const asked: Array<{ full?: boolean | undefined }> = [];

function side(): ReadSide {
  return {
    commands: {
      get: async (id) => (id === "known" ? COMMANDS : null),
      getByCwd: async (_cwd, options) => {
        asked.push({ full: options?.full });
        return { ...COMMANDS, source: "listing" };
      },
    },
    models: {
      get: async (_cwd, options) => {
        asked.push({ full: options?.full });
        return MODELS;
      },
    },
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

  it("FB-95: the project's own settings load only for a trusted folder (the core's word or the profile's)", async () => {
    const profile = mkdtempSync(join(tmpdir(), "ah-ro-"));
    const saved = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = profile;
    try {
      const ops = createReadOps(() => side());
      asked.length = 0;
      await ops["commands.list"]({ projectRoot: "/unasked/folder" });
      await ops["models.list"]({ projectRoot: "/unasked/folder", trusted: false });
      await ops["commands.list"]({ projectRoot: "/unasked/folder", trusted: true });
      await ops["models.list"]({ projectRoot: "/unasked/folder", trusted: true });
      writeFileSync(
        join(profile, ".claude.json"),
        JSON.stringify({ projects: { "/unasked": { hasTrustDialogAccepted: true } } }),
      );
      await ops["commands.list"]({ projectRoot: "/unasked/folder" });
      expect(asked.map((a) => a.full)).toEqual([false, false, true, true, true]);
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = saved;
      rmSync(profile, { recursive: true, force: true });
    }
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
