/** `agent-hub update` following its run: a record that cannot be read for a moment (Windows). */
import { mkdirSync, rmSync } from "node:fs";
import {
  EMPTY_UPDATE_FILE,
  type UpdateRun,
  updateFilePath,
  writeUpdateFile,
} from "@agent-hub/platform/update-file";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startAndFollow } from "../src/commands/update.ts";
import { installPaths } from "../src/install/context.ts";
import { createTempHome, fakeIo, type TempHome, testContext } from "./install-support.ts";

const RUN: UpdateRun = {
  kind: "update",
  from: "0.2.7",
  to: "0.3.0",
  step: "watch",
  pid: 1,
  pidStartedAt: null,
  startedAt: "2026-12-22T14:39:56.000Z",
  acceptSettings: false,
  backup: null,
};
const OPTIONS = {
  runWith: "0.3.0",
  installRoot: "/nowhere",
  from: "0.2.7",
  to: "0.3.0",
  rollback: false,
  acceptSettings: false,
};

let t: TempHome;
beforeEach(() => {
  t = createTempHome();
});
afterEach(() => rmSync(t.root, { recursive: true, force: true }));

/** Follows a run; `at(n)` acts before the n-th look at the record (one look is 250 ms). */
async function follow(at: (look: number, stateDir: string) => void) {
  const io = fakeIo();
  const base = testContext(t, 0);
  const { stateDir } = installPaths(base);
  mkdirSync(stateDir, { recursive: true });
  let look = 0;
  const ctx = {
    ...base,
    updateParts: {
      start: async () => at(0, stateDir),
      sleep: async () => {
        look += 1;
        at(look, stateDir);
      },
    },
  };
  return { code: await startAndFollow(io.io, ctx, OPTIONS), text: io.text() };
}

describe("following an update", () => {
  it("does not take a record that is gone for a moment for a run that never started", async () => {
    const { code, text } = await follow((look, dir) => {
      if (look === 0) writeUpdateFile(dir, { ...EMPTY_UPDATE_FILE, run: RUN });
      if (look === 200) rmSync(updateFilePath(dir));
      if (look === 205) {
        const last = {
          at: "2026-12-22T14:41:22.777Z",
          kind: "update" as const,
          from: "0.2.7",
          to: "0.3.0",
          result: "ok" as const,
          reason: null,
        };
        writeUpdateFile(dir, { ...EMPTY_UPDATE_FILE, last });
      }
    });
    expect(text).toContain("Updated agent-hub from 0.2.7 to 0.3.0.");
    expect(text).not.toContain("did not start");
    expect(code).toBe(0);
  });

  it("still says so when no step was ever seen", async () => {
    const { code, text } = await follow(() => {});
    expect(text).toContain("the run did not start");
    expect(code).toBe(1);
  });
});
