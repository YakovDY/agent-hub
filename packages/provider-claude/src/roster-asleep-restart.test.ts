/**
 * FB-88 part 2: a hub-hosted session that stopped idle (`idle_stop`) stays in the roster as
 * asleep across core restarts for the project's sleep setting; only the sleep sweep (after its
 * turn end was seen, or when it never had one) takes it out. Nothing else on the load path
 * (window, ghost rule, ignored folders, history join) hides it.
 */

import { Membership } from "@agent-hub/core/internal/domain/membership";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
import type { ReadyFrame } from "@agent-hub/session-host/protocol";
import { describe, expect, it } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";

const H = 3_600_000;
const T0 = Date.parse("2026-12-17T14:30:00.000Z");
const S1 = "f9ed277d-bd95-418f-92e1-413c9648eb54";
const ISO = new Date(T0).toISOString();

function build(sleepSweepMs: number | null) {
  return claudeRoster({
    roots: () => [
      {
        projectId: "prj_A",
        rootPath: "/w/a",
        ignoredFolders: ["sandbox", ".claude/worktrees"],
        sleepSweepMs,
      },
    ],
    isAlive: () => false,
    hookGraceMs: 1000,
    rosterWindowMs: 24 * H,
    historyMs: 90 * 24 * H,
    membership: new Membership({ realpath: (path) => path }),
  });
}

/** A hub session through the real rows: continue, one turn, idle stop. Returns the stored row. */
function idleStopped(turn: boolean): SessionRecord {
  const roster = build(2 * H);
  let wall = T0;
  const at = () => {
    wall += 10;
    return { wall, mono: wall - T0 };
  };
  roster.expectHost(S1, { title: "E2E title", projectId: "prj_A" });
  const ready: ReadyFrame = {
    t: "ready",
    v: 1,
    hostVersion: "0.1.0",
    sessionId: S1,
    pid: 900,
    claudePid: 901,
    projectRoot: "/w/a",
    cwd: "/w/a",
    origin: "continue",
    startedAt: ISO,
    state: "idle",
    waitingFor: null,
    permissionMode: null,
    model: null,
    pending: [],
    lastTurn: null,
  };
  const send = (frame: never) => roster.apply({ kind: "host", sessionId: S1, frame, at: at() });
  send(ready as never);
  if (turn) {
    send({
      t: "turn",
      phase: "started",
      at: ISO,
      resultSubtype: null,
      isError: null,
      numTurns: null,
    } as never);
    send({
      t: "turn",
      phase: "ended",
      at: ISO,
      resultSubtype: "success",
      isError: false,
      numTurns: 1,
    } as never);
  }
  wall += 2 * H;
  send({ t: "exiting", reason: "idle_stop", code: 0, at: ISO } as never);
  const record = roster.entry(S1)?.record;
  if (!record) throw new Error("no session");
  // The session was launched earlier by the hub; a continue keeps that origin.
  return { ...record, origin: "hub" };
}

describe("FB-88 part 2: an idle-stopped hub session across core restarts", () => {
  for (const turn of [true, false]) {
    it(`stays in the roster after restarts (turn ${turn}); the sweep takes it only once seen`, () => {
      const stored = idleStopped(turn);
      expect(stored).toMatchObject({
        live: false,
        state: "asleep",
        origin: "hub",
        removedAt: null,
      });
      const stoppedAt = stored.stateSince;
      // Four restarts over three hours: each loads the row into a new roster and snapshots.
      for (const hours of [2.05, 2.3, 2.7, 3]) {
        const now = stoppedAt + hours * H;
        const roster = build(2 * H);
        roster.load([{ ...stored }], now);
        expect(roster.isInRoster(S1, now)).toBe(true);
        const swept = roster.sweepAsleep(now, () => 0);
        if (turn) {
          // The turn end is unseen: the sweep keeps it, so the sidebar still lists it.
          expect(swept).toEqual([]);
          expect(roster.rosterSessions(now).map((s) => s.sessionId)).toEqual([S1]);
        } else {
          // Never had a turn: past the project's 2 h setting the sweep removes it (by design).
          expect(swept).toHaveLength(1);
        }
      }
      if (turn) {
        const now = stoppedAt + 3 * H;
        const roster = build(2 * H);
        roster.load([{ ...stored }], now);
        roster.markSeen(S1, null);
        expect(roster.sweepAsleep(now, () => 0)).toHaveLength(1);
        expect(roster.rosterSessions(now)).toEqual([]);
      }
    });
  }

  it("with a 24 h or never setting it stays inside the window", () => {
    const stored = idleStopped(false);
    for (const setting of [null, 24 * H]) {
      const now = stored.stateSince + 5 * H;
      const roster = build(setting);
      roster.load([{ ...stored }], now);
      expect(roster.sweepAsleep(now, () => 0)).toEqual([]);
      expect(roster.rosterSessions(now).map((s) => s.sessionId)).toEqual([S1]);
    }
  });
});
