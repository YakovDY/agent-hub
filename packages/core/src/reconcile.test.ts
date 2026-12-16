/**
 * The core's generic reconcile (AD-17, FB-49 P4): hold the bus, the plugins' share through
 * `reconcilePlugins` with the remaining budget, then subagents → attention (with the folded poll)
 * → waits, `onBegin`/`onFinish` around them, release with one resync. Claude's own steps (rescan,
 * poll retry, probe, hosts) are tested with their plugin in `packages/provider-claude`.
 */
import { describe, expect, it } from "vitest";
import { systemClock } from "./domain/clock.ts";
import { EventBus } from "./events/bus.ts";
import { createLogger } from "./log.ts";
import { type ReconcilePoll, Reconciler, type ReconcilerOptions } from "./reconcile.ts";

function build(overrides: Partial<ReconcilerOptions> = {}) {
  const lines: string[] = [];
  const log = createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => lines.push(l) });
  const bus = new EventBus({ epoch: "ep_TEST" });
  const order: string[] = [];
  const releases: string[] = [];
  bus.onControl((reason) => releases.push(reason));
  const reconciler = new Reconciler({
    bus,
    clock: systemClock,
    log,
    reconcileSubagents: () => order.push("subagents"),
    closeWaits: () => order.push("waits"),
    ...overrides,
  });
  return { reconciler, bus, order, releases, events: () => lines.map((l) => JSON.parse(l)) };
}

describe("Reconciler (generic)", () => {
  it("runs the plugins' share with the budget, then subagents, attention (poll) and waits", async () => {
    const seen: Array<[string, number]> = [];
    const { reconciler, order, releases, bus } = build({
      reconcilePlugins: async (trigger, budgetMs) => {
        order.push(`plugins:${trigger}`);
        seen.push([trigger, budgetMs]);
        expect(bus.held).toBe(true);
        return "ok";
      },
      reconcileAttention: (trigger, poll) => order.push(`attention:${trigger}:${poll}`),
    });
    const result = await reconciler.run("start");
    expect(order).toEqual(["plugins:start", "subagents", "attention:start:ok", "waits"]);
    expect(seen[0]?.[1]).toBeGreaterThan(4000);
    expect(seen[0]?.[1]).toBeLessThanOrEqual(5000);
    expect(result).toMatchObject({ trigger: "start", poll: "ok" });
    expect(releases).toEqual(["reconcile"]);
    expect(bus.held).toBe(false);
  });

  it("settles without plugins as a skipped poll, and a failing plugin step is logged by name", async () => {
    const none = build({ reconcileAttention: (_t, poll) => none.order.push(`attention:${poll}`) });
    expect(await none.reconciler.run("wake")).toMatchObject({ poll: "skipped" });
    expect(none.order).toEqual(["subagents", "attention:skipped", "waits"]);

    const failing = build({
      reconcilePlugins: async () => {
        throw new TypeError("boom /secret");
      },
    });
    const poll: ReconcilePoll = (await failing.reconciler.run("start"))?.poll ?? "ok";
    expect(poll).toBe("skipped");
    expect(failing.events().filter((e) => e.event === "reconcile_step_failed")).toEqual([
      expect.objectContaining({ step: "plugins", name: "TypeError" }),
    ]);
    expect(JSON.stringify(failing.events())).not.toContain("secret");
    expect(failing.releases).toEqual(["reconcile"]);
  });
});
