/**
 * The router table (E02 story 2, criterion 8; AD-40 Design Notes): `steer` for holder host
 * (linked idle, linked working/waiting, unlinked), plugin, none (terminal, background, hub)
 * and not live, and the routing of sendMessage, interrupt and stop.
 */
import { describe, expect, it } from "vitest";
import type { SessionRecord } from "../store/sessions.ts";
import { type HostView, route, steerOf } from "./message-router.ts";

type Input = Pick<SessionRecord, "live" | "holder" | "origin" | "state">;

const linked: HostView = {
  expected: false,
  held: true,
  linked: true,
  title: null,
  projectId: "prj_A",
  hostPid: 1,
  claudePid: 2,
  continued: false,
  secondWriterPid: null,
  secondWriterAtMono: 0,
};
const unlinked: HostView = { ...linked, linked: false };

function s(extra: Partial<Input>): Input {
  return { live: true, holder: "none", origin: "cli", state: "idle", ...extra };
}

const NONE = { message: false, interrupt: false, continue: false, stop: false };

describe("message router: steer", () => {
  it.each([
    [
      "host, linked, idle",
      s({ holder: "host", origin: "hub" }),
      linked,
      { message: true, interrupt: false, continue: false, stop: true, reason: null },
    ],
    [
      "host, linked, working",
      s({ holder: "host", origin: "hub", state: "working" }),
      linked,
      { message: true, interrupt: true, continue: false, stop: true, reason: null },
    ],
    [
      "host, linked, waiting",
      s({ holder: "host", origin: "hub", state: "waiting" }),
      linked,
      { message: true, interrupt: true, continue: false, stop: true, reason: null },
    ],
    [
      "host, link lost, host alive",
      s({ holder: "host", origin: "hub", state: "working" }),
      unlinked,
      { ...NONE, reason: "host_unreachable" },
    ],
    [
      "plugin",
      s({ holder: "plugin", origin: "plugin" }),
      undefined,
      { ...NONE, reason: "plugin_route_missing" },
    ],
    ["none, terminal", s({}), undefined, { ...NONE, reason: "terminal_session" }],
    [
      "none, unknown origin",
      s({ origin: "unknown" }),
      undefined,
      { ...NONE, reason: "terminal_session" },
    ],
    [
      "none, background",
      s({ origin: "background" }),
      undefined,
      { ...NONE, reason: "background_session" },
    ],
    [
      "none, hub (unattached after a core restart)",
      s({ origin: "hub" }),
      undefined,
      { ...NONE, reason: "host_unreachable" },
    ],
    [
      "not live",
      s({ live: false, state: "asleep" }),
      undefined,
      { ...NONE, continue: true, reason: "not_live" },
    ],
    [
      "not live hub session",
      s({ live: false, state: "asleep", origin: "hub" }),
      undefined,
      { ...NONE, continue: true, reason: "not_live" },
    ],
  ])("%s", (_name, record, view, steer) => {
    expect(steerOf(record, view)).toEqual(steer);
  });

  it("offers continue only while no registry entry lists a not-live session (E02 story 4)", () => {
    const asleep = s({ live: false, state: "asleep", origin: "plugin" });
    expect(steerOf(asleep, undefined, false)).toEqual({
      ...NONE,
      continue: true,
      reason: "not_live",
    });
    expect(steerOf(asleep, undefined, true)).toEqual({ ...NONE, reason: "not_live" });
    // A live session never offers continue, listed or not.
    expect(steerOf(s({ origin: "plugin", holder: "plugin" }), undefined, true).continue).toBe(
      false,
    );
  });
});

describe("message router: route", () => {
  it("routes host commands to the host channel", () => {
    const working = s({ holder: "host", origin: "hub", state: "working" });
    expect(route("sendMessage", working, linked)).toEqual({ ok: true, channel: "host" });
    expect(route("interrupt", working, linked)).toEqual({ ok: true, channel: "host" });
    expect(route("stop", working, linked)).toEqual({ ok: true, channel: "host" });
  });

  it("refuses an interrupt of an idle host session with session_not_working", () => {
    expect(route("interrupt", s({ holder: "host", origin: "hub" }), linked)).toMatchObject({
      ok: false,
      status: 409,
      code: "session_not_working",
    });
  });

  it("answers unsupported with the steer reason for sessions without a channel", () => {
    for (const [record, reason] of [
      [s({}), "terminal_session"],
      [s({ origin: "background" }), "background_session"],
      [s({ holder: "plugin", origin: "plugin" }), "plugin_route_missing"],
      [s({ origin: "hub" }), "host_unreachable"],
    ] as const) {
      for (const command of ["sendMessage", "interrupt"] as const) {
        expect(route(command, record, undefined)).toEqual({
          ok: false,
          status: 422,
          code: "unsupported",
          message: expect.any(String),
          details: { reason },
        });
      }
    }
    expect(route("sendMessage", s({ holder: "host", origin: "hub" }), unlinked)).toMatchObject({
      status: 422,
      details: { reason: "host_unreachable" },
    });
  });

  it("answers session_not_live for a session no process runs", () => {
    const asleep = s({ live: false, state: "asleep" });
    expect(route("sendMessage", asleep, undefined)).toMatchObject({
      status: 409,
      code: "session_not_live",
    });
    expect(route("interrupt", asleep, undefined)).toMatchObject({
      status: 409,
      code: "session_not_live",
    });
  });

  it("stops only hub-held sessions", () => {
    expect(route("stop", s({}), undefined)).toMatchObject({ status: 409, code: "not_hub_held" });
    expect(route("stop", s({ holder: "plugin" }), undefined)).toMatchObject({
      code: "not_hub_held",
    });
    expect(
      route("stop", s({ live: false, state: "asleep", origin: "hub" }), undefined),
    ).toMatchObject({
      code: "not_hub_held",
    });
    expect(route("stop", s({ holder: "host", origin: "hub" }), unlinked)).toMatchObject({
      status: 502,
      code: "channel_failed",
    });
  });
});
