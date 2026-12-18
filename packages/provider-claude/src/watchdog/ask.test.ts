/**
 * E04 story 3 (AD-66) at the domain level: the pure ask rule and text, then the manual and the
 * automatic ask through the test API on a hub-launched session (fake session host, so the
 * router sees a linked host), injected clock and a scripted sender. One test per requirement and
 * per row of the plan's I/O matrix; the requirement number is in the test name.
 */

import { insertWatchdogEvent, loadEpisodes } from "@agent-hub/core/internal/store/watchdog-events";
import { afterEach, describe, expect, it } from "vitest";
import { type AskHarness, createAskHarness } from "../../../core/test/support/ask-harness.ts";
import type { AskOutcome } from "./domain.ts";
import { type AskInput, askDecision, askText } from "./model.ts";

const OK: AskOutcome = { ok: true, delivery: "host", messageId: "msg_test" };
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A scripted sender: every text it was given, and an optional answer or gate per call. */
function scripted(answer: (n: number) => AskOutcome | Promise<AskOutcome> = () => OK) {
  const sent: string[] = [];
  return {
    sent,
    send: async (_sessionId: string, text: string): Promise<AskOutcome> => {
      sent.push(text);
      return answer(sent.length);
    },
  };
}

const base: AskInput = {
  origin: "manual",
  shape: "background",
  state: "silent",
  episodeAsked: false,
  inFlight: false,
  live: true,
  sessionState: "idle",
  turnEnded: false,
  steer: { message: true, reason: null },
  openAgentCall: false,
  fgSibling: false,
  autoAsk: true,
  afterReconcile: false,
  capLeft: 5,
};

describe("askDecision (AD-66)", () => {
  const reason = (input: Partial<AskInput>) => {
    const decision = askDecision({ ...base, ...input });
    return decision.ok ? null : decision.reason;
  };

  it("allows a silent or flagged background subagent of an idle or working parent", () => {
    expect(askDecision(base)).toEqual({ ok: true });
    expect(askDecision({ ...base, state: "flagged_stuck" })).toEqual({ ok: true });
    expect(askDecision({ ...base, sessionState: "working" })).toEqual({ ok: true });
  });

  it("follows the decision order, first hit wins", () => {
    expect(reason({ live: false })).toBe("session_not_live");
    expect(reason({ sessionState: "asleep" })).toBe("session_not_live");
    expect(reason({ sessionState: "ended" })).toBe("session_not_live");
    expect(reason({ shape: "foreground" })).toBe("parent_in_subagent_call");
    expect(reason({ shape: "unknown" })).toBe("parent_in_subagent_call");
    expect(reason({ state: "running" })).toBe("not_silent");
    expect(reason({ state: "finished" })).toBe("not_silent");
    expect(reason({ episodeAsked: true })).toBe("already_asked");
    expect(reason({ inFlight: true })).toBe("already_asked");
    expect(reason({ steer: { message: false, reason: "terminal_session" } })).toBe(
      "no_message_channel",
    );
    expect(reason({ sessionState: "waiting" })).toBe("parent_busy");
    expect(reason({ openAgentCall: true })).toBe("parent_busy");
    expect(reason({ fgSibling: true })).toBe("parent_busy");
    // Earlier rows win over later ones.
    expect(reason({ live: false, shape: "foreground", state: "running" })).toBe("session_not_live");
    expect(reason({ shape: "foreground", state: "running" })).toBe("parent_in_subagent_call");
    expect(reason({ state: "running", episodeAsked: true })).toBe("not_silent");
  });

  it("names the router's reason for no_message_channel", () => {
    expect(askDecision({ ...base, steer: { message: false, reason: "terminal_session" } })).toEqual(
      { ok: false, reason: "no_message_channel", steerReason: "terminal_session" },
    );
  });

  it("automatic: off first, then the same rows, restart, cap, and a working parent defers", () => {
    const auto = (input: Partial<AskInput>) => askDecision({ ...base, origin: "auto", ...input });
    expect(auto({ autoAsk: false, live: false })).toMatchObject({ reason: "auto_ask_off" });
    expect(auto({ live: false })).toMatchObject({ reason: "session_not_live" });
    expect(auto({ shape: "foreground" })).toMatchObject({ reason: "parent_in_subagent_call" });
    expect(auto({ sessionState: "waiting" })).toMatchObject({ reason: "parent_busy" });
    expect(auto({ sessionState: "waiting" })).not.toHaveProperty("defer");
    expect(auto({ afterReconcile: true, capLeft: 0 })).toMatchObject({ reason: "after_restart" });
    expect(auto({ capLeft: 0 })).toMatchObject({ reason: "daily_cap" });
    expect(auto({ sessionState: "working" })).toEqual({
      ok: false,
      reason: "parent_busy",
      defer: true,
    });
    // A host session stays `working` while a background subagent runs: a turn that ended counts as idle.
    expect(auto({ sessionState: "working", turnEnded: true })).toEqual({ ok: true });
    expect(auto({})).toEqual({ ok: true });
    // A manual ask is neither capped nor held back by a restart.
    expect(askDecision({ ...base, capLeft: 0, afterReconcile: true, autoAsk: false })).toEqual({
      ok: true,
    });
  });
});

