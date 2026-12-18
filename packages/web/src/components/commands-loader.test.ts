/** FB-84: the composer's command loading: none is not kept, changes still refetch, one GET at a time. */
import type { SessionCommands } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { CommandsLoader } from "./commands-loader.ts";

const cmd = (name: string) => ({
  name,
  description: "",
  kind: "project" as const,
  terminalOnly: false,
});
const answer = (source: SessionCommands["source"], names: string[] = []): SessionCommands => ({
  source,
  fetchedAt: source === "none" ? null : "2026-12-18T10:00:00.000Z",
  commands: names.map(cmd),
});

function setup() {
  const queue: Array<(v: SessionCommands | Error) => void> = [];
  const shown: string[][] = [];
  const loading: boolean[] = [];
  const loader = new CommandsLoader(
    () =>
      new Promise<SessionCommands>((resolve, reject) =>
        queue.push((v) => (v instanceof Error ? reject(v) : resolve(v))),
      ),
    { commands: (l) => shown.push(l.map((c) => c.name)), loading: (b) => loading.push(b) },
  );
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { loader, queue, shown, loading, settle };
}

describe("CommandsLoader", () => {
  it("does not keep a none answer: the next want asks again", async () => {
    const t = setup();
    t.loader.want();
    t.queue[0]?.(answer("none"));
    await t.settle();
    expect(t.loader.loaded).toBe(false);
    t.loader.want();
    expect(t.queue).toHaveLength(2);
    t.queue[1]?.(answer("listing", ["a"]));
    await t.settle();
    expect(t.loader.loaded).toBe(true);
    t.loader.want();
    expect(t.queue).toHaveLength(2);
  });

  it("a commands.changed after a none answer still refetches", async () => {
    const t = setup();
    t.loader.want();
    t.queue[0]?.(answer("none"));
    await t.settle();
    t.loader.changed();
    expect(t.queue).toHaveLength(2);
  });

  it("ignores a change before any request was made", () => {
    const t = setup();
    t.loader.changed();
    expect(t.queue).toHaveLength(0);
  });

  it("makes no second GET while one is pending, and asks once more for a change during it", async () => {
    const t = setup();
    t.loader.want();
    t.loader.want();
    expect(t.queue).toHaveLength(1);
    t.loader.changed();
    t.loader.changed();
    expect(t.queue).toHaveLength(1);
    t.queue[0]?.(answer("listing", ["a"]));
    await t.settle();
    expect(t.queue).toHaveLength(2);
    t.queue[1]?.(answer("listing", ["a", "b"]));
    await t.settle();
    expect(t.shown.at(-1)).toEqual(["a", "b"]);
    expect(t.queue).toHaveLength(2);
  });

  it("a failed GET is asked for again on the next want; a reset drops a late answer", async () => {
    const t = setup();
    t.loader.want();
    t.queue[0]?.(new Error("net"));
    await t.settle();
    t.loader.want();
    expect(t.queue).toHaveLength(2);
    t.loader.reset();
    t.queue[1]?.(answer("listing", ["late"]));
    await t.settle();
    expect(t.shown.flat()).not.toContain("late");
  });
});
