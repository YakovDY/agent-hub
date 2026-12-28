import { realpathSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  executableOf,
  hostProcesses,
  versionIn,
  versionsOfHosts,
} from "../src/install/update-deps.ts";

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

  it("finds the hosts and their version by their process title", () => {
    expect(
      hostProcesses(
        " 65050 agent-hub-host 18fcdde5 0.10.1 \n  7170 node backend.mjs\n123 agent-hub-host\n 9 agent-hub-hostile x\n 5 agent-hub-host 2a2a2a2a\n 6 agent-hub-host 2a2a2a2a ../x\n 7 agent-hub-host 2a2a2a2a 1.0.0 more",
      ),
    ).toEqual([
      { pid: 65050, version: "0.10.1" },
      { pid: 123, version: null },
      { pid: 5, version: null },
      { pid: 6, version: false },
      { pid: 7, version: false },
    ]);
  });

  const layout = { installRoot: "/h/ah", runtimeNode: "/h/ah/runtime/agent-hub" };
  const versions = async (ps: string, exe: string | null) => {
    const used = await versionsOfHosts(hostProcesses(ps), layout, async () => exe);
    return used === null ? null : [...used];
  };

  it("takes the version from the title, whatever the executable is", async () => {
    expect(await versions("1 agent-hub-host aaaaaaaa 1.2.3", layout.runtimeNode)).toEqual([
      "1.2.3",
    ]);
  });

  it("reads an older host's version from its executable", async () => {
    expect(
      await versions("1 agent-hub-host aaaaaaaa", "/h/ah/versions/1.0.0/node/bin/node"),
    ).toEqual(["1.0.0"]);
    expect(await versions("1 agent-hub-host aaaaaaaa", "/usr/local/bin/node")).toEqual([]);
    expect(await versions("1 agent-hub-host aaaaaaaa", null)).toBeNull();
  });

  it("cannot tell for the shared copy of node or a title it cannot trust", async () => {
    expect(await versions("1 agent-hub-host aaaaaaaa", layout.runtimeNode)).toBeNull();
    expect(await versions("1 agent-hub-host aaaaaaaa ..", layout.runtimeNode)).toBeNull();
  });
});