describe("askText (req 8)", () => {
  const at = new Date(2026, 11, 3, 9, 5).getTime();

  it("is the fixed AD-66 line with only the type, the local start time and the minutes", () => {
    expect(
      askText({ agentType: "general-purpose", startedAt: at, silentMs: 7 * 60_000 + 59_000 }),
    ).toBe(
      "agent-hub status check: your background agent general-purpose (started 09:05) has shown no activity for 7 min. Check on it with your own tools and reply in one line; change nothing else. Answer in the language of this conversation's previous messages.",
    );
  });

  it("shows at least 1 min, strips control characters and cuts the type to 128", () => {
    expect(askText({ agentType: "a\u0000b\nc\u007fd", startedAt: at, silentMs: 100 })).toContain(
      "agent abcd (started 09:05) has shown no activity for 1 min.",
    );
    const long = askText({ agentType: "x".repeat(300), startedAt: at, silentMs: 60_000 });
    expect(long).toContain(`agent ${"x".repeat(128)} (started`);
    expect(long).not.toContain("x".repeat(129));
  });
});

describe("watchdog status ask", () => {
  let h: AskHarness;
  afterEach(async () => {
    await h?.close();
    h = undefined as never;
  });

  /** A silent background subagent `a1` of an idle parent (silent after 20 s). */
  async function silentAgent(
    options: Parameters<typeof createAskHarness>[0] = {},
    wait = 15_000,
  ): Promise<void> {
    h = await createAskHarness(options);
    h.startAgent("a1");
    h.agentTool("a1", "t1");
    h.hook("Stop");
    expect(h.api.roster.entry(h.sessionId)?.record.state).toBe("idle");
    if (wait > 0) {
      h.tick(wait);
    }
  }

  const askRows = () => h.asksRows();

  it("req 1: a manual ask sends the fixed text, records ask_sent manual and the metric, and leaves the silence clock", async () => {
    const s = scripted();
    await silentAgent({ send: s.send });
    const before = h.one("a1");
    expect(before).toMatchObject({ state: "silent", ask: { possible: true, reason: null } });
    const outcome = await h.api.watchdog.askStatus(h.sessionId, "a1");
    expect(outcome).toEqual(OK);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatch(
      /^agent-hub status check: your background agent general-purpose \(started \d\d:\d\d\) has shown no activity for 1 min\. Check on it with your own tools and reply in one line; change nothing else\. Answer in the language of this conversation's previous messages\.$/,
    );
    const after = h.one("a1");
    expect(after.state).toBe("status_asked");
    expect(after.lastSignAt).toBe(before.lastSignAt);
    expect(after.silentSince).toBe(before.silentSince);
    expect(after.episode?.askedAt).not.toBeNull();
    expect(after.ask).toEqual({ possible: false, reason: "already_asked" });
    const row = h.logRows().find((r) => r.kind === "ask_sent");
    expect(row).toMatchObject({
      agentId: "a1",
      episodeId: before.episode?.episodeId,
      fromState: "silent",
      toState: "status_asked",
      detail: { origin: "manual", channel: "host" },
    });
    expect(askRows()).toEqual([
      expect.objectContaining({ session_id: h.sessionId, origin: "manual", detail: "host" }),
    ]);
    // The ask and the parent's reply turn are no sign of life: the flag still comes on time.
    h.hook("UserPromptSubmit");
    h.hook("Stop");
    h.tick(15_000);
    expect(h.one("a1").state).toBe("flagged_stuck");
    expect(h.one("a1").episode?.askedAt).not.toBeNull();
  });

  it("req 1: the plugin route's channel is logged as route", async () => {
    const s = scripted(() => ({ ok: true, delivery: "plugin", messageId: "msg_p" }));
    await silentAgent({ send: s.send });
    await h.api.watchdog.askStatus(h.sessionId, "a1");
    expect(h.logRows().find((r) => r.kind === "ask_sent")?.detail).toEqual({
      origin: "manual",
      channel: "route",
    });
    expect(askRows()[0]).toMatchObject({ origin: "manual", detail: "plugin" });
  });

  it("req 1: a flagged subagent can be asked and stays flagged", async () => {
    const s = scripted();
    await silentAgent({ send: s.send }, 30_000);
    expect(h.one("a1").state).toBe("flagged_stuck");
    expect(h.one("a1").ask.possible).toBe(true);
    expect((await h.api.watchdog.askStatus(h.sessionId, "a1")).ok).toBe(true);
    expect(h.one("a1")).toMatchObject({
      state: "flagged_stuck",
      ask: { possible: false, reason: "already_asked" },
    });
    expect(h.logRows().find((r) => r.kind === "ask_sent")).toMatchObject({
      fromState: "flagged_stuck",
      toState: "flagged_stuck",
    });
  });

  it("req 1: a refused send records nothing and leaves the episode askable", async () => {
    let n = 0;
    const s = scripted(() => {
      n += 1;
      return n === 1
        ? { ok: false, status: 409, code: "channel_busy", message: "busy" }
        : { ok: false, status: 502, code: "channel_failed", message: "down" };
    });
    await silentAgent({ send: s.send });
    expect(await h.api.watchdog.askStatus(h.sessionId, "a1")).toMatchObject({
      ok: false,
      status: 409,
      code: "channel_busy",
    });
    expect(await h.api.watchdog.askStatus(h.sessionId, "a1")).toMatchObject({
      ok: false,
      status: 502,
      code: "channel_failed",
    });
    expect(h.kinds()).not.toContain("ask_sent");
    expect(askRows()).toEqual([]);
    expect(h.one("a1")).toMatchObject({ state: "silent", ask: { possible: true } });
  });

  it("req 2: a silent foreground or unknown subagent is refused and never asked automatically", async () => {
    const s = scripted();
    h = await createAskHarness({ send: s.send, config: { autoAsk: true } });
    h.startAgent("fg", { background: false });
    h.agentTool("fg", "t1");
    h.hook("Stop");
    h.tick(20_000);
    expect(h.one("fg")).toMatchObject({
      shape: "foreground",
      state: "silent",
      ask: { possible: false, reason: "parent_in_subagent_call" },
    });
    expect(await h.api.watchdog.askStatus(h.sessionId, "fg")).toMatchObject({
      ok: false,
      status: 422,
      code: "ask_not_possible",
      details: { reason: "parent_in_subagent_call" },
    });
    h.tick(10_000); // flag
    expect(h.one("fg").state).toBe("flagged_stuck");
    expect(s.sent).toEqual([]);
    const skipped = h.logRows().filter((r) => r.kind === "ask_skipped");
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({
      reason: "parent_in_subagent_call",
      detail: { origin: "auto" },
    });
    expect(h.one("fg").episode?.askSkipped).toBe("parent_in_subagent_call");
  });

  it("req 3: one automatic ask at askMs, flag at flagMs, daily_cap in the second episode, manual still accepted", async () => {
    const s = scripted();
    h = await createAskHarness({ send: s.send, config: { autoAsk: true, askDailyCap: 1 } });
    h.startAgent("a1");
    h.agentTool("a1", "t1");
    h.hook("Stop");
    h.tick(10_000);
    expect(h.one("a1").state).toBe("running");
    h.tick(10_000); // 20 s: silent, due, sent
    await flush();
    expect(s.sent).toHaveLength(1);
    expect(h.one("a1")).toMatchObject({ state: "status_asked" });
    expect(h.logRows().find((r) => r.kind === "ask_sent")).toMatchObject({
      fromState: "silent",
      toState: "status_asked",
      detail: { origin: "auto", channel: "host" },
    });
    h.tick(10_000); // 30 s
    expect(h.one("a1").state).toBe("flagged_stuck");
    h.tick(10_000);
    await flush();
    expect(s.sent).toHaveLength(1); // once per episode
    // Episode 2.
    h.agentHook("PostToolUse", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    expect(h.one("a1").state).toBe("running");
    h.agentTool("a1", "t2");
    h.tick(10_000);
    h.tick(10_000);
    await flush();
    expect(s.sent).toHaveLength(1);
    expect(h.one("a1").episode?.askSkipped).toBe("daily_cap");
    h.tick(10_000);
    expect(h.one("a1").state).toBe("flagged_stuck");
    const skipped = h.logRows().filter((r) => r.kind === "ask_skipped");
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ reason: "daily_cap", detail: { origin: "auto" } });
    // A manual ask is not capped.
    expect((await h.api.watchdog.askStatus(h.sessionId, "a1")).ok).toBe(true);
    expect(s.sent).toHaveLength(2);
    expect(askRows().map((r) => r.origin)).toEqual(["auto", "manual"]);
    // Metric: episode 1 asked and flagged, episode 2 flagged not_asked (it was asked after).
    expect(h.silenceRows().map((r) => `${r.origin}:${r.detail}`)).toEqual([
      "flagged:asked",
      "flagged:not_asked",
    ]);
  });

  it("req 4: by default no automatic ask goes and the episode logs ask_skipped auto_ask_off once", async () => {
    const s = scripted();
    h = await createAskHarness({ send: s.send });
    h.startAgent("a1");
    h.agentTool("a1", "t1");
    h.hook("Stop");
    h.tick(10_000);
    h.tick(10_000);
    h.tick(10_000);
    h.tick(10_000);
    await flush();
    expect(h.one("a1").state).toBe("flagged_stuck");
    expect(s.sent).toEqual([]);
    const skipped = h.logRows().filter((r) => r.kind === "ask_skipped");
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ reason: "auto_ask_off", detail: { origin: "auto" } });
    expect(h.one("a1").episode?.askSkipped).toBe("auto_ask_off");
    // The manual ask is allowed with automatic off.
    expect(h.one("a1").ask.possible).toBe(true);
  });

  it("req 5: a session that is no longer live is never asked; the command is refused session_not_live", async () => {
    const s = scripted();
    await silentAgent({ send: s.send, config: { autoAsk: true } }, 15_000);
    expect(h.one("a1").state).toBe("silent");
    const stopped = await h.client.command("sessions.stop", {
      commandId: (await import("../../../core/test/support/device-client.ts")).newCommandId(),
      sessionId: h.sessionId,
    });
    expect(stopped.status).toBe(200);
    const deadline = Date.now() + 5000;
    while (h.api.roster.entry(h.sessionId)?.record.live) {
      if (Date.now() > deadline) throw new Error("session never ended");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    h.tick(30_000);
    await flush();
    expect(s.sent).toEqual([]);
    expect(await h.api.watchdog.askStatus(h.sessionId, "a1")).toMatchObject({
      ok: false,
      status: 409,
      code: "session_not_live",
    });
  });

  it("req 5: a reconcile never asks, and the first silence after it gets ask_skipped after_restart", async () => {
    const s = scripted();
    await silentAgent({ send: s.send, config: { autoAsk: true } }, 15_000);
    expect(h.one("a1").state).toBe("silent");
    h.api.watchdog.reconcile();
    await flush();
    expect(s.sent).toEqual([]);
    expect(h.one("a1")).toMatchObject({ state: "running", episode: { outcome: "reset" } });
    h.tick(10_000);
    h.tick(10_000); // silent and due
    await flush();
    expect(s.sent).toEqual([]);
    expect(h.one("a1").episode?.askSkipped).toBe("after_restart");
    h.tick(10_000);
    expect(h.one("a1").state).toBe("flagged_stuck"); // a full flagMs of fresh silence
    expect(s.sent).toEqual([]);
    expect(h.logRows().filter((r) => r.kind === "ask_skipped")).toHaveLength(1);
    // A real sign of life ends the restart rule: the next episode is asked.
    h.agentHook("PostToolUse", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    h.agentTool("a1", "t2");
    h.tick(10_000);
    h.tick(10_000);
    await flush();
    expect(s.sent).toHaveLength(1);
    expect(h.one("a1").state).toBe("status_asked");
  });

  it("req 7: a parent waiting for the user is neither asked nor skipped silently (parent_busy)", async () => {
    const s = scripted();
    await silentAgent({ send: s.send, config: { autoAsk: true } }, 0);
    h.hook("PermissionRequest", { tool_name: "Bash" });
    expect(h.api.roster.entry(h.sessionId)?.record.state).toBe("waiting");
    h.tick(20_000);
    await flush();
    expect(s.sent).toEqual([]);
    expect(h.one("a1").ask).toEqual({ possible: false, reason: "parent_busy" });
    expect(await h.api.watchdog.askStatus(h.sessionId, "a1")).toMatchObject({
      ok: false,
      status: 422,
      code: "ask_not_possible",
      details: { reason: "parent_busy" },
    });
    expect(h.logRows().filter((r) => r.kind === "ask_skipped")).toEqual([
      expect.objectContaining({ reason: "parent_busy" }),
    ]);
  });

  it("req 7: while the parent works the manual ask is accepted and the automatic one waits for idle", async () => {
    const s = scripted();
    await silentAgent({ send: s.send, config: { autoAsk: true } }, 0);
    h.hook("UserPromptSubmit"); // the parent works
    expect(h.api.roster.entry(h.sessionId)?.record.state).toBe("working");
    h.tick(20_000); // silent and due, but the parent works
    await flush();
    expect(h.one("a1").state).toBe("silent");
    expect(s.sent).toEqual([]);
    expect(h.kinds()).not.toContain("ask_skipped");
    expect(h.one("a1").ask).toEqual({ possible: true, reason: null });
    h.hook("Stop"); // idle: re-checked on the next evaluation, before the flag
    h.tick(5_000);
    await flush();
    expect(s.sent).toHaveLength(1);
    expect(h.one("a1").state).toBe("status_asked");
    expect(h.logRows().find((r) => r.kind === "ask_sent")?.detail).toMatchObject({
      origin: "auto",
    });
    // Once one ask went in the episode a second is refused.
    expect(await h.api.watchdog.askStatus(h.sessionId, "a1")).toMatchObject({
      ok: false,
      status: 422,
      details: { reason: "already_asked" },
    });
  });

  it("req 7: a host parent that stays working while only waiting for background work (turn ended) is asked", async () => {
    const s = scripted();
    await silentAgent({ send: s.send, config: { autoAsk: true } }, 0); // ends with a Stop hook
    // The real host session stays `working` while a background subagent runs.
    await h.userMessage("[[long]]");
    await h.untilState("working");
    h.tick(10_000);
    h.tick(10_000);
    await flush();
    expect(s.sent).toHaveLength(1);
    expect(h.one("a1").state).toBe("status_asked");
    // Any main-agent activity since the Stop makes it mid-turn again: the ask waits.
    const w = scripted();
    await h.close();
    await silentAgent({ send: w.send, config: { autoAsk: true } }, 0);
    await h.userMessage("[[long]]");
    await h.untilState("working");
    h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "main_1" });
    h.tick(10_000);
    h.tick(10_000);
    await flush();
    expect(w.sent).toEqual([]);
    expect(h.one("a1").state).toBe("silent");
    expect(h.kinds()).not.toContain("ask_skipped");
  });

  it("req 7: a parent that works until the flag gets one ask_skipped parent_busy at the flag; manual still goes", async () => {
    const s = scripted();
    await silentAgent({ send: s.send, config: { autoAsk: true } }, 0);
    h.hook("UserPromptSubmit");
    h.tick(10_000);
    h.tick(10_000);
    h.tick(10_000);
    await flush();
    expect(h.one("a1").state).toBe("flagged_stuck");
    expect(s.sent).toEqual([]);
    const skipped = h.logRows().filter((r) => r.kind === "ask_skipped");
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ reason: "parent_busy" });
    expect((await h.api.watchdog.askStatus(h.sessionId, "a1")).ok).toBe(true);
  });

  it("req 7: a running subagent is refused not_silent", async () => {
    const s = scripted();
    await silentAgent({ send: s.send }, 0);
    expect(h.one("a1").ask).toEqual({ possible: false, reason: "not_silent" });
    expect(await h.api.watchdog.askStatus(h.sessionId, "a1")).toMatchObject({
      ok: false,
      status: 422,
      details: { reason: "not_silent" },
    });
    expect(s.sent).toEqual([]);
  });

  it("req 7: a parent inside a foreground Agent call or with a foreground sibling is parent_busy", async () => {
    const s = scripted();
    await silentAgent({ send: s.send }, 0);
    h.startAgent("fg", { background: false });
    h.hook("Stop"); // the Stop clears the open-call mark: the foreground sibling alone holds it
    h.tick(20_000);
    expect(h.one("a1").ask).toEqual({ possible: false, reason: "parent_busy" });
    h.agentHook("SubagentStop", "fg");
    expect(h.one("a1").ask).toEqual({ possible: true, reason: null });
    // An open main-agent Agent call (the parent is blocked in it).
    h.hook(
      "PreToolUse",
      { tool_name: "Agent", tool_use_id: "toolu_open" },
      { runInBackground: false },
    );
    expect(h.one("a1").ask).toEqual({ possible: false, reason: "parent_busy" });
    h.hook("PostToolUse", { tool_name: "Agent", tool_use_id: "toolu_open" });
    expect(h.one("a1").ask.possible).toBe(true);
  });

  it("req 5/6: an unknown subagent is not found", async () => {
    const s = scripted();
    await silentAgent({ send: s.send }, 0);
    expect(await h.api.watchdog.askStatus(h.sessionId, "nope")).toMatchObject({
      ok: false,
      status: 404,
      code: "subagent_not_found",
    });
  });

  it("a manual and an automatic ask in one episode send exactly once (in flight guard)", async () => {
    let release: (outcome: AskOutcome) => void = () => {};
    const gate = new Promise<AskOutcome>((resolve) => {
      release = resolve;
    });
    const s = scripted(() => gate);
    await silentAgent({ send: s.send, config: { autoAsk: true } }, 15_000);
    const manual = h.api.watchdog.askStatus(h.sessionId, "a1");
    await flush();
    expect(h.one("a1").ask).toEqual({ possible: false, reason: "already_asked" });
    h.tick(5_000); // automatic due while the manual one is in flight
    await flush();
    expect(s.sent).toHaveLength(1);
    release(OK);
    expect((await manual).ok).toBe(true);
    h.tick(1_000);
    await flush();
    expect(s.sent).toHaveLength(1);
    expect(h.kinds().filter((k) => k === "ask_sent")).toHaveLength(1);
    expect(h.kinds()).not.toContain("ask_skipped");
    expect(askRows()).toHaveLength(1);
  });

  it("an automatic ask in flight refuses a manual one (already_asked) and a rejected one is skipped once, slot released", async () => {
    let release: (outcome: AskOutcome) => void = () => {};
    const gate = new Promise<AskOutcome>((resolve) => {
      release = resolve;
    });
    let n = 0;
    const s = scripted(() => {
      n += 1;
      return n === 1 ? gate : OK;
    });
    await silentAgent({ send: s.send, config: { autoAsk: true, askDailyCap: 1 } }, 20_000);
    expect(s.sent).toHaveLength(1);
    expect(await h.api.watchdog.askStatus(h.sessionId, "a1")).toMatchObject({
      ok: false,
      details: { reason: "already_asked" },
    });
    release({ ok: false, status: 409, code: "channel_busy", message: "busy" });
    await flush();
    await flush();
    const skipped = h.logRows().filter((r) => r.kind === "ask_skipped");
    expect(skipped).toEqual([expect.objectContaining({ reason: "parent_busy" })]);
    expect(h.kinds()).not.toContain("ask_sent");
    h.tick(5_000); // no retry in this episode
    await flush();
    expect(s.sent).toHaveLength(1);
    // The cap slot was released: the next episode is asked.
    h.agentHook("PostToolUse", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    h.agentTool("a1", "t2");
    h.tick(10_000);
    h.tick(10_000);
    await flush();
    expect(s.sent).toHaveLength(2);
    expect(h.one("a1").state).toBe("status_asked");
  });

  it("maps other refusals of an automatic send to no_message_channel and session_not_live", async () => {
    const s = scripted(() => ({ ok: false, status: 502, code: "channel_failed", message: "x" }));
    await silentAgent({ send: s.send, config: { autoAsk: true } }, 20_000);
    await flush();
    expect(h.one("a1").episode?.askSkipped).toBe("no_message_channel");
    h.agentHook("PostToolUse", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    const gone = scripted(() => ({
      ok: false,
      status: 409,
      code: "session_not_live",
      message: "x",
    }));
    await h.close();
    await silentAgent({ send: gone.send, config: { autoAsk: true } }, 20_000);
    await flush();
    expect(h.one("a1").episode?.askSkipped).toBe("session_not_live");
  });

  it("a sign of life or the end of the episode: the next episode is askable again, the metric says asked or not", async () => {
    const s = scripted();
    await silentAgent({ send: s.send }, 15_000);
    await h.api.watchdog.askStatus(h.sessionId, "a1");
    h.agentHook("PostToolUse", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    expect(h.one("a1")).toMatchObject({ state: "running", episode: { outcome: "recovered" } });
    expect(h.silenceRows()).toEqual([
      expect.objectContaining({ origin: "recovered", detail: "asked" }),
    ]);
    h.agentTool("a1", "t2");
    h.tick(15_000);
    expect(h.one("a1")).toMatchObject({ state: "silent", ask: { possible: true } });
    expect((await h.api.watchdog.askStatus(h.sessionId, "a1")).ok).toBe(true);
    expect(s.sent).toHaveLength(2);
    h.agentHook("SubagentStop", "a1");
    expect(h.silenceRows().map((r) => `${r.origin}:${r.detail}`)).toEqual([
      "recovered:asked",
      "finished:asked",
    ]);
  });

  it("an automatic ask sent at the flag tick counts as asked in the silence metric", async () => {
    const s = scripted();
    await silentAgent({ send: s.send, config: { autoAsk: true, askMs: 29_000 } }, 0);
    h.tick(10_000);
    h.tick(10_000);
    expect(s.sent).toEqual([]);
    h.tick(10_000); // due and flagged in the same evaluation
    await flush();
    expect(s.sent).toHaveLength(1);
    expect(h.one("a1")).toMatchObject({
      state: "flagged_stuck",
      episode: { askedAt: expect.any(String) },
    });
    expect(h.silenceRows()).toEqual([
      expect.objectContaining({ origin: "flagged", detail: "asked" }),
    ]);
  });

  it("req 8: no row of the store holds the ask text", async () => {
    const s = scripted();
    await silentAgent({ send: s.send }, 15_000);
    await h.api.watchdog.askStatus(h.sessionId, "a1");
    const dump = JSON.stringify([
      h.api.db.prepare("SELECT * FROM watchdog_events").all(),
      h.api.db.prepare("SELECT * FROM metric_events").all(),
      h.api.db.prepare("SELECT * FROM subagents").all(),
      h.api.logLines,
    ]);
    expect(dump).not.toContain("status check");
    expect(dump).not.toContain("Check on it with your own tools");
  });
});

describe("watchdog log rebuild (story 4.3 rows)", () => {
  it("loadEpisodes restores askedAt and askSkipped of the last episode", async () => {
    const h = await createAskHarness({});
    try {
      const row = (
        id: string,
        kind: string,
        reason: string | null,
        at: number,
        episode = "epi_1",
      ) =>
        insertWatchdogEvent(h.api.db, {
          id,
          sessionId: h.sessionId,
          agentId: "a1",
          episodeId: episode,
          at,
          kind: kind as never,
          fromState: null,
          toState: null,
          reason,
          detail: kind === "silence_start" ? { silentSince: at } : null,
        });
      h.api.db
        .prepare(
          "INSERT INTO subagents (session_id, agent_id, project_id, agent_type, shape, state, started_at, last_sign_at) VALUES (?, 'a1', ?, 'general-purpose', 'background', 'running', 1, 1)",
        )
        .run(h.sessionId, h.projectId);
      row("wdg_1", "silence_start", null, 100);
      row("wdg_2", "ask_sent", null, 120);
      row("wdg_3", "silence_start", null, 300, "epi_2");
      row("wdg_4", "ask_skipped", "daily_cap", 320, "epi_2");
      const episode = loadEpisodes(h.api.db).get(`${h.sessionId}\u0000a1`);
      expect(episode).toMatchObject({
        episodeId: "epi_2",
        askedAt: null,
        askSkipped: "daily_cap",
      });
      row("wdg_5", "ask_sent", null, 330, "epi_2");
      expect(loadEpisodes(h.api.db).get(`${h.sessionId}\u0000a1`)?.askedAt).toBe(330);
    } finally {
      await h.close();
    }
  });
});
