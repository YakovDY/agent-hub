/** A core newer than this library: unknown values pass, a malformed answer is still an error. */
import { ControlFrame, Snapshot } from "@agent-hub/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requestJson } from "../src/client.ts";
import { EventSocket } from "../src/events.ts";
import { RosterStore } from "../src/roster.ts";
import { readEventData, readTolerant, type UnknownValue } from "../src/tolerant.ts";
import { ConversationPageSchema } from "../src/tolerant-items.ts";
import { FakeSocket, tick } from "./support/fake-socket.ts";
import { EPOCH, project, session, snapshot, T } from "./support/fixtures.ts";

const newer = () => ({ ...session("s2"), state: "dreaming", origin: "satellite" });

function withNewer() {
  return { ...snapshot([session("s1")]), sessions: [session("s1"), newer()] };
}

afterEach(() => vi.unstubAllGlobals());

describe("readTolerant", () => {
  it("passes an answer with unknown enum values as sent, and says which", () => {
    const told: UnknownValue[] = [];
    const read = readTolerant(Snapshot, withNewer(), (values) => told.push(...values));
    expect(read.sessions.map((s) => s.state)).toEqual(["idle", "dreaming"]);
    expect(told).toEqual([
      { path: ["sessions", 1, "origin"], value: "satellite" },
      { path: ["sessions", 1, "state"], value: "dreaming" },
    ]);
  });

  it.each([
    ["a missing field", { state: undefined }],
    ["another type", { state: 5 }],
    ["null where a value is due", { state: null }],
    ["a broken field beside an unknown value", { state: "dreaming", sessionId: 7 }],
  ])("refuses %s", (_, broken) => {
    const answer = { ...withNewer(), sessions: [{ ...session("s1"), ...broken }] };
    expect(() => readTolerant(Snapshot, JSON.parse(JSON.stringify(answer)))).toThrow();
  });

  it("still gives the rest of the answer its defaults, and checks it", () => {
    const { ignoredFolders: _, ...older } = project;
    const answer = { ...withNewer(), projects: [{ ...older, shape: "pyramid" }] };
    const read = readTolerant(Snapshot, answer);
    expect(read.projects[0]).toMatchObject({ ignoredFolders: [], shape: "dome" });
    expect(read.sessions[1]?.state).toBe("dreaming");
    expect(answer.sessions[1]?.state).toBe("dreaming");
  });

  it("does not lose an answer to an onUnknown that throws", () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("reportError", undefined);
    const read = readTolerant(Snapshot, withNewer(), () => {
      throw new Error("no");
    });
    expect(read.sessions).toHaveLength(2);
    expect(report).toHaveBeenCalledOnce();
    report.mockRestore();
  });

  it("passes an unknown branch of a union by its name only", () => {
    expect(readEventData(ControlFrame, { op: "rewind" })).toEqual({ op: "rewind" });
    expect(readEventData(ControlFrame, {})).toBeNull();
    expect(readEventData(ControlFrame, { op: 3 })).toBeNull();
  });

  it("keeps unknown item kinds as unrecognized beside unknown values", () => {
    const item = { itemId: "i1", at: T, agentId: null, parentToolUseId: null, cut: false };
    const page = {
      sessionId: "s1",
      agentId: null,
      items: [{ ...item, kind: "hologram" }],
      headItemId: "i1",
      olderCursor: null,
      live: true,
      truncated: false,
    };
    const read = readTolerant(ConversationPageSchema, page);
    expect(read.items[0]?.kind).toBe("unrecognized");
  });

  it("is what requestJson reads an answer with", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(withNewer())));
    const read = await requestJson("/api/v1/snapshot", { schema: Snapshot });
    expect(read.sessions).toHaveLength(2);
    vi.stubGlobal("fetch", async () => new Response("{}"));
    await expect(requestJson("/api/v1/snapshot", { schema: Snapshot })).rejects.toThrow();
  });
});

describe("a roster on a newer core", () => {
  it("keeps the list, applies events with unknown values and resyncs for an unknown reason", async () => {
    FakeSocket.instances = [];
    const loadSnapshot = vi.fn(async () => readTolerant(Snapshot, withNewer()));
    const socket = new EventSocket({
      session: { getToken: async () => "t", invalidateToken() {}, forget: async () => {} },
      url: () => "ws://localhost:1/api/v1/events",
      WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
    });
    const told = vi.fn();
    const roster = new RosterStore({ socket, loadSnapshot, onUnknown: told });
    roster.start();
    await tick();
    expect(roster.getState().sessions).toHaveLength(2);
    const ws = FakeSocket.last();
    ws.open();
    ws.receive({ op: "ready", epoch: EPOCH, seq: 1, replayed: 0 });
    const event = (seq: number, state: unknown) => ({
      epoch: EPOCH,
      seq,
      type: "session.updated",
      at: T,
      data: { session: { ...session("s1"), state } },
    });
    ws.receive(event(2, "dreaming"));
    expect(roster.getState().sessions[0]?.state).toBe("dreaming");
    expect(told).toHaveBeenCalled();
    ws.receive(event(3, undefined));
    expect(roster.getState().sessions[0]?.state).toBe("dreaming");
    expect(roster.getState().seq).toBe(3);
    ws.receive({ op: "resync", epoch: EPOCH, seq: 3, reason: "moon_phase" });
    await tick();
    expect(loadSnapshot).toHaveBeenCalledTimes(2);
    roster.stop();
  });
});
