import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventEnvelope } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CENSUS_META_KEY, HookCensus } from "../adapters/hook-ingress/census.ts";
import type { HookEventName } from "../adapters/hook-ingress/meta.ts";
import { EventBus } from "../events/bus.ts";
import { createLogger } from "../log.ts";
import { type Db, getMeta, openStore } from "../store/db.ts";
import { insertProject } from "../store/projects.ts";
import { Membership } from "./membership.ts";
import { Roster } from "./roster.ts";
import { applyAndCommit, HOOK_HEALTH_EVERY_MS, type RosterSink } from "./roster-sink.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";

describe("roster sink: hook changes", () => {
  let dir: string;
  let db: Db;
  let sink: RosterSink;
  let events: EventEnvelope[];
  let pollSoon: number;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-sink-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
    insertProject(db, {
      id: "prj_A",
      rootPath: "/w/a",
      name: "a",
      color: "#E5484D",
      paletteIndex: 0,
      createdAt: T0,
      updatedAt: T0,
    });
    const bus = new EventBus({ epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5" });
    events = [];
    bus.subscribe((event) => events.push(event));
    const log = createLogger({ dir: null });
    pollSoon = 0;
    sink = {
      roster: new Roster({
        roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
        isAlive: () => true,
        hookGraceMs: 1000,
        rosterWindowMs: 48 * 3_600_000,
        membership: new Membership({ realpath: (path) => path }),
      }),
      db,
      bus,
      log,
      census: new HookCensus(db, log),
      onPollSoon: () => {
        pollSoon += 1;
      },
    };
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function hook(event: HookEventName, atMs: number, extra: Record<string, string> = {}) {
    const meta = { hook_event_name: event, session_id: S1, cwd: "/w/a", ...extra };
    return applyAndCommit(sink, {
      kind: "hook",
      event,
      meta,
      fields: Object.keys(meta),
      pid: 4242,
      at: { wall: T0 + atMs, mono: 1000 + atMs },
    });
  }

  const healthEvents = () =>
    events
      .filter((e) => e.type === "health.updated")
      .map((e) => (e.data as { health: { lastHookAt: string | null } }).health.lastHookAt);

  it("publishes lastHookAt for the first hook, then once it is a minute newer", () => {
    hook("SessionStart", 0);
    hook("UserPromptSubmit", 30_000, { prompt_id: "p" });
    hook("Notification", HOOK_HEALTH_EVERY_MS - 1, { notification_type: "x" });
    expect(healthEvents()).toEqual([new Date(T0).toISOString()]);
    hook("Notification", HOOK_HEALTH_EVERY_MS, { notification_type: "x" });
    expect(healthEvents()).toEqual([
      new Date(T0).toISOString(),
      new Date(T0 + HOOK_HEALTH_EVERY_MS).toISOString(),
    ]);
  });

  it("writes the session through, feeds the census and asks the poller for a poll", () => {
    hook("SessionStart", 0, { source: "startup" });
    hook("PermissionRequest", 10);
    expect(pollSoon).toBe(1);
    const row = db.prepare("SELECT state, waiting_for, last_hook_at FROM sessions").get();
    expect(row).toEqual({
      state: "waiting",
      waiting_for: "permission_prompt",
      last_hook_at: T0 + 10,
    });
    expect(JSON.parse(getMeta(db, CENSUS_META_KEY) ?? "{}")).toEqual({
      PermissionRequest: ["cwd", "hook_event_name", "session_id"],
      SessionStart: ["cwd", "hook_event_name", "session_id", "source"],
    });
    expect(events.map((e) => e.type)).toEqual([
      "session.added",
      "health.updated",
      "session.updated",
    ]);
  });

  it("logs a failing poll request by name and still returns the changes", () => {
    const lines: string[] = [];
    sink.log = createLogger({ dir: null, stderr: (l) => lines.push(l) });
    sink.onPollSoon = () => {
      throw new Error("boom /secret");
    };
    hook("SessionStart", 0);
    expect(hook("Notification", 10, { notification_type: "idle_prompt" }).length).toBeGreaterThan(
      0,
    );
    expect(lines.join("")).toContain("poll_soon_failed");
    expect(lines.join("")).not.toContain("secret");
  });
});
