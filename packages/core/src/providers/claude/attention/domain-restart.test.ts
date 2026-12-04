/**
 * Prompts survive restart, wake and hook expiry (E03 story 4, AD-56): open rows are reloaded at
 * boot, the reconcile's `attention` step settles them and re-classifies every non-host channel,
 * and the plugin route `answer_tool` is the capability-gated fallback. The roster is a stub; the
 * responder is a fake that records what it was asked (nothing is ever sent on recovery).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AttentionChannel,
  type AttentionSummary,
  ErrorCodes,
  type EventEnvelope,
  type Session,
} from "@agent-hub/contract";
import type { PermissionRequestFrame, ReadyFrame } from "@agent-hub/contract/host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ChannelOutcome,
  Responder,
  RoutedRequest,
} from "../../actuators/approval-responder.ts";
import type { PluginRoute } from "../../actuators/message-router.ts";
import { EventBus } from "../../events/bus.ts";
import { createLogger } from "../../log.ts";
import { HeldHooks } from "../../providers/claude/hook-ingress/held.ts";
import type { PermissionContent } from "../../providers/claude/hook-ingress/ingress.ts";
import type { HookEventName, HookMeta } from "../../providers/claude/hook-ingress/meta.ts";
import type { ClaudeEntry as RosterEntry } from "../../providers/claude/sessions.ts";
import type { HookSignal, PollSignal, RegistrySignal } from "../../providers/claude/signals.ts";
import { type Db, openStore } from "../../store/db.ts";
import { type AnswerOutcome, AttentionDomain } from "./domain.ts";

const S = "s1";
const INPUT = { command: "touch secret-file.txt" };
const SHA = "a".repeat(64);
const ROUTE_OK: PluginRoute = {
  state: "ok",
  actions: ["interrupt", "send_message", "answer_tool"],
  version: "0.39.2",
};

interface Rec {
  projectId: string;
  holder: string;
  origin: string;
  live: boolean;
  state: string;
  waitingFor: string | null;
  pid: number | null;
}

class FakeResponder implements Responder {
  calls: RoutedRequest[] = [];
  outcome: ChannelOutcome = { kind: "ok" };
  async answer(request: RoutedRequest): Promise<ChannelOutcome> {
    this.calls.push(request);
    return this.outcome;
  }
}

let dir: string;
let db: Db;
let rec: Rec;
let route: PluginRoute | undefined;
let clock: number;
let ids: number;
let responder: FakeResponder;

interface Instance {
  domain: AttentionDomain;
  bus: EventBus;
  events: EventEnvelope[];
  held: HeldHooks;
}

/** One core run over the shared store (the "previous run" and the restarted one). */
function instance(options: { fallback?: boolean } = {}): Instance {
  const bus = new EventBus({ epoch: `ep_${ids}` });
  const events: EventEnvelope[] = [];
  bus.subscribe((event) => events.push(event));
  const held = new HeldHooks();
  const domain: AttentionDomain = new AttentionDomain({
    db,
    bus,
    log: createLogger({ dir: null }),
    roster: {
      entry: (sessionId) =>
        sessionId === S
          ? ({ record: rec, lastStateHookMono: Number.NEGATIVE_INFINITY } as unknown as RosterEntry)
          : undefined,
      wireIfInRoster: (sessionId) =>
        ({ sessionId, attentionCount: domain.count(sessionId) }) as unknown as Session,
    },
    responder,
    desk: () => true,
    deviceName: () => null,
    now: () => clock,
    newId: () => {
      ids += 1;
      return `att_01J9Z3K5V7X8Y9Z0A1B2C3D4E${ids}`;
    },
    held,
    matchWaitMs: 500,
    hookGraceMs: 1000,
    routeOf: () => route,
    pluginAnswerFallback: options.fallback ?? true,
  });
  return { domain, bus, events, held };
}

function hook(event: HookEventName, meta: Partial<HookMeta> = {}): HookSignal {
  return {
    kind: "hook",
    event,
    meta: { hook_event_name: event, session_id: S, ...meta },
    fields: [],
    pid: null,
    at: { wall: clock, mono: clock },
    toolInputSha256: SHA,
  };
}

function content(): PermissionContent {
  return { toolInput: INPUT, suggestions: null, toolInputSha256: SHA };
}

let lastHold = "";

