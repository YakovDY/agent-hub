import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, openStore } from "../../store/db.ts";
import { LoadSampler } from "./load.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");

describe("load sampler", () => {
  let dir: string;
  let db: Db;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-load-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function sampler() {
    const state = {
      now: T0,
      cpu: { user: 5_000_000, system: 1_000_000 },
      live: 3,
      clients: 1,
    };
    const s = new LoadSampler({
      db,
      now: () => state.now,
      cpuUsage: () => ({ ...state.cpu }),
      memoryUsage: () => ({ rss: 120_000_000, heapUsed: 40_000_000 }),
      liveSessions: () => state.live,
      wsClients: () => state.clients,
    });
    return { s, state };
  }

  const rows = () => db.prepare("SELECT * FROM load_samples ORDER BY at").all();

  it("writes the CPU delta since the start, the minute's poll CPU and counts, then resets", () => {
    const { s, state } = sampler();
    // Counted before start: reset by start.
    s.pollRun(500);
    s.start();
    s.stop();
    s.pollRun(120);
    s.pollRun(null);
    s.pollRun(130);
    s.hookEvent();
    s.hookEvent();
    state.now = T0 + 60_000;
    state.cpu = { user: 5_600_000, system: 1_150_000 };
    s.sample();
    state.now = T0 + 120_000;
    state.cpu = { user: 5_700_000, system: 1_150_000 };
    state.live = 10;
    state.clients = 2;
    s.sample();
    expect(rows()).toEqual([
      {
        at: T0 + 60_000,
        cpu_self_ms: 750,
        cpu_poll_ms: 250,
        rss_bytes: 120_000_000,
        heap_used_bytes: 40_000_000,
        live_sessions: 3,
        polls: 3,
        hook_events: 2,
        ws_clients: 1,
      },
      {
        at: T0 + 120_000,
        cpu_self_ms: 100,
        cpu_poll_ms: 0,
        rss_bytes: 120_000_000,
        heap_used_bytes: 40_000_000,
        live_sessions: 10,
        polls: 0,
        hook_events: 0,
        ws_clients: 2,
      },
    ]);
  });

  it("replaces a row at the same time and still resets the counters when the write fails", () => {
    const { s, state } = sampler();
    s.start();
    s.stop();
    s.sample();
    s.pollRun(40);
    s.sample();
    expect(rows()).toEqual([expect.objectContaining({ at: T0, polls: 1, cpu_poll_ms: 40 })]);
    db.exec("ALTER TABLE load_samples RENAME TO load_gone");
    s.hookEvent();
    state.now += 60_000;
    expect(() => s.sample()).toThrow();
    db.exec("ALTER TABLE load_gone RENAME TO load_samples");
    state.now += 60_000;
    s.sample();
    expect(rows().at(-1)).toMatchObject({ hook_events: 0 });
  });
});
