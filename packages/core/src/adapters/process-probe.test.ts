import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import type { ProbeSignal } from "../domain/signals.ts";
import { isAlive, ProcessProbe } from "./process-probe.ts";

describe("process probe", () => {
  it("isAlive: this process is alive, an exited child is dead, PIDs ≤ 0 are refused", () => {
    expect(isAlive(process.pid)).toBe(true);
    const child = spawnSync("/usr/bin/true");
    expect(child.pid).toBeGreaterThan(0);
    expect(isAlive(child.pid ?? 0)).toBe(false);
    expect(isAlive(0)).toBe(false);
    expect(isAlive(-1)).toBe(false);
    expect(isAlive(1.5)).toBe(false);
  });

  it("isAlive: a process of another user (EPERM) counts as alive", () => {
    expect(isAlive(1)).toBe(true);
  });

  it("probes each live PID once per tick and delivers a probe signal", () => {
    const signals: ProbeSignal[] = [];
    const probed: number[] = [];
    const probe = new ProcessProbe({
      livePids: () => [10, 11, 10],
      isAlive: (pid) => {
        probed.push(pid);
        return pid === 10;
      },
      onSignal: (signal) => signals.push(signal),
    });
    probe.tick();
    expect(probed).toEqual([10, 11]);
    expect(signals[0]?.alive).toEqual(
      new Map([
        [10, true],
        [11, false],
      ]),
    );
  });
});