/** The held connection of the last `openHooked` closes (hook expiry or a lost shim). */
function closeHold(run: Instance): void {
  run.domain.connectionClosed(lastHold);
}

/** A matched held `PermissionRequest` of the plugin-held session; returns its `att_` id. */
function openHooked(run: Instance, toolUseId = "toolu_1"): string {
  run.domain.signal(
    hook("PreToolUse", { tool_name: "Bash", tool_use_id: toolUseId, prompt_id: "p1" }),
  );
  const created = run.held.create(() => run.domain.connectionClosed(created.id));
  const verdict = run.domain.holdPermission(
    hook("PermissionRequest", { tool_name: "Bash", prompt_id: "p1" }),
    content(),
    created.id,
  );
  expect(verdict).toBe("hold");
  lastHold = created.id;
  const [open] = run.domain.openSummaries().slice(-1);
  if (!open) throw new Error("not open");
  return open.id;
}

function pollSignal(status: string, waitingFor: string | null, listed = true): PollSignal {
  clock += 5000;
  const stamp = { wall: clock, mono: clock };
  return {
    kind: "poll",
    rows: listed
      ? [{ cwd: "/p", kind: "interactive", startedAt: 0, sessionId: S, status, waitingFor }]
      : [],
    startedAt: stamp,
    endedAt: stamp,
    previousStartedAt: null,
  };
}

function registrySignal(): RegistrySignal {
  return {
    kind: "registry",
    entries: [],
    swttch: "ok",
    at: { wall: clock, mono: clock },
  } as RegistrySignal;
}

function types(run: Instance, type: string): AttentionSummary[] {
  return run.events
    .filter((e) => e.type === type)
    .map((e) => (e.data as { attention: AttentionSummary }).attention);
}

function failed(outcome: AnswerOutcome) {
  if (outcome.ok) throw new Error("accepted");
  return { status: outcome.status, code: outcome.code };
}

function allow(id: string, extra: { suggestionId?: string } = {}) {
  return { attentionId: id, behavior: "allow" as const, deviceId: null, ...extra };
}

function row(id: string) {
  return db.prepare("SELECT * FROM attention_requests WHERE id = ?").get(id) as Record<
    string,
    unknown
  >;
}

beforeEach(async () => {
  vi.useFakeTimers();
  dir = mkdtempSync(join(tmpdir(), "ah-attention-restart-"));
  db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
  db.prepare(
    "INSERT INTO projects (id, root_path, name, color, created_at, updated_at) VALUES ('prj_1', '/p', 'p', '#46A758', 0, 0)",
  ).run();
  db.prepare(
    "INSERT INTO sessions (session_id, project_id, cwd, origin, state, state_since, activity_kind, activity_since, live, holder, first_seen_at, last_activity_at, updated_at) VALUES ('s1', 'prj_1', '/p', 'plugin', 'waiting', 0, 'calling_user', 0, 1, 'plugin', 0, 0, 0)",
  ).run();
  rec = {
    projectId: "prj_1",
    holder: "plugin",
    origin: "plugin",
    live: true,
    state: "waiting",
    waitingFor: "permission_prompt",
    pid: 4242,
  };
  route = ROUTE_OK;
  clock = 1_000_000;
  ids = 0;
  responder = new FakeResponder();
});

