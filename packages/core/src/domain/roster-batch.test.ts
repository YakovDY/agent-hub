/** FB-49 P4b-1: `Roster.applyBatch`, the extra `ProviderUpsert` fields and `recordsOf`. */
import { beforeEach, describe, expect, it } from "vitest";
import { Membership } from "./membership.ts";
import { Roster } from "./roster.ts";

const T0 = Date.parse("2026-12-16T10:00:00.000Z");
const at = (wall = T0) => ({ wall, mono: wall });

let roster: Roster;
beforeEach(() => {
  roster = new Roster({
    roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
    rosterWindowMs: 48 * 3_600_000,
    membership: new Membership({ realpath: (path) => path }),
  });
});

const first = (id: string, extra = {}) => ({
  kind: "upsert" as const,
  sessionId: `demo:${id}`,
  data: { cwd: "/w/a", state: "working" as const, ...extra },
});

describe("applyBatch", () => {
  it("runs every item with one shared finish: one change per session", () => {
    const changes = roster.applyBatch(
      "demo",
      [
        first("a"),
        first("b"),
        { kind: "upsert", sessionId: "demo:a", data: { title: "A" } },
        { kind: "ended", sessionId: "demo:b", data: { state: "asleep" } },
      ],
      at(),
    );
    const sessions = changes.filter((c) => c.kind === "session");
    expect(sessions.map((c) => c.record.sessionId)).toEqual(["demo:a", "demo:b"]);
    expect(roster.wireSession("demo:a")).toMatchObject({ title: "A", state: "working" });
    expect(roster.wireSession("demo:b")).toMatchObject({ state: "asleep", live: false });
  });

  it("leaves no trace for a session outside every root or a first item without cwd", () => {
    const changes = roster.applyBatch(
      "demo",
      [
        { kind: "upsert", sessionId: "demo:x", data: { cwd: "/elsewhere", state: "idle" } },
        { kind: "upsert", sessionId: "demo:y", data: { title: "no cwd" } },
        { kind: "ended", sessionId: "demo:z", data: { state: "asleep" } },
      ],
      at(),
    );
    expect(changes).toEqual([]);
    expect(roster.size).toBe(0);
  });
});

describe("applyBatch with a throwing item (P4b-3)", () => {
  it("applies the other items, finishes, and reports the failed session", () => {
    const failed: Array<[string, unknown]> = [];
    const boom = new Error("boom");
    const changes = roster.applyBatch(
      "demo",
      [
        first("a"),
        {
          ...first("b"),
          apply: () => {
            throw boom;
          },
        },
        first("c"),
      ],
      at(),
      (sessionId, error) => failed.push([sessionId, error]),
    );
    expect(failed).toEqual([["demo:b", boom]]);
    const ids = changes.filter((c) => c.kind === "session").map((c) => c.record.sessionId);
    expect(ids).toContain("demo:a");
    expect(ids).toContain("demo:c");
    expect(roster.wireSession("demo:a")).toMatchObject({ state: "working" });
    expect(roster.wireSession("demo:c")).toMatchObject({ state: "working" });
  });

  it("still throws nothing without an onError callback", () => {
    const changes = roster.applyBatch(
      "demo",
      [
        {
          ...first("b"),
          apply: () => {
            throw new Error("x");
          },
        },
        first("c"),
      ],
      at(),
    );
    expect(changes.some((c) => c.kind === "session" && c.record.sessionId === "demo:c")).toBe(true);
  });
});

describe("explicit fields of a provider upsert", () => {
  it("stores explicit times instead of the derived ones, and `at` replaces the receive time", () => {
    roster.applyBatch("demo", [first("a", { at: T0 - 5000 })], at());
    expect(roster.entry("demo:a")?.record).toMatchObject({
      stateSince: T0 - 5000,
      lastActivityAt: T0 - 5000,
    });
    roster.applyBatch(
      "demo",
      [
        {
          kind: "upsert",
          sessionId: "demo:a",
          data: {
            state: "idle",
            at: T0 - 1000,
            stateSince: T0 - 4000,
            activitySince: T0 - 3000,
            lastActivityAt: T0 - 2000,
            lastTurnEndAt: T0 - 1500,
          },
        },
      ],
      at(),
    );
    expect(roster.entry("demo:a")?.record).toMatchObject({
      stateSince: T0 - 4000,
      activitySince: T0 - 3000,
      lastActivityAt: T0 - 2000,
      lastTurnEndAt: T0 - 1500,
    });
  });

  it("without the new fields derives times from the receive time as before", () => {
    roster.applyBatch("demo", [first("a")], at(T0 + 10));
    expect(roster.entry("demo:a")?.record).toMatchObject({
      stateSince: T0 + 10,
      lastActivityAt: T0 + 10,
      alert: null,
      kind: null,
      prompted: true,
    });
  });

  it("writes alert, kind, background and prompted, and clears the nullable ones by null", () => {
    roster.applyBatch(
      "demo",
      [
        first("a", {
          alert: "turn_error",
          alertAt: T0,
          kind: "background",
          backgroundId: "bg1",
          backgroundState: "running",
          prompted: false,
        }),
      ],
      at(),
    );
    expect(roster.wireSession("demo:a")).toMatchObject({
      alert: "turn_error",
      backgroundId: "bg1",
      backgroundState: "running",
    });
    expect(roster.entry("demo:a")?.record).toMatchObject({ kind: "background", prompted: false });
    roster.applyBatch(
      "demo",
      [
        {
          kind: "upsert",
          sessionId: "demo:a",
          data: { alert: null, alertAt: null, kind: null, backgroundId: null, prompted: false },
        },
      ],
      at(),
    );
    expect(roster.entry("demo:a")?.record).toMatchObject({
      alert: null,
      alertAt: null,
      kind: null,
      backgroundId: null,
      prompted: false,
    });
  });

  it("removed: ghosts a not-live session once, ignores a live one, and false clears it", () => {
    roster.applyBatch("demo", [first("a", { live: false, state: "asleep" })], at());
    const hide = roster.applyBatch(
      "demo",
      [{ kind: "upsert", sessionId: "demo:a", data: { removed: true } }],
      at(T0 + 1),
    );
    expect(roster.entry("demo:a")?.record.removedAt).toBe(T0 + 1);
    expect(hide.filter((c) => c.kind === "removed")).toEqual([
      expect.objectContaining({ sessionId: "demo:a", reason: "aged_out" }),
    ]);
    roster.applyBatch(
      "demo",
      [{ kind: "upsert", sessionId: "demo:a", data: { removed: false } }],
      at(),
    );
    expect(roster.entry("demo:a")?.record.removedAt).toBeNull();
    roster.applyBatch("demo", [first("b")], at());
    roster.applyBatch(
      "demo",
      [{ kind: "upsert", sessionId: "demo:b", data: { removed: true } }],
      at(),
    );
    expect(roster.entry("demo:b")?.record.removedAt).toBeNull();
  });
});

describe("recordsOf", () => {
  it("copies only the provider's own records", () => {
    roster.applyBatch("demo", [first("a")], at());
    roster.applyBatch("other", [{ ...first("o"), sessionId: "other:o" }], at());
    const records = roster.recordsOf("demo");
    expect(records.map((r) => r.sessionId)).toEqual(["demo:a"]);
    const [copy] = records;
    if (copy) copy.title = "changed";
    expect(roster.entry("demo:a")?.record.title).toBeNull();
  });
});
