/**
 * FB-49 P12: the one consumer of a plugin's attention, subagent and turn events (capability
 * rules, containment of failures, the end of a session, a plugin or a capability).
 */
import type { ProviderCapabilities } from "@agent-hub/contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginTurns } from "../domain/plugin-turns.ts";
import type { PluginSubagents } from "../domain/watchdog/plugin-subagents.ts";
import type { Logger } from "../log.ts";
import { PluginEvents } from "./plugin-events.ts";

const SES = "ref:s1";

describe("PluginEvents", () => {
  let warns: Array<[string, unknown]>;
  let errors: Array<[string, unknown]>;
  let caps: ProviderCapabilities | null;
  let own: boolean;
  let sub: Record<string, ReturnType<typeof vi.fn>>;
  let turns: Record<string, ReturnType<typeof vi.fn>>;
  let connected: number;
  let events: PluginEvents;

  const log = {
    debug() {},
    info() {},
    stderrOnly() {},
    warn: (m: string, f: unknown) => warns.push([m, f]),
    error: (m: string, f: unknown) => errors.push([m, f]),
  } as unknown as Logger;

  const full = (extra: Record<string, unknown> = {}): ProviderCapabilities =>
    ({
      attention: { permission: true, question: true },
      subagents: { watchdog: { signs: ["event"] } },
      message: true,
      ...extra,
    }) as unknown as ProviderCapabilities;

  const open = (kind = "permission") => ({
    sessionId: SES,
    key: "k1",
    kind,
    toolName: "Edit",
    answerable: true,
    detail: { inputText: "x", suggestions: [], questions: [] },
  });

  beforeEach(() => {
    warns = [];
    errors = [];
    caps = full();
    own = false;
    connected = 0;
    sub = {
      upsert: vi.fn(),
      sign: vi.fn(),
      sessionGone: vi.fn(),
      sessionLive: vi.fn(),
      providerGone: vi.fn(),
      watchdogGone: vi.fn(),
    };
    turns = { started: vi.fn(), ended: vi.fn(), composed: vi.fn(), sessionGone: vi.fn() };
    events = new PluginEvents({
      log,
      hasOwnProducer: () => own,
      capabilities: () => caps,
      roster: {
        entry: () => ({ record: { provider: "ref", live: true, projectId: "p" } }) as never,
        isInRoster: () => true,
      },
      requests: {
        connect: () => {
          connected += 1;
          return {
            provider: "ref",
            open: vi.fn(),
            row: () => undefined,
            keys: () => [],
            ofSession: () => [],
            resolve: vi.fn(),
            reopenCandidate: () => null,
          } as never;
        },
      },
      subagents: sub as unknown as PluginSubagents,
      turns: turns as unknown as PluginTurns,
    });
  });

  it("routes subagent and turn events to their halves", () => {
    events.onEvent("ref", "subagent.upsert", { sessionId: SES, agentId: "a", state: "running" });
    events.onEvent("ref", "subagent.sign", {
      sessionId: SES,
      agentId: "a",
      kind: "event",
      at: "x",
    });
    events.onEvent("ref", "turn.started", { sessionId: SES, at: "t", promptHash: "h" });
    events.onEvent("ref", "turn.ended", { sessionId: SES, at: "t" });
    expect(sub.upsert).toHaveBeenCalledOnce();
    expect(sub.sign).toHaveBeenCalledOnce();
    expect(turns.started).toHaveBeenCalledWith("ref", SES, "t", "h");
    expect(turns.ended).toHaveBeenCalledWith("ref", SES, "t");
  });

  it("drops an event whose capability is not declared: one log line, nothing delivered", () => {
    caps = full({ attention: undefined, subagents: undefined });
    for (let i = 0; i < 3; i += 1) {
      events.onEvent("ref", "attention.open", open());
      events.onEvent("ref", "subagent.upsert", { sessionId: SES, agentId: "a", state: "running" });
    }
    expect(connected).toBe(0);
    expect(sub.upsert).not.toHaveBeenCalled();
    expect(warns).toHaveLength(2);
    expect(JSON.stringify(warns)).not.toContain("k1");
  });

  it("an attention kind the plugin does not declare is dropped", () => {
    caps = full({ attention: { permission: true } });
    events.onEvent("ref", "attention.open", open("question"));
    expect(warns).toEqual([
      [
        "provider_event_dropped",
        { provider: "ref", ev: "attention.open", code: "capability_absent" },
      ],
    ]);
  });

  it("ignores requests of a provider with its own producer and events of a plugin that is off", () => {
    own = true;
    events.onEvent("ref", "attention.open", open());
    expect(connected).toBe(0);
    own = false;
    caps = null;
    events.onEvent("ref", "turn.ended", { sessionId: SES, at: "t" });
    events.onEvent("ref", "conversation.changed" as never, {});
    expect(turns.ended).not.toHaveBeenCalled();
  });

  it("turns and composed messages are the core's also beside an own producer", () => {
    own = true;
    events.onEvent("ref", "turn.ended", { sessionId: SES, at: "t", mark: false });
    expect(turns.ended).toHaveBeenCalledWith("ref", SES, "t", false);
    events.onEvent("ref", "message.composed", {
      sessionId: SES,
      hubMessageId: "msg_1",
      promptHash: "h",
    });
    expect(turns.composed).toHaveBeenCalledWith("ref", SES, "msg_1", "h");
  });

  it("an exception hurts only that event: logged with a name, never content", () => {
    turns.ended?.mockImplementation(() => {
      throw new TypeError("secret content");
    });
    expect(() => events.onEvent("ref", "turn.ended", { sessionId: SES, at: "t" })).not.toThrow();
    expect(errors).toEqual([
      ["provider_event_failed", { provider: "ref", ev: "turn.ended", name: "TypeError" }],
    ]);
    events.onEvent("ref", "turn.started", { sessionId: SES, at: "t" });
    expect(turns.started).toHaveBeenCalled();
  });

  it("a session that is not live ends its subagents and turn memory; a live one republishes or asks again", () => {
    events.sessionsCommitted("ref", [
      { kind: "session", record: { sessionId: SES, live: false } },
      { kind: "session", event: "added", record: { sessionId: "ref:s2", live: true } },
      { kind: "session", event: "updated", record: { sessionId: "ref:s3", live: true } },
      { kind: "hookSeen" },
    ]);
    expect(sub.sessionGone).toHaveBeenCalledWith(SES);
    expect(turns.sessionGone).toHaveBeenCalledWith(SES);
    expect(sub.sessionLive).toHaveBeenCalledWith("ref:s2", true);
    expect(sub.sessionLive).toHaveBeenCalledWith("ref:s3", false);
  });

  it("keeps the requests of a computer that is away when its sessions fall asleep, and ends the rest", () => {
    const resolve = vi.fn();
    let away = true;
    const machine = new PluginEvents({
      log,
      hasOwnProducer: () => false,
      capabilities: () => full(),
      roster: {
        entry: () => ({ record: { provider: "ref", live: true, projectId: "p" } }) as never,
        isInRoster: () => true,
      },
      requests: {
        connect: () =>
          ({
            open: vi.fn(),
            row: () => undefined,
            keys: () => [],
            ofSession: () => ["k1"],
            resolve,
            reopenCandidate: () => null,
          }) as never,
      },
      subagents: sub as unknown as PluginSubagents,
      turns: turns as unknown as PluginTurns,
      away: () => away,
    });
    machine.onEvent("ref", "attention.open", open());
    const asleep = [{ kind: "session", record: { sessionId: SES, live: false } }];
    machine.sessionsCommitted("ref", asleep);
    expect(resolve).not.toHaveBeenCalled();
    expect(sub.sessionGone).toHaveBeenCalledWith(SES);
    expect(turns.sessionGone).toHaveBeenCalledWith(SES);
    away = false;
    machine.sessionsCommitted("ref", asleep);
    expect(resolve).toHaveBeenCalledWith("k1", { state: "gone", resolvedBy: "session_end" });
  });

  it("a withdrawn capability ends what the plugin held", () => {
    events.onEvent("ref", "attention.open", open());
    expect(connected).toBe(1);
    events.providerUpdated("ref", full({ subagents: undefined }) as never);
    expect(sub.providerGone).toHaveBeenCalledWith("ref");
    sub.providerGone?.mockClear();
    events.providerUpdated("ref", full());
    expect(sub.providerGone).not.toHaveBeenCalled();
  });

  it("a provider with its own producer is not touched by commits, off or updates", () => {
    own = true;
    events.sessionsCommitted("ref", [{ kind: "session", record: { sessionId: SES, live: false } }]);
    events.providerOff("ref");
    events.providerUpdated("ref", full({ subagents: undefined }) as never);
    expect(sub.sessionGone).not.toHaveBeenCalled();
    expect(sub.providerGone).not.toHaveBeenCalled();
  });
});
