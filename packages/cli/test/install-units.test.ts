import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
import { ConcurrentEditError, editAtomically } from "../src/install/atomic.ts";
import { buildPlist } from "../src/install/plist.ts";

const mac = posixOnly("LaunchAgent plist");
const posix = posixOnly("POSIX mode bits and symlinks");

describe("atomic settings edit", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ahs-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  posix.it("keeps the mode, creates a missing file 0600, and edits a symlink at its target", () => {
    const file = join(dir, "s.json");
    writeFileSync(file, "{}\n", { mode: 0o640 });
    chmodSync(file, 0o640);
    editAtomically(file, () => ({ write: Buffer.from("[1]\n") }));
    expect(readFileSync(file, "utf8")).toBe("[1]\n");
    expect(statSync(file).mode & 0o777).toBe(0o640);

    const fresh = join(dir, "new.json");
    editAtomically(fresh, (before) => {
      expect(before.bytes).toBeNull();
      return { write: Buffer.from("{}\n") };
    });
    expect(statSync(fresh).mode & 0o777).toBe(0o600);

    const link = join(dir, "link.json");
    symlinkSync("s.json", link);
    editAtomically(link, () => ({ write: Buffer.from("[2]\n") }));
    expect(readFileSync(file, "utf8")).toBe("[2]\n");
    expect(readFileSync(link, "utf8")).toBe("[2]\n");
  });

  it("redoes the edit when the file changed before the rename, and gives up after 3", () => {
    const file = join(dir, "s.json");
    writeFileSync(file, "a\n");
    let calls = 0;
    const outcome = editAtomically(
      file,
      (before) => {
        calls += 1;
        return { write: Buffer.concat([before.bytes ?? Buffer.alloc(0), Buffer.from("ours\n")]) };
      },
      {
        beforeCommit: (attempt) => {
          if (attempt === 1) writeFileSync(file, "a\nforeign\n");
        },
      },
    );
    expect(calls).toBe(2);
    expect(outcome.before.bytes?.toString()).toBe("a\nforeign\n");
    expect(readFileSync(file, "utf8")).toBe("a\nforeign\nours\n");

    let n = 0;
    expect(() =>
      editAtomically(file, () => ({ write: Buffer.from("never\n") }), {
        beforeCommit: () => writeFileSync(file, `other ${++n}\n`),
      }),
    ).toThrow(ConcurrentEditError);
    expect(readFileSync(file, "utf8")).toBe("other 3\n");
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});

mac.describe("LaunchAgent plist", () => {
  it("escapes values and adds the port offset only when non-zero", () => {
    const input = {
      nodePath: "/opt/node/bin/node",
      coreMain: "/r/a&b/packages/core/dist/main.js",
      stateDir: "/Users/u/.agent-hub",
      pathBin: "/Users/u/.local/bin/claude",
      portOffset: 0,
      outLog: "/Users/u/.agent-hub/logs/launchd.out.log",
      errLog: "/Users/u/.agent-hub/logs/launchd.err.log",
    };
    const plain = buildPlist(input);
    expect(plain).toContain("<string>/r/a&amp;b/packages/core/dist/main.js</string>");
    expect(plain).toContain("<string>/Users/u/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>");
    expect(plain).not.toContain("AGENT_HUB_PORT_OFFSET");
    expect(buildPlist({ ...input, portOffset: 1600 })).toContain(
      "<key>AGENT_HUB_PORT_OFFSET</key>\n\t\t<string>1600</string>",
    );
    expect(buildPlist(input)).toBe(plain);
  });
});
