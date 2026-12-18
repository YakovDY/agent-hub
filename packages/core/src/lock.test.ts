import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkLock,
  type LockInfo,
  type LockProbes,
  readLock,
  removeLock,
  writeLock,
} from "./lock.ts";

const LOCK: LockInfo = {
  pid: 4242,
  epoch: "ep_01J00000000000000000000000",
  startedAt: "2026-12-01T00:00:00.000Z",
};

function probes(alive: boolean, name: string | null, extra: Partial<LockProbes> = {}): LockProbes {
  return { isAlive: () => alive, commandName: () => name, ...extra };
}

describe("core.lock", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agent-hub-lock-"));
    path = join(dir, "core.lock");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is free when no lock file exists", async () => {
    expect(await checkLock(path, probes(true, "agent-hub-core"), 1)).toEqual({ status: "free" });
  });

  it("is held by a live agent-hub-core process", async () => {
    writeLock(path, LOCK);
    expect(await checkLock(path, probes(true, "agent-hub-core"), 1)).toEqual({
      status: "held",
      lock: LOCK,
    });
    expect((await checkLock(path, probes(true, "/some/dir/agent-hub-core"), 1)).status).toBe(
      "held",
    );
  });

  it("is stale when the PID is dead", async () => {
    writeLock(path, LOCK);
    expect(await checkLock(path, probes(false, "agent-hub-core"), 1)).toEqual({
      status: "stale",
      lock: LOCK,
    });
  });

  it("is stale when the PID is alive but not agent-hub-core", async () => {
    writeLock(path, LOCK);
    expect((await checkLock(path, probes(true, "node"), 1)).status).toBe("stale");
    expect((await checkLock(path, probes(true, null), 1)).status).toBe("stale");
  });

  it("matches the start time: same is held, a reused pid is stale even when titled", async () => {
    writeLock(path, { ...LOCK, startTime: "T1" });
    const at = (t: string | null) => probes(true, "agent-hub-core", { startTimeOf: () => t });
    expect((await checkLock(path, at("T1"), 1)).status).toBe("held");
    expect((await checkLock(path, at("T2"), 1)).status).toBe("stale");
  });

  it("falls back to the title when the start time is missing or unreadable now", async () => {
    writeLock(path, LOCK);
    const at = (name: string | null) =>
      probes(true, name, { startTimeOf: () => "T9", platform: "darwin" });
    expect((await checkLock(path, at("agent-hub-core"), 1)).status).toBe("held");
    expect((await checkLock(path, at("node"), 1)).status).toBe("stale");
    expect((await checkLock(path, at(null), 1)).status).toBe("stale");
    writeLock(path, { ...LOCK, startTime: "T1" });
    const unreadable = (name: string | null, platform: string) =>
      probes(true, name, { startTimeOf: () => null, platform });
    expect((await checkLock(path, unreadable("agent-hub-core", "darwin"), 1)).status).toBe("held");
    expect((await checkLock(path, unreadable("node", "darwin"), 1)).status).toBe("stale");
    expect((await checkLock(path, unreadable(null, "win32"), 1)).status).toBe("held");
  });

  it("reads a lock with a start time and drops an empty or non-string one", () => {
    writeLock(path, { ...LOCK, startTime: "T1" });
    expect(readLock(path)).toEqual({ ...LOCK, startTime: "T1" });
    writeFileSync(path, JSON.stringify({ ...LOCK, startTime: 5 }));
    expect(readLock(path)).toEqual(LOCK);
  });

  it("is stale when it names this very process or cannot be parsed", async () => {
    writeLock(path, LOCK);
    expect((await checkLock(path, probes(true, "agent-hub-core"), LOCK.pid)).status).toBe("stale");
    writeFileSync(path, "not json");
    expect(await checkLock(path, probes(true, "agent-hub-core"), 1)).toEqual({
      status: "stale",
      lock: null,
    });
  });

  it("is written atomically with mode 0600 and read back", async () => {
    writeLock(path, LOCK);
    expect(readLock(path)).toEqual(LOCK);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("is removed only by its owner", async () => {
    writeLock(path, LOCK);
    expect(removeLock(path, { pid: LOCK.pid, epoch: "ep_other" })).toBe(false);
    expect(readLock(path)).toEqual(LOCK);
    expect(removeLock(path, LOCK)).toBe(true);
    expect(readLock(path)).toBeUndefined();
  });

  it("uses the real ps probe: this test runner is not agent-hub-core", async () => {
    writeLock(path, { ...LOCK, pid: process.pid });
    expect((await checkLock(path, undefined, 1)).status).toBe("stale");
  });
});
