import { describe, expect, it } from "vitest";
import { NetworkError } from "../../api/client.ts";
import {
  CONFIRM_MS,
  COOLDOWN_MS,
  decide,
  PromptQueue,
  type PromptRoster,
  type PromptSession,
  type PromptSubagent,
  type PromptTarget,
  STATUS_PROMPT,
} from "./prompt.ts";

const session = (over: Partial<PromptSession> = {}): PromptSession => ({
  sessionId: "s1",
  state: "idle",
  origin: "hub",
  title: "Звіт",
  steer: { message: true, continue: false, reason: null },
  ...over,
});
const sub = (over: Partial<PromptSubagent> = {}): PromptSubagent => ({
  sessionId: "s1",
  agentId: "g1",
  state: "silent",
  ask: { possible: true, reason: null },
  ...over,
});
const roster = (
  sessions: PromptSession[] = [session()],
  subagents: PromptSubagent[] = [],
  attention: PromptRoster["attention"] = [],
): PromptRoster => ({ sessions, subagents, attention });

const main = { sessionId: "s1", agentId: null };
const agent = { sessionId: "s1", agentId: "g1" };

describe("prompt outcome table (AD-92)", () => {
  it("working only bounces", () => {
    expect(decide(main, roster([session({ state: "working" })]))).toEqual({ kind: "bounce" });
  });

  it("another computer's session follows steer; its own refusals say the computer", () => {
    const providers = [{ id: "pc", machine: {} }, { id: "claude" }];
    const at = (over: Partial<PromptSession>): PromptRoster => ({
      ...roster([session({ provider: "pc", ...over })]),
      providers,
    });
    const off = (reason: string) => ({ message: false, continue: false, reason });
    const refused = { kind: "refuse", reason: { kind: "steer", code: "machine_offline" } };
    expect(decide(main, at({ state: "idle" }))).toMatchObject({ command: "message" });
    const resting = { message: false, continue: true, reason: null };
    expect(decide(main, at({ state: "asleep", steer: resting }))).toMatchObject({
      command: "continue",
    });
    // Not "started in PhpStorm": the computer is away.
    for (const state of ["idle", "asleep"]) {
      const away = at({ state, origin: "plugin", steer: off("machine_offline") });
      expect(decide(main, away)).toEqual(refused);
    }
    expect(decide(main, at({ state: "waiting" }))).toEqual({ kind: "open", attentionId: null });
    expect(decide(main, at({ provider: "claude" }))).toMatchObject({ kind: "send" });
  });

  it("waiting opens the newest open request, else the conversation", () => {
    const attention = [
      { id: "old", sessionId: "s1", openedAt: "2026-12-09T10:00:00Z" },
      { id: "other", sessionId: "s2", openedAt: "2026-12-09T12:00:00Z" },
      { id: "new", sessionId: "s1", openedAt: "2026-12-09T11:00:00Z" },
    ];
    const waiting = session({ state: "waiting" });
    expect(decide(main, roster([waiting], [], attention))).toEqual({
      kind: "open",
      attentionId: "new",
    });
    // FB-87: without a request row the conversation opens; the ask is never sent to a session
    // that holds a prompt (the row may only be late), also when it has a message channel.
    expect(decide(main, roster([waiting]))).toEqual({ kind: "open", attentionId: null });
  });

  it("an idle session waiting on background work still gets the status ask", () => {
    expect(decide(main, roster([session({ state: "idle" })]))).toEqual({
      kind: "send",
      command: "message",
      title: "Звіт",
    });
  });

  it("the status ask is English with the language clause", () => {
    expect(STATUS_PROMPT).toMatch(/^Status check from agent-hub:/);
    expect(STATUS_PROMPT).toContain("language of this conversation's previous messages");
  });

  it("idle and asleep with a message channel send a message", () => {
    expect(decide(main, roster())).toEqual({ kind: "send", command: "message", title: "Звіт" });
    expect(decide(main, roster([session({ state: "asleep" })]))).toMatchObject({
      command: "message",
    });
  });

  it("an asleep hub session that can continue is woken", () => {
    const asleep = session({
      state: "asleep",
      steer: { message: false, continue: true, reason: null },
    });
    expect(decide(main, roster([asleep]))).toEqual({
      kind: "send",
      command: "continue",
      title: "Звіт",
    });
  });

  it("an asleep PhpStorm session is not woken", () => {
    const asleep = session({
      state: "asleep",
      origin: "plugin",
      steer: { message: false, continue: true, reason: null },
    });
    expect(decide(main, roster([asleep]))).toEqual({
      kind: "refuse",
      reason: { kind: "phpstorm", code: null },
    });
  });

  it("any other main slime refuses with the core's reason", () => {
    const stuck = session({ steer: { message: false, continue: false, reason: "not_live" } });
    expect(decide(main, roster([stuck]))).toEqual({
      kind: "refuse",
      reason: { kind: "steer", code: "not_live" },
    });
  });

  it("a silent or flagged subagent that can be asked is asked", () => {
    expect(decide(agent, roster([session()], [sub()]))).toEqual({
      kind: "send",
      command: "ask",
      title: null,
    });
    expect(decide(agent, roster([session()], [sub({ state: "flagged_stuck" })]))).toMatchObject({
      command: "ask",
    });
  });

  it("any other subagent refuses with the ask reason", () => {
    const running = sub({ state: "running", ask: { possible: false, reason: "not_silent" } });
    expect(decide(agent, roster([session()], [running]))).toEqual({
      kind: "refuse",
      reason: { kind: "ask", code: "not_silent" },
    });
    const asked = sub({ state: "silent", ask: { possible: false, reason: "already_asked" } });
    expect(decide(agent, roster([session()], [asked]))).toMatchObject({ kind: "refuse" });
  });
});

