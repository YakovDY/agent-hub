import { describe, expect, it } from "vitest";
import { HostStore } from "./host-store.ts";
import { memoryStorage } from "./storage.ts";

const record = (startedAt: number, extra: Record<string, unknown> = {}) => ({
  hostPid: 10,
  claudePid: null,
  socketPath: "/h/x.sock",
  origin: "launch" as const,
  startedAt,
  startTime: null,
  ...extra,
});

describe("HostStore", () => {
  it("puts, gets, lists oldest first and ends a record", () => {
    const storage = memoryStorage();
    const hosts = new HostStore(storage);
    hosts.put("b", record(20));
    hosts.put("a", record(10, { claudePid: 7, origin: "continue" }));
    expect(storage.keys("host/")).toEqual(["host/a", "host/b"]);
    expect(hosts.get("a")).toEqual(record(10, { claudePid: 7, origin: "continue" }));
    expect(hosts.open().map((row) => row.sessionId)).toEqual(["a", "b"]);
    expect(hosts.end("a")).toBe(true);
    expect(hosts.end("a")).toBe(false);
    expect(hosts.get("a")).toBeNull();
  });

  it("keeps the start time additive: a record without one reads null, a malformed one too", () => {
    const storage = memoryStorage({
      "host/old": {
        hostPid: 10,
        claudePid: null,
        socketPath: "/h/x.sock",
        origin: "launch",
        startedAt: 1,
      },
      "host/bad": record(2, { startTime: 5 }),
      "host/empty": record(3, { startTime: "" }),
    });
    const hosts = new HostStore(storage);
    expect(hosts.get("old")?.startTime).toBeNull();
    expect(hosts.get("bad")?.startTime).toBeNull();
    expect(hosts.get("empty")?.startTime).toBeNull();
    hosts.put("new", record(4, { startTime: "T1" }));
    expect(storage.get("host/new")).toMatchObject({ startTime: "T1" });
    expect(hosts.get("new")?.startTime).toBe("T1");
  });

  it("backfills a missing start time only for the same pid and only once", () => {
    const hosts = new HostStore(memoryStorage());
    hosts.put("a", record(1));
    expect(hosts.backfillStartTime("a", 99, "T9")).toBe(false);
    expect(hosts.backfillStartTime("a", 10, "T1")).toBe(true);
    expect(hosts.get("a")?.startTime).toBe("T1");
    expect(hosts.backfillStartTime("a", 10, "T2")).toBe(false);
    expect(hosts.get("a")?.startTime).toBe("T1");
    expect(hosts.backfillStartTime("missing", 10, "T1")).toBe(false);
  });

  it("ignores malformed records and keepOnly drops them with the unknown sessions", () => {
    const storage = memoryStorage({
      "host/ok": record(1),
      "host/gone": record(2),
      "host/bad": { hostPid: "x" },
      "host/bad2": record(3, { origin: "other" }),
      "host/bad3": null,
      usage: { keep: true },
    });
    const hosts = new HostStore(storage);
    expect(hosts.open().map((row) => row.sessionId)).toEqual(["ok", "gone"]);
    expect(hosts.keepOnly(["ok", "bad", "bad2", "bad3"])).toBe(4);
    expect(storage.keys("host/")).toEqual(["host/ok"]);
    expect(storage.get("usage")).toEqual({ keep: true });
  });
});

describe("HostStore.keepOnly with a still-running test (win32)", () => {
  it("keeps the record of a session the core does not hold while its host runs", () => {
    const storage = memoryStorage();
    const hosts = new HostStore(storage);
    hosts.put("held", record(1));
    hosts.put("alive", record(2, { hostPid: 11 }));
    hosts.put("dead", record(3, { hostPid: 12 }));
    storage.put("host/bad", { nope: true });
    const dropped = hosts.keepOnly(["held"], (_id, rec) => rec.hostPid === 11);
    expect(dropped).toBe(2);
    expect(hosts.open().map((row) => row.sessionId)).toEqual(["held", "alive"]);
    expect(hosts.keepOnly(["held"])).toBe(1);
    expect(hosts.open().map((row) => row.sessionId)).toEqual(["held"]);
  });
});
