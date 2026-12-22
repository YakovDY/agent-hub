import { realpathSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { executableOf, hostPids, versionIn } from "../src/install/update-deps.ts";

describe("the version a session host runs from", () => {
  it("reads it from the executable's path, not the command line a host renames", () => {
    expect(
      versionIn(
        "/h/.local/share/agent-hub/versions/0.2.1/node/bin/node",
        "/h/.local/share/agent-hub/versions",
      ),
    ).toBe("0.2.1");
    expect(versionIn("/usr/local/bin/node", "/h/.local/share/agent-hub/versions")).toBeNull();
    expect(
      versionIn(
        "/h/.local/share/agent-hub/versions-old/1/node",
        "/h/.local/share/agent-hub/versions",
      ),
    ).toBeNull();
  });

  it.runIf(process.platform === "darwin" || process.platform === "linux")(
    "finds the executable of a running process although its title changed",
    async () => {
      const before = process.title;
      process.title = "agent-hub-host test";
      try {
        expect(await executableOf(process.pid)).toBe(realpathSync(process.execPath));
      } finally {
        process.title = before;
      }
    },
  );

  it("finds the hosts by their process title", () => {
    expect(
      hostPids(
        " 65050 agent-hub-host 18fcdde5\n  7170 node backend.mjs\n123 agent-hub-host\n 9 agent-hub-hostile x",
      ),
    ).toEqual([65050, 123]);
  });
});
