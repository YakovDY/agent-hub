/**
 * FB-110: who a session's permission mode is believed from: a linked host that reports it, else
 * the main agent's hooks (not a late one right after a switch of the hub), and nothing for a
 * process that may be a new one.
 */
import { Membership } from "@agent-hub/core/internal/domain/membership";
import type { ReadyFrame } from "@agent-hub/session-host/protocol";
import { describe, expect, it } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import type { HookEventName, HookMeta } from "./hook-ingress/meta.ts";
import { PermissionModes } from "./permission-modes.ts";
import { LATE_HOOK_MS } from "./sessions.ts";
import type { HostSignalFrame } from "./signals.ts";
import { memoryStorage, type PluginStorage } from "./storage.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "0b5f6c2e-1111-4111-8111-111111111111";
const PID = 901;

function setup(storage: PluginStorage = memoryStorage()) {
  const modes = new PermissionModes(storage);
  const roster = claudeRoster({
    roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
    isAlive: () => true,
    hookGraceMs: 1000,
    rosterWindowMs: 48 * 3_600_000,
    membership: new Membership({ realpath: (path) => path }),
    modes,
  });
  const clock = { wall: T0, mono: 10_000 };
  const at = (ms = 10) => {
    clock.wall += ms;
    clock.mono += ms;
    return { wall: clock.wall, mono: clock.mono };
  };
  return {
    roster,
    modes,
    wait: (ms: number) => void at(ms),
    hook(event: HookEventName, meta: Partial<HookMeta> = {}, pid = PID) {
      roster.apply({
        kind: "hook",
        event,
        meta: { session_id: S1, cwd: "/w/a", ...meta } as HookMeta,
        fields: [],
        pid,
        at: at(),
      });
    },
    host(frame: HostSignalFrame) {
      roster.apply({ kind: "host", sessionId: S1, frame, at: at() });
    },
    switched(mode: string | null) {
      roster.apply({ kind: "mode", sessionId: S1, mode, switched: true, at: at() });
    },
    poll(rows: Array<Partial<AgentRow>>) {
      const startedAt = at();
      roster.apply({
        kind: "poll",
        rows: rows.map(
          (row) =>
            ({
              cwd: "/w/a",
              kind: "interactive",
              startedAt: T0 - 1000,
              pid: PID,
              sessionId: S1,
              status: "idle",
              ...row,
            }) as AgentRow,
        ),
        startedAt,
        endedAt: at(),
      });
    },
    mode: () => roster.wireSession(S1)?.permissionMode ?? null,
    record: () => {
      const entry = roster.entry(S1);
      if (!entry) throw new Error("no session");
      return entry.record;
    },
  };
}

function ready(extra: Partial<ReadyFrame> = {}): HostSignalFrame {
  return {
    t: "ready",
    v: 1,
    hostVersion: "0.6.0",
    sessionId: S1,
    pid: 900,
    claudePid: PID,
    projectRoot: "/w/a",
    cwd: "/w/a",
    origin: "launch",
    startedAt: new Date(T0).toISOString(),
    state: "idle",
    waitingFor: null,
    permissionMode: "plan",
    model: null,
    pending: [],
    lastTurn: null,
    ...extra,
  };
}

const launch = (h: ReturnType<typeof setup>, extra: Partial<ReadyFrame> = {}) => {
  h.roster.expectHost(S1, { title: null, projectId: "prj_A" });
  h.host(ready(extra));
};
const ended: HostSignalFrame = {
  t: "exiting",
  reason: "stop_command",
  code: 0,
  at: new Date(T0).toISOString(),
};

describe("a session with a host that reports its mode", () => {
  it("ignores hooks, a late one too", () => {
    const h = setup();
    launch(h);
    h.hook("UserPromptSubmit", { permission_mode: "acceptEdits" });
    expect(h.mode()).toBe("plan");
    h.switched("acceptEdits");
    h.wait(LATE_HOOK_MS + 1);
    h.hook("PostToolUse", { permission_mode: "plan" });
    expect(h.mode()).toBe("acceptEdits");
  });

  it("an older host leaves the mode to hooks and does not bring the launch's back", () => {
    const h = setup();
    launch(h, { hostVersion: "0.5.0" });
    h.hook("UserPromptSubmit", { permission_mode: "acceptEdits" });
    expect(h.mode()).toBe("acceptEdits");
    h.host(ready({ hostVersion: "0.5.0" }));
    expect(h.mode()).toBe("acceptEdits");
  });
});

describe("a late hook after a switch of the hub", () => {
  function held() {
    const h = setup();
    h.poll([{}]);
    h.hook("UserPromptSubmit", { permission_mode: "default" });
    h.switched("plan");
    return h;
  }

  it("does not undo it, and a later hook is believed again", () => {
    const h = held();
    h.hook("PostToolUse", { permission_mode: "default" });
    expect(h.mode()).toBe("plan");
    h.wait(LATE_HOOK_MS);
    h.hook("Stop", { permission_mode: "acceptEdits" });
    expect(h.mode()).toBe("acceptEdits");
  });

  it("counts from the last switch, also one to the mode already held", () => {
    const h = held();
    h.wait(LATE_HOOK_MS);
    h.switched("plan");
    h.hook("PostToolUse", { permission_mode: "default" });
    expect(h.mode()).toBe("plan");
  });
});

