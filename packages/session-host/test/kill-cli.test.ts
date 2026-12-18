import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { SessionHost } from "../src/host.ts";

function host(platform: string, calls: unknown[]) {
  const h = new SessionHost({
    spec: { sessionId: "s", idleStopMin: 0 } as never,
    log: { info() {}, warn() {}, error() {}, debug() {} } as never,
    send() {},
    onFinish() {},
    platform,
    lifecycle: {
      killTree: async (pid: number, signal: string) => {
        calls.push(["tree", pid, signal]);
        return true;
      },
    } as never,
  });
  const child = Object.assign(new EventEmitter(), {
    pid: 4321,
    kill: (signal: string) => {
      calls.push(["kill", signal]);
      return true;
    },
  });
  (h as unknown as { child: unknown }).child = child;
  return { h, child };
}

describe("killCli", () => {
  it("win32: goes straight to killTree(SIGKILL)", async () => {
    const calls: unknown[] = [];
    const { h, child } = host("win32", calls);
    const done = h.killCli(500);
    child.emit("exit");
    await done;
    expect(calls).toEqual([["tree", 4321, "SIGKILL"]]);
  });

  it("POSIX: SIGTERM, then SIGKILL after the grace", async () => {
    const calls: unknown[] = [];
    const { h } = host("darwin", calls);
    await h.killCli(20);
    expect(calls).toEqual([
      ["kill", "SIGTERM"],
      ["kill", "SIGKILL"],
    ]);
  });
});
