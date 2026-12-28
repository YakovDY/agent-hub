/** FB-119: which session folders the option `peerMessageProjects` covers. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { peerMessagesSpec } from "./peer-messages.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "ah-peer-")));
const root = join(base, "a", "b");
const worktree = join(root, ".claude", "worktrees", "w1");
const sibling = join(base, "a", "bc");
const linkToRoot = join(base, "link-to-root");
const linkOut = join(root, "link-out");
for (const dir of [worktree, sibling, join(root, "sub")]) mkdirSync(dir, { recursive: true });
// A junction on Windows needs no right to make symlinks.
symlinkSync(root, linkToRoot, "junction");
symlinkSync(sibling, linkOut, "junction");

afterAll(() => rmSync(base, { recursive: true, force: true }));

const on = { peerMessages: true };

describe("peerMessagesSpec", () => {
  it("covers the folder, a subfolder and a worktree", () => {
    for (const cwd of [root, join(root, "sub"), worktree]) {
      expect(peerMessagesSpec(cwd, ["/nowhere", root])).toEqual(on);
    }
    expect(peerMessagesSpec(root, [`${root}/`])).toEqual(on);
  });

  it("does not cover a sibling with the same prefix, the parent or anything by default", () => {
    expect(peerMessagesSpec(sibling, [root])).toEqual({});
    expect(peerMessagesSpec(join(base, "a"), [root])).toEqual({});
    expect(peerMessagesSpec(root, [])).toEqual({});
    expect(peerMessagesSpec(root, undefined)).toEqual({});
  });

  it("resolves symlinks on both sides", () => {
    expect(peerMessagesSpec(join(linkToRoot, "sub"), [root])).toEqual(on);
    expect(peerMessagesSpec(join(root, "sub"), [linkToRoot])).toEqual(on);
    // A link inside the folder that leads out of it is outside.
    expect(peerMessagesSpec(linkOut, [root])).toEqual({});
  });
});
