import { describe, expect, it } from "vitest";
import { MapStorage, memoryStorage, type StorageEmit } from "./storage.ts";

describe("MapStorage", () => {
  it("fills from welcome, sees its own writes at once and emits them", () => {
    const sent: Array<[string, unknown]> = [];
    const emit: StorageEmit = (ev, data) => sent.push([ev, data]);
    const storage = new MapStorage(emit);
    storage.load({ usage: { a: 1 }, "host/s2": { x: 1 } });
    expect(storage.get("usage")).toEqual({ a: 1 });
    expect(storage.keys("host/")).toEqual(["host/s2"]);
    storage.put("host/s1", { y: 2 });
    expect(storage.keys("host/")).toEqual(["host/s1", "host/s2"]);
    expect(storage.get("host/s1")).toEqual({ y: 2 });
    storage.delete("host/s2");
    expect(storage.get("host/s2")).toBeUndefined();
    storage.delete("host/s2");
    expect(sent).toEqual([
      ["storage.put", { key: "host/s1", value: { y: 2 } }],
      ["storage.delete", { key: "host/s2" }],
    ]);
  });

  it("memoryStorage keeps everything local", () => {
    const storage = memoryStorage({ k: 1 });
    storage.put("j", 2);
    expect(storage.keys("")).toEqual(["j", "k"]);
  });
});