function setup(initial: PromptRoster = roster()) {
  const calls: Array<[string, ...string[]]> = [];
  let state = initial;
  let clock = 0;
  const pending: Array<{ ok: () => void; fail: (e: unknown) => void }> = [];
  const record = (name: string) => {
    return (...args: string[]): Promise<unknown> => {
      calls.push([name, ...args]);
      return new Promise((resolve, reject) =>
        pending.push({ ok: () => resolve({}), fail: reject }),
      );
    };
  };
  const queue = new PromptQueue({
    commands: { message: record("message"), continue: record("continue"), ask: record("ask") },
    clock: () => clock,
  });
  return {
    queue,
    calls,
    pending,
    set: (next: PromptRoster) => {
      state = next;
    },
    at: (t: number) => {
      clock = t;
      queue.tick(t, state);
    },
    nudge: (target: PromptTarget = main) => queue.nudge(target, state, clock),
    settle: async () => {
      for (const p of pending.splice(0)) p.ok();
      await Promise.resolve();
      await Promise.resolve();
    },
    fail: async (error: unknown) => {
      for (const p of pending.splice(0)) p.fail(error);
      await Promise.resolve();
      await Promise.resolve();
    },
    state: () => state,
  };
}

describe("prompt queue: cancel, re-check, cooldown", () => {
  it("sends once after 3 s, with exactly the fixed text", async () => {
    const h = setup();
    h.nudge();
    expect(h.queue.view()).toMatchObject([{ kind: "pending", command: "message" }]);
    h.at(CONFIRM_MS - 1);
    expect(h.calls).toEqual([]);
    h.at(CONFIRM_MS);
    h.at(CONFIRM_MS + 16);
    expect(h.calls).toEqual([["message", "s1", STATUS_PROMPT]]);
    expect(h.queue.view()[0]?.kind).toBe("sending");
    await h.settle();
    expect(h.queue.view()[0]?.kind).toBe("asked");
  });

  it("a wake sends sessions.continue with the same text; a subagent ask carries no text", () => {
    const wake = setup(
      roster([
        session({ state: "asleep", steer: { message: false, continue: true, reason: null } }),
      ]),
    );
    wake.nudge();
    wake.at(CONFIRM_MS);
    expect(wake.calls).toEqual([["continue", "s1", STATUS_PROMPT]]);
    const ask = setup(roster([session()], [sub()]));
    ask.nudge(agent);
    ask.at(CONFIRM_MS);
    expect(ask.calls).toEqual([["ask", "s1", "g1"]]);
  });

  it("cancel, cancel all and nothing else send nothing and start no cooldown", () => {
    const h = setup();
    h.nudge();
    h.queue.cancel("s:s1");
    h.at(CONFIRM_MS * 2);
    expect(h.calls).toEqual([]);
    expect(h.queue.view()).toEqual([]);
    h.nudge();
    h.queue.cancelAll();
    h.at(CONFIRM_MS * 4);
    expect(h.calls).toEqual([]);
    // No cooldown: the next nudge opens a send bubble again.
    expect(h.nudge()).toMatchObject({ kind: "send" });
  });

  it("re-decides at send time: a changed outcome sends nothing and says so", () => {
    const h = setup();
    h.nudge();
    h.set(roster([session({ state: "working" })]));
    h.at(CONFIRM_MS);
    expect(h.calls).toEqual([]);
    expect(h.queue.view()).toMatchObject([{ kind: "changed" }]);
    h.at(CONFIRM_MS + 3000);
    expect(h.queue.view()).toEqual([]);
  });

  it("ignores a nudge while a bubble is open or the send is in flight", async () => {
    const h = setup();
    h.nudge();
    expect(h.nudge()).toEqual({ kind: "ignored" });
    h.at(CONFIRM_MS);
    expect(h.nudge()).toEqual({ kind: "ignored" });
    expect(h.calls).toHaveLength(1);
    await h.settle();
  });

  it("a success starts a 60 s cooldown: 59.9 s says the seconds left, 60 s sends again", async () => {
    const h = setup();
    h.nudge();
    h.at(CONFIRM_MS);
    await h.settle();
    const done = 3000;
    h.at(done + 3000);
    expect(h.queue.view()).toEqual([]);
    h.at(done + COOLDOWN_MS - 100);
    expect(h.nudge()).toEqual({ kind: "cooldown", secondsLeft: 1 });
    expect(h.calls).toHaveLength(1);
    h.at(done + COOLDOWN_MS - 100 + 3000);
    h.at(done + COOLDOWN_MS);
    expect(h.nudge()).toMatchObject({ kind: "send" });
  });

  it("an error shows and starts no cooldown", async () => {
    const h = setup();
    const error = new Error("boom");
    h.nudge();
    h.at(CONFIRM_MS);
    await h.fail(error);
    expect(h.queue.view()).toMatchObject([{ kind: "failed", error }]);
    h.at(CONFIRM_MS + 6000);
    expect(h.queue.view()).toEqual([]);
    expect(h.nudge()).toMatchObject({ kind: "send" });
  });

  it("a refusal opens an info bubble that closes; a working agent opens none", () => {
    const h = setup(roster([session({ steer: { message: false, continue: false, reason: "x" } })]));
    expect(h.nudge()).toMatchObject({ kind: "refuse" });
    expect(h.queue.view()).toMatchObject([{ kind: "refused" }]);
    h.at(3000);
    expect(h.queue.view()).toEqual([]);
    const w = setup(roster([session({ state: "working" })]));
    expect(w.nudge()).toEqual({ kind: "bounce" });
    expect(w.queue.view()).toEqual([]);
  });

  it("tells subscribers about every change", () => {
    const h = setup();
    let n = 0;
    h.queue.subscribe(() => n++);
    h.nudge();
    h.queue.cancel("s:s1");
    expect(n).toBe(2);
  });
});

describe("a lost answer from another computer (FB-83 R5)", () => {
  it("nothing is sent again, and an immediate second nudge waits", async () => {
    let now = 0;
    const sent: string[] = [];
    const queue = new PromptQueue({
      clock: () => now,
      commands: {
        message: async (id) => {
          sent.push(id);
          throw new NetworkError("lost");
        },
        continue: async () => {},
        ask: async () => {},
      },
    });
    const state: PromptRoster = {
      ...roster([session({ provider: "pc" })]),
      providers: [{ id: "pc", machine: {} }],
    };
    queue.nudge(main, state, now);
    now = CONFIRM_MS;
    queue.tick(now, state);
    await Promise.resolve();
    await Promise.resolve();
    now = CONFIRM_MS + 10_000;
    queue.tick(now, state);
    expect(queue.nudge(main, state, now)).toMatchObject({ kind: "cooldown" });
    expect(sent).toEqual(["s1"]);
  });
});
