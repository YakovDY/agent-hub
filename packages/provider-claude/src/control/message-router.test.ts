/**
 * The router table (E02 story 2, criterion 8; AD-40 Design Notes): `steer` for holder host
 * (linked idle, linked working/waiting, unlinked), plugin, none (terminal, background, hub)
 * and not live, and the routing of sendMessage, interrupt and stop.
 */
import type { SteerCapabilities } from "@agent-hub/contract";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
import { describe, expect, it } from "vitest";
import { type HostView, type PluginRoute, route, steerOf } from "./message-router.ts";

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

const NONE = { message: false, interrupt: false, continue: false, stop: false, takeOver: false };

describe("message router: steer", () => {
  it.each([
    [
      "host, linked, idle",
      s({ holder: "host", origin: "hub" }),
      linked,
      {
        message: true,
        interrupt: false,
        continue: false,
        stop: true,
        takeOver: false,
        reason: null,
      },
    ],
    [
      "host, linked, working",
      s({ holder: "host", origin: "hub", state: "working" }),
      linked,
      {
        message: true,
        interrupt: true,
        continue: false,
        stop: true,
        takeOver: false,
        reason: null,
      },
    ],
    [
      "host, linked, waiting",
      s({ holder: "host", origin: "hub", state: "waiting" }),
      linked,
      {
        message: true,
        interrupt: true,
        continue: false,
        stop: true,
        takeOver: false,
        reason: null,
      },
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
    expect(steerOf(record, view)).toMatchObject(steer);
  });

  it("offers continue only while no registry entry lists a not-live session (E02 story 4)", () => {
    const asleep = s({ live: false, state: "asleep", origin: "plugin" });
    expect(steerOf(asleep, undefined, false)).toMatchObject({
      ...NONE,
      continue: true,
      reason: "not_live",
    });
    expect(steerOf(asleep, undefined, true)).toMatchObject({ ...NONE, reason: "not_live" });
    // A live session never offers continue, listed or not.
    expect(steerOf(s({ origin: "plugin", holder: "plugin" }), undefined, true).continue).toBe(
      false,
    );
  });
});

describe("message router: route", () => {
  it("FB-15: a command on a provider session is refused as watch_only", () => {
    const result = route("sendMessage", { ...s({}), provider: "demo" }, undefined);
    expect(result).toMatchObject({ ok: false, status: 422, details: { reason: "watch_only" } });
  });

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

describe("message router: plugin rows (E02 story 5)", () => {
  const ALL = ["interrupt", "send_message", "answer_tool", "activity", "release"];
  const ok = (actions: string[] = ALL): PluginRoute => ({ state: "ok", actions });
  const plugin = (state: Input["state"] = "idle") =>
    s({ holder: "plugin", origin: "plugin", state });

  it.each([
    [
      "listed, idle",
      plugin(),
      ok(),
      {
        message: true,
        interrupt: false,
        continue: false,
        stop: false,
        takeOver: false,
        reason: null,
      },
    ],
    [
      "listed, working",
      plugin("working"),
      ok(),
      {
        message: true,
        interrupt: true,
        continue: false,
        stop: false,
        takeOver: false,
        reason: null,
      },
    ],
    [
      "listed, waiting",
      plugin("waiting"),
      ok(),
      {
        message: true,
        interrupt: true,
        continue: false,
        stop: false,
        takeOver: false,
        reason: null,
      },
    ],
    [
      "interrupt only, working",
      plugin("working"),
      ok(["interrupt"]),
      { ...NONE, interrupt: true, reason: "plugin_route_missing" },
    ],
    [
      "send_message only, working",
      plugin("working"),
      ok(["send_message"]),
      { ...NONE, message: true, reason: null },
    ],
    [
      "capabilities pending",
      plugin("working"),
      { state: "pending", actions: [] },
      { ...NONE, reason: "plugin_route_missing" },
    ],
    [
      "entry without control",
      plugin("working"),
      { state: "missing", actions: [] },
      { ...NONE, reason: "plugin_route_missing" },
    ],
    ["no route known", plugin("working"), undefined, { ...NONE, reason: "plugin_route_missing" }],
    [
      "capabilities failed",
      plugin("working"),
      { state: "failing", actions: [] },
      { ...NONE, reason: "plugin_route_failing" },
    ],
  ] as Array<[string, Input, PluginRoute | undefined, SteerCapabilities]>)(
    "%s",
    (_name, record, plug, steer) => {
      expect(steerOf(record, undefined, true, plug)).toMatchObject(steer);
    },
  );

  it("takeOver (FB-7 part 2): idle, release listed and a pinned route only; false elsewhere", () => {
    const pinned = (actions: string[] = ALL): PluginRoute => ({ ...ok(actions), pinned: true });
    expect(steerOf(plugin(), undefined, true, pinned()).takeOver).toBe(true);
    expect(steerOf(plugin("working"), undefined, true, pinned()).takeOver).toBe(false);
    expect(steerOf(plugin("waiting"), undefined, true, pinned()).takeOver).toBe(false);
    // Not pinned (another series, or a missing pinned action), release not listed, no route.
    expect(steerOf(plugin(), undefined, true, ok()).takeOver).toBe(false);
    expect(steerOf(plugin(), undefined, true, pinned(["send_message"])).takeOver).toBe(false);
    expect(
      steerOf(plugin(), undefined, true, { state: "failing", actions: [], pinned: true }).takeOver,
    ).toBe(false);
    expect(steerOf(plugin(), undefined, true, undefined).takeOver).toBe(false);
    // Other holders and not-live sessions never offer it.
    expect(steerOf(s({}), undefined, false, pinned()).takeOver).toBe(false);
    expect(steerOf(s({ holder: "host", origin: "hub" }), linked, false, pinned()).takeOver).toBe(
      false,
    );
    expect(steerOf(s({ live: false, state: "asleep" }), undefined, false, pinned()).takeOver).toBe(
      false,
    );
  });

  it("a route given for a session the plugin does not hold changes nothing", () => {
    expect(steerOf(s({}), undefined, false, ok())).toMatchObject({
      ...NONE,
      reason: "terminal_session",
    });
    expect(steerOf(s({ origin: "background" }), undefined, false, ok()).reason).toBe(
      "background_session",
    );
  });

  it("routes listed actions to the plugin channel", () => {
    expect(route("sendMessage", plugin(), undefined, ok())).toEqual({
      ok: true,
      channel: "plugin",
    });
    expect(route("interrupt", plugin("working"), undefined, ok())).toEqual({
      ok: true,
      channel: "plugin",
    });
    expect(route("interrupt", plugin("waiting"), undefined, ok())).toEqual({
      ok: true,
      channel: "plugin",
    });
  });

  it("refuses an idle plugin interrupt with session_not_working before any call", () => {
    expect(route("interrupt", plugin(), undefined, ok())).toMatchObject({
      ok: false,
      status: 409,
      code: "session_not_working",
    });
  });

  it("answers unsupported with the plugin reason when the route offers no such action", () => {
    const cases: Array<[Input, PluginRoute | undefined, "sendMessage" | "interrupt", string]> = [
      [plugin(), ok(["interrupt"]), "sendMessage", "plugin_route_missing"],
      [plugin("working"), ok(["send_message"]), "interrupt", "plugin_route_missing"],
      [plugin(), { state: "pending", actions: [] }, "sendMessage", "plugin_route_missing"],
      [plugin(), undefined, "sendMessage", "plugin_route_missing"],
      [plugin("working"), { state: "failing", actions: [] }, "sendMessage", "plugin_route_failing"],
      [plugin("working"), { state: "failing", actions: [] }, "interrupt", "plugin_route_failing"],
    ];
    for (const [record, plug, command, reason] of cases) {
      expect(route(command, record, undefined, plug)).toEqual({
        ok: false,
        status: 422,
        code: "unsupported",
        message: expect.any(String),
        details: { reason },
      });
    }
  });

  it("never stops a plugin session and never routes a not-live one", () => {
    expect(route("stop", plugin("working"), undefined, ok())).toMatchObject({
      code: "not_hub_held",
    });
    expect(
      route("sendMessage", s({ live: false, state: "asleep", origin: "plugin" }), undefined, ok()),
    ).toMatchObject({ status: 409, code: "session_not_live" });
  });
});

describe("message router: model and effort (FB-72)", () => {
  const hostNew: HostView = { ...linked, hostVersion: "0.3.0" };
  const settingsOf = (steer: SteerCapabilities) => ({
    model: steer.model,
    effort: steer.effort,
    reason: steer.settingsReason,
  });

  it("a hosted session of a 0.3.0 host switches both, an older host neither", () => {
    const record = s({ holder: "host", origin: "hub" });
    expect(settingsOf(steerOf(record, hostNew))).toEqual({
      model: true,
      effort: true,
      reason: null,
    });
    expect(settingsOf(steerOf(record, linked))).toEqual({
      model: false,
      effort: false,
      reason: "host_too_old",
    });
    expect(settingsOf(steerOf(record, { ...hostNew, linked: false }))).toEqual({
      model: false,
      effort: false,
      reason: "host_unreachable",
    });
  });

  it("a plugin session lists model (not effort) when its route lists set_model; a terminal one both false", () => {
    const record = s({ holder: "plugin", origin: "plugin" });
    const withSetModel: PluginRoute = {
      state: "ok",
      actions: ["send_message", "set_model", "interrupt", "release"],
      pinned: true,
    };
    expect(settingsOf(steerOf(record, undefined, true, withSetModel))).toEqual({
      model: true,
      effort: false,
      reason: "plugin_no_effort",
    });
    const without: PluginRoute = { state: "ok", actions: ["send_message"], pinned: true };
    expect(settingsOf(steerOf(record, undefined, true, without))).toEqual({
      model: false,
      effort: false,
      reason: "plugin_no_set_model",
    });
    expect(
      settingsOf(steerOf(record, undefined, true, { state: "failing", actions: [], pinned: true })),
    ).toMatchObject({ model: false, reason: "plugin_route_failing" });
    expect(settingsOf(steerOf(s({}), undefined))).toEqual({
      model: false,
      effort: false,
      reason: "terminal_session",
    });
  });

  it("a resting session offers both for the continue, unless a plugin may hold it", () => {
    const asleep = s({ live: false });
    expect(settingsOf(steerOf(asleep, undefined, false))).toEqual({
      model: true,
      effort: true,
      reason: null,
    });
    expect(settingsOf(steerOf(asleep, undefined, true)).model).toBe(false);
  });

  it("routes setModel to a 0.3.0 host only", () => {
    const record = s({ holder: "host", origin: "hub" });
    expect(route("setModel", record, hostNew)).toEqual({ ok: true, channel: "host" });
    expect(route("setModel", record, linked)).toMatchObject({ ok: false, status: 422 });
    const plugin = s({ holder: "plugin", origin: "plugin" });
    expect(route("setModel", plugin, undefined)).toMatchObject({ ok: false, status: 422 });
    const listed: PluginRoute = { state: "ok", actions: ["set_model"], pinned: true };
    expect(route("setModel", plugin, undefined, listed)).toEqual({ ok: true, channel: "plugin" });
    expect(
      route("setModel", plugin, undefined, { state: "failing", actions: [], pinned: true }),
    ).toMatchObject({ ok: false, status: 422 });
    expect(route("setModel", s({ live: false }), undefined)).toMatchObject({
      ok: false,
      status: 409,
    });
  });
});
