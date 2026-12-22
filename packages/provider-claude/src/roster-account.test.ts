/**
 * FB-95: the alert of a failed turn names its cause (host `errorKind`, `StopFailure` `error`),
 * a generic error never replaces it within a turn, and a turn that ends well takes the words
 * "not signed in" off every other session.
 */
import { Session } from "@agent-hub/contract";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import type { ReadyFrame } from "@agent-hub/session-host/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import type { HookEventName, HookMeta } from "./hook-ingress/meta.ts";
import type { HostSignalFrame } from "./signals.ts";

const T0 = Date.parse("2026-12-21T10:00:00.000Z");
const ISO = new Date(T0).toISOString();
const S1 = "0b5f6c2e-1111-4111-8111-111111111111";
const S2 = "0b5f6c2e-2222-4222-8222-222222222222";

function setup() {
  const account = { turnFailed: vi.fn(), turnEndedWell: vi.fn() };
  const roster = claudeRoster({
    roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
    isAlive: () => true,
    hookGraceMs: 1000,
    rosterWindowMs: 48 * 3_600_000,
    membership: new Membership({ realpath: (path) => path }),
    account,
  });
  const clock = { wall: T0, mono: 10_000 };
  const at = () => {
    clock.wall += 10;
    clock.mono += 10;
    return { wall: clock.wall, mono: clock.mono };
  };
  const ready = (sessionId: string, pid: number): ReadyFrame => ({
    t: "ready",
    v: 1,
    hostVersion: "0.1.0",
    sessionId,
    pid,
    claudePid: pid + 1,
    projectRoot: "/w/a",
    cwd: "/w/a",
    origin: "launch",
    startedAt: ISO,
    state: "starting",
    waitingFor: null,
    permissionMode: null,
    model: null,
    pending: [],
    lastTurn: null,
  });
  const h = {
    roster,
    account,
    host(frame: HostSignalFrame, sessionId: string) {
      return roster.apply({ kind: "host", sessionId, frame, at: at() });
    },
    turn(
      sessionId: string,
      phase: "started" | "ended",
      isError: boolean | null = null,
      errorKind?: string | null,
      numTurns: number | null = null,
    ) {
      return h.host(
        {
          t: "turn",
          phase,
          at: ISO,
          resultSubtype: phase === "ended" ? "success" : null,
          isError,
          numTurns,
          ...(errorKind === undefined ? {} : { errorKind }),
        },
        sessionId,
      );
    },
    hook(event: HookEventName, meta: Partial<HookMeta> = {}, sessionId = S1) {
      return roster.apply({
        kind: "hook",
        event,
        meta: { hook_event_name: event, session_id: sessionId, cwd: "/w/a", ...meta } as HookMeta,
        fields: [],
        pid: sessionId === S1 ? 901 : 911,
        at: at(),
      });
    },
    alert(sessionId: string): string | null {
      const wire = roster.wireSession(sessionId);
      return wire ? Session.parse(wire).alert : null;
    },
  };
  for (const [id, pid] of [
    [S1, 900],
    [S2, 910],
  ] as const) {
    roster.expectHost(id, { title: null, projectId: "prj_A" });
    h.host(ready(id, pid), id);
  }
  return h;
}

