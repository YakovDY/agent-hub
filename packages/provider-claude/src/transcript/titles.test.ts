import type { Stamp } from "@agent-hub/platform/clock";
import { describe, expect, it } from "vitest";
import type { TitleSignal } from "../signals.ts";
import { readSessionTitles, type SessionTitles, TitleRefresher } from "./titles.ts";

describe("readSessionTitles", () => {
  it("maps customTitle only, trimmed and cut to 200; never summary or firstPrompt", async () => {
    let seen: unknown;
    const titles = await readSessionTitles("s1", "/w/a", async (id, options) => {
      seen = { id, options };
      return { customTitle: "  Mine ", summary: "LASTPROMPT", firstPrompt: "SECRET" };
    });
    expect(seen).toEqual({ id: "s1", options: { dir: "/w/a" } });
    expect(titles?.customTitle).toBe("Mine");
    expect(titles).toEqual({ customTitle: "Mine" });
    expect(JSON.stringify(titles)).not.toContain("LASTPROMPT");
    expect(JSON.stringify(titles)).not.toContain("SECRET");
  });

  it("passes on the transcript's first timestamp, and only a real one (FB-113)", async () => {
    expect(await readSessionTitles("s", "/w", async () => ({ createdAt: 1000 }))).toEqual({
      customTitle: null,
      createdAt: 1000,
    });
    expect(await readSessionTitles("s", "/w", async () => ({ createdAt: Number.NaN }))).toEqual({
      customTitle: null,
    });
  });

  it("undefined → null; empty strings → null; a relative dir throws", async () => {
    expect(await readSessionTitles("s", "/w", async () => undefined)).toBeNull();
    expect(
      await readSessionTitles("s", "/w", async () => ({ customTitle: " ", summary: "" })),
    ).toEqual({
      customTitle: null,
    });
    await expect(readSessionTitles("s", "rel", async () => undefined)).rejects.toThrow(TypeError);
  });
});

function fakeTimers() {
  let now = 0;
  let next = 1;
  const jobs = new Map<number, { at: number; fn: () => void }>();
  return {
    timers: {
      set(fn: () => void, ms: number) {
        const id = next++;
        jobs.set(id, { at: now + ms, fn });
        return id;
      },
      clear(handle: unknown) {
        jobs.delete(handle as number);
      },
    },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...jobs.entries()]
          .filter(([, j]) => j.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        jobs.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
    pending: () => jobs.size,
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function setup(read: (id: string, dir: string) => Promise<SessionTitles | null>) {
  const t = fakeTimers();
  const signals: TitleSignal[] = [];
  const logs: Array<[string, unknown]> = [];
  const refresher = new TitleRefresher({
    cwdOf: (id) => (id === "gone" ? null : "/w/a"),
    liveIds: () => ["live1"],
    onSignal: (s) => signals.push(s),
    read,
    log: { warn: (e: string, f: unknown) => logs.push([e, f]) } as never,
    clock: { wall: () => 1, mono: () => 2 },
    timers: t.timers,
  });
  return { t, signals, logs, refresher };
}

describe("TitleRefresher", () => {
  it("debounces want() 3 s per session and emits once", async () => {
    const calls: string[] = [];
    const h = setup(async (id) => {
      calls.push(id);
      return { customTitle: "A" };
    });
    h.refresher.want("s1");
    h.t.advance(2000);
    h.refresher.want("s1");
    h.t.advance(2999);
    await flush();
    expect(calls).toEqual([]);
    h.t.advance(1);
    await flush();
    expect(calls).toEqual(["s1"]);
    expect(h.signals).toHaveLength(1);
    expect(h.signals[0]).toMatchObject({ kind: "title", sessionId: "s1", customTitle: "A" });
    const stamp: Stamp = { wall: 1, mono: 2 };
    expect(h.signals[0]?.at).toEqual(stamp);
  });

  it("every read emits; the reducer drops equal sources", async () => {
    const h = setup(async () => ({ customTitle: "A" }));
    h.refresher.boot(["s1"]);
    await flush();
    h.refresher.boot(["s1"]);
    await flush();
    expect(h.signals).toHaveLength(2);
  });

  it("one read in flight per session; a want during a read reads again after", async () => {
    let release: (() => void) | undefined;
    let calls = 0;
    const h = setup(
      () =>
        new Promise((resolve) => {
          calls++;
          release = () => resolve({ customTitle: `T${calls}` });
        }),
    );
    h.refresher.boot(["s1"]);
    h.refresher.boot(["s1"]);
    expect(calls).toBe(1);
    release?.();
    await flush();
    expect(calls).toBe(2);
    release?.();
    await flush();
    expect(h.signals.map((s) => s.customTitle)).toEqual(["T1", "T2"]);
  });

  it("limits concurrency to 2", async () => {
    let active = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    const h = setup(
      () =>
        new Promise((resolve) => {
          active++;
          peak = Math.max(peak, active);
          releases.push(() => {
            active--;
            resolve(null);
          });
        }),
    );
    h.refresher.boot(["a", "b", "c", "d"]);
    expect(peak).toBe(2);
    while (releases.length > 0) {
      releases.shift()?.();
      await flush();
    }
    expect(peak).toBe(2);
  });

  it("sweeps live sessions every 5 minutes", async () => {
    const calls: string[] = [];
    const h = setup(async (id) => {
      calls.push(id);
      return null;
    });
    h.refresher.start();
    h.t.advance(5 * 60_000);
    h.t.advance(3000);
    await flush();
    expect(calls).toEqual(["live1"]);
  });

  it("logs a failure with ids and error name only, emits nothing; unknown cwd is skipped", async () => {
    const h = setup(async () => {
      throw new RangeError("secret title text");
    });
    h.refresher.boot(["s1", "gone"]);
    await flush();
    expect(h.signals).toEqual([]);
    expect(h.logs).toEqual([["title_read_failed", { sessionId: "s1", name: "RangeError" }]]);
  });

  it("stop() cancels pending wants and ignores new ones", async () => {
    const calls: string[] = [];
    const h = setup(async (id) => {
      calls.push(id);
      return null;
    });
    h.refresher.start();
    h.refresher.want("s1");
    h.refresher.stop();
    h.refresher.want("s2");
    h.t.advance(10 * 60_000);
    await flush();
    expect(calls).toEqual([]);
    expect(h.t.pending()).toBe(0);
  });
});
