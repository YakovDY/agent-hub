import { describe, expect, it } from "vitest";
import { WatchRouter } from "./watch-router.ts";

function rig() {
  const notes: string[] = [];
  const where = new Map<string, string>();
  const router = new WatchRouter({
    resolve: (id) => where.get(id) ?? "claude",
    note: (provider, id, on) => notes.push(`${provider}:${id}:${on ? "on" : "off"}`),
  });
  return { router, notes, where };
}

describe("WatchRouter (FB-49 P14)", () => {
  it("sends the note to the provider the session resolves to, and the stop to the same one", () => {
    const { router, notes, where } = rig();
    where.set("ref:s1", "ref");
    router.watch("ref:s1", true);
    router.watch("ref:s1", false);
    expect(notes).toEqual(["ref:ref:s1:on", "ref:ref:s1:off"]);
    expect(router.providerOf("ref:s1")).toBeUndefined();
  });

  it("moves the watch when the session's provider resolves differently later", () => {
    const { router, notes, where } = rig();
    router.watch("ref:s1", true);
    expect(notes).toEqual(["claude:ref:s1:on"]);
    where.set("ref:s1", "ref");
    router.reresolve();
    expect(notes.slice(1)).toEqual(["claude:ref:s1:off", "ref:ref:s1:on"]);
    router.reresolve();
    expect(notes.length).toBe(3);
    expect(router.providerOf("ref:s1")).toBe("ref");
  });
});