describe("a hook dropped inside the window", () => {
  function held() {
    const h = setup();
    h.poll([{}]);
    h.hook("UserPromptSubmit", { permission_mode: "default" });
    h.switched("plan");
    return h;
  }

  it("is applied by the next tick after the window when nothing newer came", () => {
    const h = held();
    h.hook("PostToolUse", { permission_mode: "acceptEdits" });
    h.poll([{}]);
    expect(h.mode()).toBe("plan");
    h.wait(LATE_HOOK_MS);
    h.poll([{}]);
    expect(h.mode()).toBe("acceptEdits");
    expect(h.modes.get(S1)).toBe("acceptEdits");
  });

  it("makes the mode unknown when it names the one from before the switch", () => {
    const h = held();
    h.hook("PostToolUse", { permission_mode: "default" });
    h.wait(LATE_HOOK_MS);
    h.poll([{}]);
    expect(h.mode()).toBeNull();
    expect(h.modes.get(S1)).toBeNull();
  });

  it("is forgotten after a newer hook or a newer switch", () => {
    const h = held();
    h.hook("PostToolUse", { permission_mode: "acceptEdits" });
    h.hook("PostToolUse", { permission_mode: "plan" });
    h.wait(LATE_HOOK_MS);
    h.poll([{}]);
    expect(h.mode()).toBe("plan");
    h.switched("auto");
    h.hook("PostToolUse", { permission_mode: "plan" });
    h.switched("auto");
    h.wait(LATE_HOOK_MS);
    h.poll([{}]);
    expect(h.mode()).toBe("auto");
  });
});

describe("a switch nobody confirms", () => {
  it("leaves the mode unknown and unwritten until a hook names one", () => {
    const h = setup();
    h.poll([{}]);
    h.hook("UserPromptSubmit", { permission_mode: "plan" });
    h.switched(null);
    expect(h.mode()).toBeNull();
    expect(h.modes.get(S1)).toBeNull();
    h.wait(LATE_HOOK_MS);
    h.hook("Stop", { permission_mode: "acceptEdits" });
    expect(h.mode()).toBe("acceptEdits");
  });
});

describe("a process that may be a new one", () => {
  const atRest = (h: ReturnType<typeof setup>) => {
    launch(h);
    h.host(ended);
    expect(h.mode()).toBe("plan");
    expect(h.record().live).toBe(false);
  };

  it("a hub session resumed in a terminal loses the old mode until a hook names one", () => {
    const h = setup();
    atRest(h);
    expect(h.record().origin).toBe("hub");
    h.hook("SessionStart", { source: "resume" }, 950);
    expect(h.mode()).toBeNull();
    h.hook("UserPromptSubmit", { permission_mode: "default" }, 950);
    expect(h.mode()).toBe("default");
  });

  it("a poll revival by another process is unknown; a start with no work gives it back", () => {
    const h = setup();
    atRest(h);
    h.wait(60_000);
    h.poll([{ pid: 950, startedAt: T0 + 30_000 }]);
    expect(h.mode()).toBeNull();
    h.hook("SessionEnd", {}, 950);
    expect(h.mode()).toBe("plan");
  });

  it("a revival of the same process keeps it", () => {
    const h = setup();
    h.poll([{}]);
    h.hook("UserPromptSubmit", { permission_mode: "plan" });
    h.wait(10);
    h.poll([]);
    h.poll([]);
    expect(h.record().live).toBe(false);
    h.poll([{}]);
    expect(h.mode()).toBe("plan");
  });

  it("a live row under another PID is a new process", () => {
    const h = setup();
    h.poll([{}]);
    h.hook("UserPromptSubmit", { permission_mode: "plan" });
    h.poll([{ pid: 950 }]);
    expect(h.mode()).toBeNull();
  });

  it("after a core restart a running session is unknown and a resting one keeps its mode", () => {
    for (const live of [true, false]) {
      const storage = memoryStorage();
      const before = setup(storage);
      before.poll([{}]);
      before.hook("UserPromptSubmit", { permission_mode: "plan" });
      if (!live) before.hook("SessionEnd");
      const after = setup(storage);
      after.roster.load([{ ...before.record() }], T0 + 1000);
      expect(after.mode()).toBe(live ? null : "plan");
      // Unknown erases nothing: the session ends without a word, and at rest it shows again.
      if (live) {
        after.poll([]);
        after.poll([]);
        expect(after.mode()).toBe("plan");
      }
    }
  });

  it("a host that does not know the mode after a relink leaves it unknown", () => {
    const h = setup();
    launch(h);
    h.host(ready({ permissionMode: null }));
    expect(h.mode()).toBeNull();
    expect(h.modes.get(S1)).toBeNull();
  });
});
