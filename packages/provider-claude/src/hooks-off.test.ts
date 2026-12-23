import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SHIM_SOURCES } from "./hook-ingress/channel.ts";
import { createHooksOffNotice, type HooksNotice, installedScriptCheck } from "./hooks-off.ts";

const MANIFEST = {
  preSha256: null,
  postSha256: "x",
  backupPath: null,
  settingsWasAbsent: true,
  events: [],
};

describe("installedScriptCheck", () => {
  let root: string;
  let stateDir: string;
  let sources: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "hooks-off-"));
    stateDir = join(root, "state");
    sources = join(root, "sources");
    mkdirSync(join(stateDir, "bin"), { recursive: true });
    mkdirSync(sources);
    writeFileSync(join(sources, "agent-hub-hook"), "#!/bin/sh\nours\n");
    writeFileSync(join(sources, "agent-hub-hook.mjs"), "// ours\n");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const manifest = () =>
    writeFileSync(join(stateDir, "install-manifest.json"), JSON.stringify(MANIFEST));
  const put = (name: string, text: string) => {
    writeFileSync(join(stateDir, "bin", name), text);
    chmodSync(join(stateDir, "bin", name), 0o755);
  };
  const check = (windows = false) => installedScriptCheck({ stateDir, sources, windows });

  it("says nothing in a home that agent-hub install never set up", () => {
    expect(check()()).toBe(false);
  });

  it("sees a missing script and sees it come back", () => {
    manifest();
    const broken = check();
    expect(broken()).toBe(true);
    put("agent-hub-hook", "#!/bin/sh\nours\n");
    expect(broken()).toBe(false);
  });

  it("sees a foreign script, and accepts what a newer build of the checkout installed", () => {
    manifest();
    put("agent-hub-hook", "#!/bin/sh\nsomebody else\n");
    const broken = check();
    expect(broken()).toBe(true);
    writeFileSync(join(sources, "agent-hub-hook"), "#!/bin/sh\nnewer\n");
    put("agent-hub-hook", "#!/bin/sh\nnewer\n");
    expect(broken()).toBe(false);
  });

  it("an install of another version is no alarm before its restart; a script left over is", () => {
    manifest();
    const other = '#!/bin/sh\ncurl -H "x-agent-hub-pid: $PPID" another version\n';
    put("agent-hub-hook", "#!/bin/sh\nours\n");
    const broken = check();
    expect(broken()).toBe(false);
    put("agent-hub-hook", other);
    expect(broken()).toBe(false);
    // The same bytes when the core starts: it could not replace them.
    expect(check()()).toBe(true);
  });

  it("the scripts of this version carry the words that name them as the hub's", () => {
    for (const name of ["agent-hub-hook", "agent-hub-hook.mjs"]) {
      expect(readFileSync(join(SHIM_SOURCES, name), "utf8")).toContain("x-agent-hub-pid");
    }
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a script that is there but cannot be read just now is no alarm on Windows",
    () => {
      manifest();
      put("agent-hub-hook.mjs", "// ours\n");
      const broken = check(true);
      chmodSync(join(stateDir, "bin", "agent-hub-hook.mjs"), 0o000);
      expect(broken()).toBe(false);
    },
  );

  it.skipIf(process.platform === "win32")("sees a link and a script that cannot run", () => {
    manifest();
    symlinkSync(join(sources, "agent-hub-hook"), join(stateDir, "bin", "agent-hub-hook"));
    expect(check()()).toBe(true);
    rmSync(join(stateDir, "bin", "agent-hub-hook"));
    put("agent-hub-hook", "#!/bin/sh\nours\n");
    chmodSync(join(stateDir, "bin", "agent-hub-hook"), 0o644);
    expect(check()()).toBe(true);
  });

  it("looks at the node script on Windows, which needs no execute bit", () => {
    manifest();
    writeFileSync(join(stateDir, "bin", "agent-hub-hook.mjs"), "// ours\n");
    expect(check(true)()).toBe(false);
  });
});

describe("createHooksOffNotice", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const gapNotice = (active: boolean) => ({ code: "no-hooks", tone: "warn", active }) as const;

  it("says nothing while hooks work", () => {
    const sent: HooksNotice[] = [];
    const notice = createHooksOffNotice(() => false, 1000);
    notice.start((n) => sent.push(n));
    vi.advanceTimersByTime(5000);
    expect(sent).toEqual([]);
    notice.stop();
  });

  it("says hooks-off once and takes it back when hooks work again", () => {
    let off = true;
    const sent: HooksNotice[] = [];
    const notice = createHooksOffNotice(() => off, 1000);
    notice.start((n) => sent.push(n));
    vi.advanceTimersByTime(3000);
    off = false;
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([
      { code: "hooks-off", tone: "warn", active: true },
      { code: "hooks-off", tone: "warn", active: false },
    ]);
    notice.stop();
  });

  it("holds no-hooks back while hooks are off and returns it after", () => {
    let off = false;
    const sent: string[] = [];
    const notice = createHooksOffNotice(() => off, 1000);
    notice.start((n) => sent.push(`${n.code}:${n.active}`));
    notice.gap(gapNotice(true));
    off = true;
    vi.advanceTimersByTime(1000);
    notice.gap(gapNotice(true));
    off = false;
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([
      "no-hooks:true",
      "no-hooks:false",
      "hooks-off:true",
      "hooks-off:false",
      "no-hooks:true",
    ]);
    notice.stop();
  });
});
