import { describe, expect, it } from "vitest";
import { HostStore } from "./host-store.ts";
import { memoryStorage } from "./storage.ts";

const record = (startedAt: number, extra: Record<string, unknown> = {}) => ({
  hostPid: 10,
  claudePid: null,
  socketPath: "/h/x.sock",
  origin: "launch" as const,
  startedAt,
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