describe("account alerts (FB-95)", () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => {
    h = setup();
    h.turn(S1, "started");
  });

  it("a host turn names its cause: signed_out, account_problem, or the generic turn_error", () => {
    h.turn(S1, "ended", true, "authentication_failed");
    expect(h.alert(S1)).toBe("signed_out");
    expect(h.account.turnFailed).toHaveBeenCalledWith("signed_out");
    h.turn(S1, "started");
    expect(h.alert(S1)).toBeNull();
    h.turn(S1, "ended", true, "billing_error");
    expect(h.alert(S1)).toBe("account_problem");
    h.turn(S1, "started");
    h.turn(S1, "ended", true, null);
    expect(h.alert(S1)).toBe("turn_error");
    h.turn(S1, "started");
    h.turn(S1, "ended", true); // an old host sends no errorKind
    expect(h.alert(S1)).toBe("turn_error");
  });

  it("a StopFailure hook carries the code too", () => {
    h.hook("StopFailure", { error: "authentication_failed" });
    expect(h.alert(S1)).toBe("signed_out");
    h.hook("UserPromptSubmit");
    expect(h.alert(S1)).toBeNull();
    h.hook("StopFailure", { error: "oauth_org_not_allowed" });
    expect(h.alert(S1)).toBe("account_problem");
    h.hook("UserPromptSubmit");
    h.hook("StopFailure");
    expect(h.alert(S1)).toBe("turn_error");
  });

  it("a generic error never replaces the cause of the same turn, whichever comes first", () => {
    h.hook("StopFailure", { error: "authentication_failed" });
    h.turn(S1, "ended", true); // the host's end, from an old host
    expect(h.alert(S1)).toBe("signed_out");
    h.turn(S1, "started");
    h.turn(S1, "ended", true, "authentication_failed");
    h.hook("StopFailure"); // a hook with no code
    expect(h.alert(S1)).toBe("signed_out");
  });

  it("a turn that ends well takes the account alert off the other sessions", () => {
    h.turn(S1, "ended", true, "authentication_failed");
    h.turn(S2, "started");
    h.turn(S2, "ended", true, "authentication_failed");
    expect(h.alert(S1)).toBe("signed_out");
    expect(h.alert(S2)).toBe("signed_out");
    h.turn(S1, "started");
    const changes = h.turn(S1, "ended", false);
    expect(h.alert(S1)).toBeNull();
    expect(h.alert(S2)).toBe("turn_error");
    expect(h.account.turnEndedWell).toHaveBeenCalled();
    expect(changes.some((c) => c.kind === "session" && c.session.sessionId === S2)).toBe(true);
  });

  it("a main Stop hook does it too; a subagent's Stop and a StopFailure do not", () => {
    h.turn(S2, "started");
    h.turn(S2, "ended", true, "authentication_failed");
    h.hook("Stop", { agent_id: "a1" });
    expect(h.alert(S2)).toBe("signed_out");
    h.hook("StopFailure", { error: "authentication_failed" });
    expect(h.alert(S2)).toBe("signed_out");
    h.hook("Stop");
    expect(h.alert(S2)).toBe("turn_error");
  });

  it("the account check going signed in does the same, with one batch per session", () => {
    h.turn(S1, "ended", true, "authentication_failed");
    h.turn(S2, "started");
    h.turn(S2, "ended", true, "billing_error");
    h.roster.accountSignedIn(T0 + 5000);
    expect(h.alert(S1)).toBe("turn_error");
    expect(h.alert(S2)).toBe("turn_error");
    h.roster.accountSignedIn(T0 + 6000); // nothing left to change
  });

  it("a local command (no model turn) proves nothing and gives the cleared alert back (item 5)", () => {
    h.turn(S1, "ended", true, "authentication_failed");
    h.turn(S2, "started");
    h.turn(S2, "ended", true, "authentication_failed");
    h.account.turnEndedWell.mockClear();
    h.turn(S1, "started");
    expect(h.alert(S1)).toBeNull();
    h.turn(S1, "ended", false, undefined, 0);
    expect(h.alert(S1)).toBe("signed_out");
    expect(h.alert(S2)).toBe("signed_out");
    expect(h.account.turnEndedWell).not.toHaveBeenCalled();
    // The next real turn that ends well does count.
    h.turn(S1, "started");
    h.turn(S1, "ended", false, undefined, 1);
    expect(h.alert(S1)).toBeNull();
    expect(h.alert(S2)).toBe("turn_error");
    expect(h.account.turnEndedWell).toHaveBeenCalled();
  });

  it("the finishing session's own account alert goes too (item 6)", () => {
    h.hook("StopFailure", { error: "authentication_failed" });
    expect(h.alert(S1)).toBe("signed_out");
    h.hook("Stop");
    expect(h.alert(S1)).toBeNull();
  });

  it("a late StopFailure of an earlier prompt, after a newer prompt started, sets nothing (item 6)", () => {
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook("UserPromptSubmit", { prompt_id: "p2" });
    h.hook("StopFailure", { prompt_id: "p1", error: "authentication_failed" });
    expect(h.alert(S1)).toBeNull();
    h.hook("StopFailure", { prompt_id: "p2", error: "authentication_failed" });
    expect(h.alert(S1)).toBe("signed_out");
  });
});
