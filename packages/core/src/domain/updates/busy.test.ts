import { describe, expect, it } from "vitest";
import { type BusyPorts, busyReason, HubUse, RECENT_MS } from "./busy.ts";

const NOW = Date.parse("2026-12-23T10:00:00.000Z");

type Seen = ReturnType<BusyPorts["sessions"]>[number];

function session(over: Partial<Seen> = {}): Seen {
  return {
    sessionId: "mine",
    state: "idle",
    live: true,
    subagentCounts: { running: 0, silent: 0, flagged: 0 },
    ...over,
  };
}

function setup() {
  const world = {
    now: NOW,
    requests: [] as { sessionId: string }[],
    launching: false,
    sessions: [] as Seen[],
  };
  const use = new HubUse(() => world.now);
  const reason = () =>
    busyReason({
      openRequests: () => world.requests,
      launching: () => world.launching,
      sessions: () => world.sessions,
      own: (sessionId) => sessionId !== "theirs",
      use,
      now: () => world.now,
    });
  /** A request of a device; returns what ends its connection. */
  const request = (method: string, route: string, role: string | null = "person", query = {}) => {
    let done = () => {};
    use.request({ method, route, role, query }, (close) => {
      done = close;
    });
    return () => done();
  };
  return { world, use, reason, request };
}

const COMMAND = (name: string) => `/api/v1/commands/${name}`;
const CONVERSATION = "/api/v1/sessions/:sessionId/conversation";

describe("busyReason (FB-108)", () => {
  it("is free with nothing going on: idle, asleep and ended sessions are not work", () => {
    const { world, reason } = setup();
    world.sessions = [
      session(),
      session({ state: "asleep", live: false }),
      session({ state: "ended", live: false }),
    ];
    expect(reason()).toBeNull();
  });

  it("an open request and a launch", () => {
    const { world, reason } = setup();
    world.requests = [{ sessionId: "mine" }];
    expect(reason()).toBe("approval");
    world.requests = [];
    world.launching = true;
    expect(reason()).toBe("launch");
  });

  it("a session that works or waits for an answer, and a subagent at work", () => {
    const { world, reason } = setup();
    for (const state of ["working", "waiting"] as const) {
      world.sessions = [session({ state })];
      expect(reason()).toBe("work");
    }
    const running = { running: 1, silent: 0, flagged: 0 };
    world.sessions = [session({ subagentCounts: running })];
    expect(reason()).toBe("work");
    // A dead session's leftover count holds nothing back.
    world.sessions = [session({ subagentCounts: running, live: false })];
    expect(reason()).toBeNull();
  });

  it("a turn that ended a moment ago still counts, an old one not", () => {
    const { world, reason } = setup();
    world.sessions = [session({ lastTurnEndAt: new Date(NOW - 30_000).toISOString() as never })];
    expect(reason()).toBe("work");
    world.now = NOW + RECENT_MS;
    expect(reason()).toBeNull();
  });

  it("what belongs to a linked computer does not count", () => {
    const { world, reason } = setup();
    world.requests = [{ sessionId: "theirs" }];
    world.sessions = [session({ sessionId: "theirs", state: "working" })];
    expect(reason()).toBeNull();
  });

  it("a running command and an upload in progress", () => {
    const { reason, use, request } = setup();
    const done = use.command();
    expect(reason()).toBe("message");
    done();
    expect(reason()).toBeNull();
    const close = request("POST", "/api/v1/uploads", "core");
    expect(reason()).toBe("upload");
    close();
    expect(reason()).toBeNull();
  });

  it("a person's command, upload and conversation read count for a while", () => {
    for (const [method, route] of [
      ["POST", COMMAND("sessions.sendMessage")],
      ["POST", "/api/v1/uploads"],
      ["GET", CONVERSATION],
      ["GET", `${CONVERSATION}/outline`],
      ["GET", "/api/v1/sessions/:sessionId/subagents/:agentId/conversation"],
    ] as const) {
      const { world, reason, request } = setup();
      request(method, route)();
      world.now = NOW + RECENT_MS;
      expect([route, reason()]).toEqual([route, "activity"]);
      world.now += 1;
      expect(reason()).toBeNull();
    }
  });

  it("what an open page does by itself, and another hub's requests, do not", () => {
    const { reason, request } = setup();
    request("GET", "/api/v1/snapshot");
    request("GET", "/api/v1/updates");
    request("GET", "/api/v1/pair/requests");
    request("POST", "/api/v1/command-outcomes");
    request("POST", COMMAND("sessions.markSeen"));
    request("POST", COMMAND("push.subscribe"));
    request("GET", CONVERSATION, "person", { limit: "1" });
    request("GET", CONVERSATION, "core");
    request("POST", COMMAND("sessions.sendMessage"), "core");
    request("GET", "/api/meta", null);
    expect(reason()).toBeNull();
  });
});
