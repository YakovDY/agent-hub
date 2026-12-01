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

function probes(alive: boolean, name: string | null): LockProbes {
  return { isAlive: () => alive, commandName: () => name };
}

describe("core.lock", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agent-hub-lock-"));
    path = join(dir, "core.lock");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is free when no lock file exists", () => {
    expect(checkLock(path, probes(true, "agent-hub-core"), 1)).toEqual({ status: "free" });
  });

  it("is held by a live agent-hub-core process", () => {
    writeLock(path, LOCK);
    expect(checkLock(path, probes(true, "agent-hub-core"), 1)).toEqual({
      status: "held",
      lock: LOCK,
    });
    expect(checkLock(path, probes(true, "/some/dir/agent-hub-core"), 1).status).toBe("held");
  });

  it("is stale when the PID is dead", () => {
    writeLock(path, LOCK);
    expect(checkLock(path, probes(false, "agent-hub-core"), 1)).toEqual({
      status: "stale",
      lock: LOCK,
    });
  });

  it("is stale when the PID is alive but not agent-hub-core", () => {
    writeLock(path, LOCK);
    expect(checkLock(path, probes(true, "node"), 1).status).toBe("stale");
    expect(checkLock(path, probes(true, null), 1).status).toBe("stale");
  });

  it("is stale when it names this very process or cannot be parsed", () => {
    writeLock(path, LOCK);
    expect(checkLock(path, probes(true, "agent-hub-core"), LOCK.pid).status).toBe("stale");
    writeFileSync(path, "not json");
    expect(checkLock(path, probes(true, "agent-hub-core"), 1)).toEqual({
      status: "stale",
      lock: null,
    });
  });

  it("is written atomically with mode 0600 and read back", () => {
    writeLock(path, LOCK);
    expect(readLock(path)).toEqual(LOCK);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("is removed only by its owner", () => {
    writeLock(path, LOCK);
    expect(removeLock(path, { pid: LOCK.pid, epoch: "ep_other" })).toBe(false);
    expect(readLock(path)).toEqual(LOCK);
    expect(removeLock(path, LOCK)).toBe(true);
    expect(readLock(path)).toBeUndefined();
  });

  it("uses the real ps probe: this test runner is not agent-hub-core", () => {
    writeLock(path, { ...LOCK, pid: process.pid });
    expect(checkLock(path, undefined, 1).status).toBe("stale");
  });
});