afterEach(() => {
  vi.useRealTimers();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("reload and the reconcile's attention step", () => {
  it("a prompt still waiting stays open; channel hook -> none (route off) is announced", () => {
    const before = instance({ fallback: false });
    const id = openHooked(before);
    expect(row(id).input_json).toContain("secret-file");

    const after = instance({ fallback: false });
    expect(after.domain.boot()).toBe(1);
    expect(after.events).toEqual([]);
    clock += 10_000;
    after.domain.signal(pollSignal("waiting", "permission prompt"));
    after.domain.reconcile("start", "ok");
    expect(after.domain.get(id)?.summary).toMatchObject({
      state: "open",
      channel: "none",
      answerable: false,
      answerAt: "phpstorm",
    });
    expect(types(after, "attention.updated")).toHaveLength(1);
    expect(types(after, "attention.resolved")).toEqual([]);
    expect(row(id).channel).toBe("none");
    expect(responder.calls).toEqual([]);
  });

  it("answers the reloaded prompt through the route and drops the stored input", async () => {
    const before = instance();
    const id = openHooked(before);
    const after = instance();
    after.domain.boot();
    after.domain.reconcile("start", "ok");
    expect(after.domain.get(id)?.summary).toMatchObject({ channel: "route", answerable: true });
    const outcome = await after.domain.answer(allow(id));
    expect(outcome.ok).toBe(true);
    expect(responder.calls).toEqual([
      {
        sessionId: S,
        channel: "route",
        hostRequestId: null,
        holdId: null,
        toolUseId: "toolu_1",
        pid: 4242,
        input: INPUT,
      },
    ]);
    expect(row(id)).toMatchObject({
      state: "answered_in_hub",
      detail_json: null,
      input_json: null,
    });
  });

  it("a prompt answered while the core was down is answered_elsewhere by reconcile", () => {
    const before = instance();
    const id = openHooked(before);
    rec.state = "working";
    rec.waitingFor = null;
    const after = instance();
    after.domain.boot();
    after.domain.reconcile("start", "ok");
    expect(after.domain.get(id)).toMatchObject({
      summary: { state: "answered_elsewhere", resolvedBy: "reconcile" },
      detail: null,
    });
    expect(row(id)).toMatchObject({ detail_json: null, input_json: null });
  });

  it("a session waiting for the other kind of wait no longer waits for this request", () => {
    const before = instance();
    const id = openHooked(before);
    rec.waitingFor = "input_needed";
    const after = instance();
    after.domain.boot();
    after.domain.reconcile("start", "ok");
    expect(after.domain.get(id)?.summary).toMatchObject({ state: "answered_elsewhere" });
  });

  it.each([
    ["not live", { live: false }],
    ["asleep", { state: "asleep" }],
    ["ended", { state: "ended" }],
  ])("a session that is %s makes the reloaded prompt gone by reconcile", (_name, change) => {
    const before = instance();
    const id = openHooked(before);
    Object.assign(rec, change);
    const after = instance();
    after.domain.boot();
    after.domain.reconcile("start", "ok");
    expect(after.domain.get(id)).toMatchObject({
      summary: { state: "gone", resolvedBy: "reconcile" },
      detail: null,
    });
    expect(row(id)).toMatchObject({ detail_json: null, input_json: null });
  });

  it("a failed poll keeps the prompt open and re-classified; a later poll applies AD-53", () => {
    const before = instance();
    const id = openHooked(before);
    rec.state = "working";
    rec.waitingFor = null;
    const after = instance();
    after.domain.boot();
    after.domain.reconcile("start", "failed");
    expect(after.domain.get(id)?.summary).toMatchObject({ state: "open", channel: "route" });
    after.domain.signal(pollSignal("busy", null));
    expect(after.domain.get(id)?.summary).toMatchObject({
      state: "answered_elsewhere",
      resolvedBy: "elsewhere",
    });
  });

  it("the poll rules leave a reloaded row alone until the reconcile settles it", () => {
    const before = instance();
    const id = openHooked(before);
    const after = instance();
    after.domain.boot();
    after.domain.signal(pollSignal("busy", null));
    expect(after.domain.get(id)?.summary.state).toBe("open");
    rec.live = false;
    after.domain.signal(pollSignal("busy", null, false));
    expect(after.domain.get(id)?.summary.state).toBe("open");
  });

  it("a row written before migration 0011 (no stored input) never takes a route answer", () => {
    const before = instance();
    const id = openHooked(before);
    db.prepare("UPDATE attention_requests SET input_json = NULL WHERE id = ?").run(id);
    const after = instance();
    after.domain.boot();
    after.domain.reconcile("start", "ok");
    expect(after.domain.get(id)?.summary).toMatchObject({ channel: "none", answerAt: "phpstorm" });
  });

  it("reloaded host rows: the host's replay keeps the id and channel, a dead session is gone", () => {
    rec.holder = "host";
    rec.origin = "hub";
    const before = instance();
    const frame: PermissionRequestFrame = {
      t: "permission.request",
      requestId: "req_1",
      toolUseId: "toolu_h",
      toolName: "Bash",
      agentId: null,
      inputPreview: "{}",
      input: INPUT,
      suggestions: [],
      decisionReason: null,
      at: new Date(clock).toISOString(),
    };
    before.domain.hostPermission(S, frame);
    const id = before.domain.openSummaries()[0]?.id ?? "";

    const after = instance();
    after.domain.boot();
    const readyFrame = {
      t: "ready",
      pending: [frame],
    } as unknown as ReadyFrame;
    after.domain.hostSignal({
      kind: "host",
      sessionId: S,
      frame: readyFrame,
      at: { wall: clock, mono: clock },
    });
    after.domain.reconcile("start", "ok");
    expect(after.domain.get(id)?.summary).toMatchObject({ state: "open", channel: "host" });
    expect(after.events).toEqual([]);

    const dead = instance();
    rec.live = false;
    dead.domain.boot();
    dead.domain.reconcile("start", "ok");
    expect(dead.domain.get(id)?.summary).toMatchObject({ state: "gone", resolvedBy: "reconcile" });
    expect(responder.calls).toEqual([]);
  });
});

describe("re-classification (AD-56)", () => {
  it("hook expiry or a lost connection: hook -> route when eligible, else none; stays open", () => {
    const eligible = instance();
    const id = openHooked(eligible);
    expect(eligible.domain.get(id)?.summary.channel).toBe("hook");
    closeHold(eligible);
    expect(eligible.domain.get(id)?.summary).toMatchObject({ state: "open", channel: "route" });
    expect(types(eligible, "attention.updated").at(-1)).toMatchObject({ channel: "route" });
  });

  it.each<[string, () => void, boolean]>([
    ["no answer_tool capability", () => (route = { ...ROUTE_OK, actions: ["interrupt"] }), false],
    ["version 0.40.0", () => (route = { ...ROUTE_OK, version: "0.40.0" }), false],
    ["unreadable version", () => (route = { ...ROUTE_OK, version: null }), false],
    ["route failing", () => (route = { ...ROUTE_OK, state: "failing", actions: [] }), false],
    ["no route", () => (route = undefined), false],
    ["terminal session", () => (rec.holder = "none"), false],
    ["fallback off", () => {}, false],
    ["all pins hold", () => {}, true],
  ])("route eligibility: %s", (name, change, eligible) => {
    const run = instance({ fallback: name !== "fallback off" });
    const id = openHooked(run);
    change();
    run.domain.reconcile("wake", "ok"); // holdId still set: stays hook
    expect(run.domain.get(id)?.summary.channel).toBe("hook");
    closeHold(run);
    const summary = run.domain.get(id)?.summary;
    expect(summary?.channel).toBe(eligible ? "route" : "none");
    if (!eligible) expect(summary?.answerAt).toBe("phpstorm"); // origin stays plugin
  });

  it("no known toolUseId: channel none, answerAt phpstorm, an answer is 422 and nothing is sent", async () => {
    const run = instance();
    // A PermissionRequest with no matching PreToolUse, its connection lost at once.
    const created = run.held.create(() => run.domain.connectionClosed(created.id));
    run.domain.holdPermission(
      hook("PermissionRequest", { tool_name: "Bash", prompt_id: "p1" }),
      content(),
      created.id,
    );
    run.domain.connectionClosed(created.id);
    const [open] = run.domain.openSummaries();
    expect(open).toMatchObject({ toolUseId: null, channel: "none", answerAt: "phpstorm" });
    expect(failed(await run.domain.answer(allow(open?.id ?? "")))).toEqual({
      status: 422,
      code: ErrorCodes.notAnswerable,
    });
    expect(responder.calls).toEqual([]);
  });

  it("a holder change on a poll signal drops a released route request to none; an answer re-checks", async () => {
    const run = instance();
    const id = openHooked(run);
    closeHold(run);
    expect(run.domain.get(id)?.summary.channel).toBe("route");
    rec.holder = "none";
    run.domain.signal(pollSignal("waiting", "permission prompt"));
    expect(run.domain.get(id)?.summary).toMatchObject({ state: "open", channel: "none" });
    expect(types(run, "attention.updated").at(-1)).toMatchObject({ id, channel: "none" });

    // Back to a route, then the holder changes with no signal in between: the answer re-checks.
    rec.holder = "plugin";
    run.domain.signal(pollSignal("waiting", "permission prompt"));
    expect(run.domain.get(id)?.summary.channel).toBe("route");
    rec.holder = "none";
    expect(failed(await run.domain.answer(allow(id)))).toEqual({
      status: 422,
      code: ErrorCodes.notAnswerable,
    });
    expect(run.domain.get(id)?.summary.channel).toBe("none");
    expect(responder.calls).toEqual([]);
  });

  it("wake keeps a held hook on channel hook and answerable", () => {
    const run = instance();
    const id = openHooked(run);
    run.domain.reconcile("wake", "ok");
    expect(run.domain.get(id)?.summary).toMatchObject({ channel: "hook", answerable: true });
    expect(types(run, "attention.updated")).toEqual([]);
  });

  it("a registry change moves a released request between none and route", () => {
    const { run, id } = (() => {
      const r = instance();
      const i = openHooked(r);
      route = undefined;
      closeHold(r);
      return { run: r, id: i };
    })();
    expect(run.domain.get(id)?.summary.channel).toBe("none");
    route = ROUTE_OK;
    run.domain.signal(registrySignal());
    expect(run.domain.get(id)?.summary.channel).toBe("route");
    route = undefined;
    run.domain.signal(registrySignal());
    expect(run.domain.get(id)?.summary).toMatchObject({ channel: "none", answerAt: "phpstorm" });
    expect(types(run, "attention.updated").map((s) => s.channel)).toEqual<AttentionChannel[]>([
      "none",
      "route",
      "none",
    ]);
  });

  it("terminal and background prompts only show where to answer", () => {
    for (const [holder, origin, at] of [
      ["none", "cli", "terminal"],
      ["none", "background", "background"],
    ] as const) {
      Object.assign(rec, { holder, origin });
      const run = instance();
      const id = openHooked(run);
      closeHold(run);
      expect(run.domain.get(id)?.summary).toMatchObject({ channel: "none", answerAt: at });
      db.prepare("DELETE FROM attention_requests").run();
    }
  });
});

describe("route answers", () => {
  async function routed() {
    const run = instance();
    const id = openHooked(run);
    closeHold(run);
    expect(run.domain.get(id)?.summary.channel).toBe("route");
    return { run, id };
  }

  it("a suggestion on the route is a 400 and the request stays open", async () => {
    const { run, id } = await routed();
    expect(failed(await run.domain.answer(allow(id, { suggestionId: "sug_0" })))).toEqual({
      status: 400,
      code: ErrorCodes.badRequest,
    });
    expect(run.domain.get(id)?.summary.state).toBe("open");
    expect(responder.calls).toEqual([]);
  });

  it("busy keeps the route and the request open (502)", async () => {
    const { run, id } = await routed();
    responder.outcome = { kind: "failed", why: "busy" };
    expect(failed(await run.domain.answer(allow(id)))).toEqual({
      status: 502,
      code: ErrorCodes.channelFailed,
    });
    expect(run.domain.get(id)?.summary).toMatchObject({ state: "open", channel: "route" });
  });

  it("any other route failure switches to none for good (sticky), even after a registry change", async () => {
    const { run, id } = await routed();
    responder.outcome = { kind: "failed", why: "route_failed" };
    expect(failed(await run.domain.answer(allow(id)))).toEqual({
      status: 502,
      code: ErrorCodes.channelFailed,
    });
    expect(run.domain.get(id)?.summary).toMatchObject({
      state: "open",
      channel: "none",
      answerAt: "phpstorm",
    });
    expect(types(run, "attention.updated").at(-1)).toMatchObject({ channel: "none" });
    run.domain.signal(registrySignal());
    expect(run.domain.get(id)?.summary.channel).toBe("none");
    expect(failed(await run.domain.answer(allow(id))).status).toBe(422);
  });

  it("a 404 (not_holding) makes the request gone; the command is 409 already_resolved", async () => {
    const { run, id } = await routed();
    responder.outcome = { kind: "gone", code: "not_holding" };
    expect(failed(await run.domain.answer(allow(id)))).toEqual({
      status: 409,
      code: ErrorCodes.alreadyResolved,
    });
    expect(run.domain.get(id)?.summary.state).toBe("gone");
    expect(row(id)).toMatchObject({ detail_json: null, input_json: null });
  });

  it("a deny goes through the route", async () => {
    const { run, id } = await routed();
    const outcome = await run.domain.answer({
      attentionId: id,
      behavior: "deny",
      message: "no thanks",
      deviceId: null,
    });
    expect(outcome.ok).toBe(true);
    expect(responder.calls[0]?.channel).toBe("route");
  });
});
