import type {
  AttentionSummary,
  Project,
  Session,
  Snapshot,
  SubagentSummary,
} from "@agent-hub/contract";
import { afterEach, describe, expect, it } from "vitest";
import { EventSocket } from "../src/events.ts";
import { bannerOf, RosterStore } from "../src/roster.ts";
import { FakeSocket, tick } from "./support/fake-socket.ts";

const EPOCH = "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
const EPOCH_2 = "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E6";
const T = "2026-12-01T10:00:00.000Z";

function project(n: number, extra: Partial<Project> = {}): Project {
  return {
    projectId: `prj_01J9Z3K5V7X8Y9Z0A1B2C3D4E${n}`,
    name: `p${n}`,
    rootPath: `/x/p${n}`,
    color: "#E5484D",
    active: true,
    shape: "dome",
    ignoredFolders: [],
    sleepSweepMs: 86_400_000,
    groupAsleep: true,
    createdAt: T,
    updatedAt: T,
    ...extra,
  };
}

function session(sessionId: string, projectId: string): Session {
  return {
    sessionId,
    projectId,
    title: null,
    cwd: "/x",
    relativeCwd: "",
    origin: "cli",
    holder: "none",
    state: "idle",
    stateSince: T,
    waitingFor: null,
    activity: { kind: "idle", since: T, tool: null },
    live: true,
    pid: null,
    backgroundId: null,
    backgroundState: null,
    startedAt: null,
    lastActivityAt: T,
    endReason: null,
    steer: {
      message: false,
      interrupt: false,
      continue: false,
      stop: false,
      reason: "terminal_session",
    },
    warning: null,
    attentionCount: 0,
    artifactCount: 0,
    subagentCounts: { running: 0, silent: 0, flagged: 0 },
    alert: null,
    alertAt: null,
  };
}

function snapshot(seq: number, projects: Project[], extra: Partial<Snapshot> = {}): Snapshot {
  return {
    epoch: EPOCH,
    seq,
    generatedAt: T,
    core: { version: "0.1.0", startedAt: T, reconciledAt: T },
    health: {
      agentsPoll: "ok",
      swttch: "absent",
      history: "ok",
      lastPollAt: null,
      lastHookAt: null,
    },
    projects,
    sessions: [],
    attention: [],
    subagents: [],
    ...extra,
  };
}

function event(seq: number, type: string, data: Record<string, unknown>, epoch = EPOCH) {
  return { epoch, seq, type, at: T, data };
}

/** Snapshot loads the test resolves by hand, in order. */
function snapshotQueue() {
  const waiting: Array<{ resolve: (s: Snapshot) => void; reject: (e: unknown) => void }> = [];
  return {
    calls: () => waiting.length,
    load: () =>
      new Promise<Snapshot>((resolve, reject) => {
        waiting.push({ resolve, reject });
      }),
    async resolve(index: number, value: Snapshot) {
      waiting[index]?.resolve(value);
      await tick();
    },
    async reject(index: number) {
      waiting[index]?.reject(new Error("network"));
      await tick();
    },
  };
}

function setup(options: { staleMs?: number } = {}) {
  FakeSocket.instances = [];
  const snapshots = snapshotQueue();
  let store: RosterStore | null = null;
  const socket = new EventSocket({
    session: {
      getToken: async () => "tok",
      invalidateToken: () => {},
      forget: async () => {},
    },
    url: () => "ws://localhost:1/api/v1/events",
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
    backoffMs: () => 0,
    resume: () => store?.position() ?? null,
    ...(options.staleMs ? { staleMs: options.staleMs } : {}),
  });
  store = new RosterStore({ socket, loadSnapshot: snapshots.load, retryMs: () => 1 });
  const banners: string[] = [];
  store.subscribe(() => {
    const banner = store?.getState().banner ?? null;
    const label = banner === null ? "none" : JSON.stringify(banner);
    if (banners.at(-1) !== label) banners.push(label);
  });
  return { store, socket, snapshots, banners };
}

/** Starts the store with `snap`, opens the socket and answers `ready`. */
async function started(snap: Snapshot, options: { staleMs?: number } = {}) {
  const ctx = setup(options);
  ctx.store.start();
  await ctx.snapshots.resolve(0, snap);
  await tick();
  const ws = FakeSocket.last();
  ws.open();
  ws.receive({ op: "ready", epoch: snap.epoch, seq: snap.seq, replayed: 0 });
  return { ...ctx, ws };
}

let active: RosterStore | null = null;
afterEach(() => {
  active?.stop();
  active = null;
});

describe("roster store", () => {
  it("loads the snapshot first, then opens the socket with resume {epoch, seq}", async () => {
    const { store, snapshots, banners } = setup();
    active = store;
    store.start();
    expect(store.getState()).toMatchObject({ phase: "loading", banner: { kind: "connecting" } });
    await tick();
    expect(FakeSocket.instances).toHaveLength(0);
    await snapshots.resolve(0, snapshot(4, [project(1)]));
    await tick();
    const ws = FakeSocket.last();
    ws.open();
    expect(ws.sent).toEqual([{ op: "auth", token: "tok", resume: { epoch: EPOCH, seq: 4 } }]);
    expect(store.getState().banner).toEqual({ kind: "connecting" });
    ws.receive({ op: "ready", epoch: EPOCH, seq: 6, replayed: 2 });
    ws.receive(event(5, "project.registered", { project: project(2) }));
    ws.receive(event(6, "project.updated", { project: project(1, { name: "renamed" }) }));
    expect(store.getState()).toMatchObject({ phase: "live", seq: 6, banner: null });
    expect(store.getState().projects.map((p) => p.name)).toEqual(["renamed", "p2"]);
    expect(banners).toEqual(['{"kind":"connecting"}', "none"]);
  });

  it("applies events in order: ignores old seqs and other epochs", async () => {
    const { store, ws } = await started(snapshot(2, [project(1)]));
    active = store;
    ws.receive(event(2, "project.removed", { projectId: project(1).projectId }));
    ws.receive(event(3, "project.removed", { projectId: project(1).projectId }, EPOCH_2));
    expect(store.getState().projects).toHaveLength(1);
    ws.receive(event(3, "device.paired", { device: {} }));
    expect(store.getState().seq).toBe(3);
    ws.receive(event(4, "project.removed", { projectId: project(1).projectId }));
    expect(store.getState()).toMatchObject({ seq: 4, projects: [] });
  });

  it("folds snapshot attention and attention.* events: open oldest first, resolved kept (E03)", async () => {
    const p1 = project(1);
    const att = (n: number, extra: Partial<AttentionSummary> = {}): AttentionSummary => ({
      id: `att_01J9Z3K5V7X8Y9Z0A1B2C3D4E${n}`,
      sessionId: "a",
      projectId: p1.projectId,
      agentId: null,
      kind: "permission",
      toolName: "Bash",
      toolUseId: `toolu_${n}`,
      state: "open",
      channel: "host",
      answerable: true,
      answerAt: null,
      openedAt: `2026-12-01T10:00:0${n}.000Z`,
      resolvedAt: null,
      resolvedBy: null,
      decision: null,
      deviceName: null,
      ...extra,
    });
    const { store, ws } = await started(snapshot(1, [p1], { attention: [att(3), att(1)] }));
    active = store;
    expect(store.getState().attention.map((a) => a.id)).toEqual([att(1).id, att(3).id]);
    ws.receive(event(2, "attention.opened", { attention: att(2) }));
    expect(store.getState().attention.map((a) => a.toolUseId)).toEqual([
      "toolu_1",
      "toolu_2",
      "toolu_3",
    ]);
    ws.receive(event(3, "attention.updated", { attention: att(2, { channel: "none" }) }));
    expect(store.getState().attention[1]?.channel).toBe("none");
    const resolved = att(1, {
      state: "answered_in_hub",
      answerable: false,
      decision: "allow",
      resolvedBy: "hub",
      resolvedAt: T,
      deviceName: "Phone",
    });
    ws.receive(event(4, "attention.resolved", { attention: resolved }));
    expect(store.getState().attention.map((a) => a.toolUseId)).toEqual(["toolu_2", "toolu_3"]);
    expect(store.getState().resolvedAttention[resolved.id]).toEqual(resolved);
    // An update of a request no longer open does not bring it back.
    ws.receive(event(5, "attention.updated", { attention: att(1) }));
    expect(store.getState().attention).toHaveLength(2);
    ws.receive(event(6, "project.removed", { projectId: p1.projectId }));
    expect(store.getState().attention).toEqual([]);
  });

  it("removes the project's sessions with it, and single sessions on session.removed", async () => {
    const p1 = project(1);
    const p2 = project(2);
    const { store, ws } = await started(
      snapshot(1, [p1, p2], {
        sessions: [
          session("a", p1.projectId),
          session("b", p1.projectId),
          session("c", p2.projectId),
        ],
      }),
    );
    active = store;
    ws.receive(
      event(2, "session.removed", { sessionId: "c", projectId: p2.projectId, reason: "user" }),
    );
    ws.receive(
      event(3, "session.removed", {
        sessionId: "a",
        projectId: p1.projectId,
        reason: "project_removed",
      }),
    );
    ws.receive(event(4, "project.removed", { projectId: p1.projectId }));
    expect(store.getState().projects).toEqual([p2]);
    expect(store.getState().sessions).toEqual([]);
  });

  it("folds snapshot subagents and subagent.updated by (sessionId, agentId); prunes on removal (E04)", async () => {
    const p1 = project(1);
    const p2 = project(2);
    const sub = (
      sessionId: string,
      agentId: string,
      projectId: string,
      extra = {},
    ): SubagentSummary => ({
      sessionId,
      agentId,
      projectId,
      agentType: "general-purpose",
      shape: "foreground",
      parentToolUseId: "toolu_1",
      state: "running",
      activity: { kind: "thinking", since: T, tool: null },
      inTool: null,
      longRunning: false,
      startedAt: T,
      endedAt: null,
      endReason: null,
      lastSignAt: T,
      silentSince: null,
      episode: null,
      ask: { possible: false, reason: "not_silent" },
      ...extra,
    });
    const { store, ws } = await started(
      snapshot(1, [p1, p2], {
        sessions: [session("a", p1.projectId), session("c", p2.projectId)],
        subagents: [sub("a", "x1", p1.projectId), sub("c", "y1", p2.projectId)],
      }),
    );
    active = store;
    expect(store.getState().subagents.map((s) => s.agentId)).toEqual(["x1", "y1"]);
    ws.receive(event(2, "subagent.updated", { subagent: sub("a", "x2", p1.projectId) }));
    ws.receive(
      event(3, "subagent.updated", {
        subagent: sub("a", "x1", p1.projectId, { state: "finished", endedAt: T }),
      }),
    );
    expect(store.getState().subagents.map((s) => [s.agentId, s.state])).toEqual([
      ["x1", "finished"],
      ["y1", "running"],
      ["x2", "running"],
    ]);
    ws.receive(event(4, "subagent.updated", { subagent: { agentId: "broken" } }));
    expect(store.getState().subagents).toHaveLength(3);
    ws.receive(
      event(5, "session.removed", { sessionId: "a", projectId: p1.projectId, reason: "user" }),
    );
    expect(store.getState().subagents.map((s) => s.agentId)).toEqual(["y1"]);
    ws.receive(event(6, "project.removed", { projectId: p2.projectId }));
    expect(store.getState().subagents).toEqual([]);
  });

  it("folds session.added and session.updated by sessionId and health.updated", async () => {
    const p1 = project(1);
    const failing = {
      agentsPoll: "failing" as const,
      swttch: "absent" as const,
      history: "ok" as const,
      lastPollAt: T,
      lastHookAt: null,
    };
    const { store, ws } = await started(
      snapshot(1, [p1], { sessions: [session("a", p1.projectId)], health: failing }),
    );
    active = store;
    expect(store.getState().health.agentsPoll).toBe("failing");
    expect(store.getState().coreStartedAt).toBe(T);
    ws.receive(event(2, "session.added", { session: session("b", p1.projectId) }));
    ws.receive(
      event(3, "session.updated", {
        session: { ...session("a", p1.projectId), state: "working", title: "renamed" },
      }),
    );
    ws.receive(
      event(4, "health.updated", {
        health: { ...failing, agentsPoll: "ok", lastHookAt: "2026-12-01T10:05:00.000Z" },
      }),
    );
    // A malformed payload is skipped without breaking the order.
    ws.receive(event(5, "session.updated", { session: { sessionId: "a" } }));
    const state = store.getState();
    expect(state.seq).toBe(5);
    expect(state.sessions.map((s) => [s.sessionId, s.state, s.title])).toEqual([
      ["a", "working", "renamed"],
      ["b", "idle", null],
    ]);
    expect(state.health.agentsPoll).toBe("ok");
    expect(state.health.lastHookAt).toBe("2026-12-01T10:05:00.000Z");
  });

  it("reloads the snapshot on a gap and applies only newer held events", async () => {
    const { store, ws, snapshots } = await started(snapshot(1, [project(1)]));
    active = store;
    ws.receive(event(3, "project.registered", { project: project(3) }));
    expect(store.getState()).toMatchObject({ phase: "resyncing", banner: { kind: "resyncing" } });
    expect(snapshots.calls()).toBe(2);
    ws.receive(event(4, "project.registered", { project: project(4) }));
    await snapshots.resolve(1, snapshot(3, [project(1), project(2), project(3)]));
    expect(store.getState()).toMatchObject({ phase: "live", seq: 4, banner: null });
    expect(store.getState().projects.map((p) => p.name)).toEqual(["p1", "p2", "p3", "p4"]);
  });

  it("on resync shows resyncing, reloads, then applies events newer than the snapshot", async () => {
    const { store, ws, snapshots, banners } = await started(snapshot(1, [project(1)]));
    active = store;
    ws.receive({ op: "resync", epoch: EPOCH, seq: 9, reason: "gap" });
    expect(store.getState().banner).toEqual({ kind: "resyncing" });
    ws.receive(event(9, "project.registered", { project: project(9) }));
    ws.receive(event(10, "project.updated", { project: project(2, { name: "two" }) }));
    await snapshots.resolve(1, snapshot(9, [project(2), project(9)]));
    expect(store.getState()).toMatchObject({ phase: "live", seq: 10, banner: null });
    expect(store.getState().projects.map((p) => p.name)).toEqual(["two", "p9"]);
    expect(banners.slice(-2)).toEqual(['{"kind":"resyncing"}', "none"]);
  });

  it("reconnects with resume from its position and catches up from the replay", async () => {
    const { store, ws, snapshots } = await started(snapshot(1, [project(1)]));
    active = store;
    ws.receive(event(2, "project.registered", { project: project(2) }));
    ws.serverClose(1006);
    expect(store.getState().banner).toEqual({ kind: "reconnecting", attempt: 1 });
    await tick();
    const second = FakeSocket.last();
    second.serverClose(1006);
    expect(store.getState().banner).toEqual({ kind: "reconnecting", attempt: 2 });
    await tick();
    const third = FakeSocket.last();
    third.open();
    expect(third.sent).toEqual([{ op: "auth", token: "tok", resume: { epoch: EPOCH, seq: 2 } }]);
    third.receive({ op: "ready", epoch: EPOCH, seq: 4, replayed: 2 });
    third.receive(event(3, "project.updated", { project: project(2, { color: "#0090FF" }) }));
    third.receive(event(4, "project.removed", { projectId: project(1).projectId }));
    expect(store.getState()).toMatchObject({ seq: 4, banner: null, phase: "live" });
    expect(store.getState().projects).toEqual([project(2, { color: "#0090FF" })]);
    expect(snapshots.calls()).toBe(1);
  });

  it("after a core restart reloads the snapshot of the new epoch", async () => {
    const { store, ws, snapshots } = await started(snapshot(5, [project(1)]));
    active = store;
    ws.serverClose(1001);
    await tick();
    const next = FakeSocket.last();
    next.open();
    next.receive({ op: "ready", epoch: EPOCH_2, seq: 0, replayed: 0 });
    next.receive({ op: "resync", epoch: EPOCH_2, seq: 0, reason: "epoch_changed" });
    next.receive(event(1, "project.registered", { project: project(7) }, EPOCH_2));
    expect(store.getState().banner).toEqual({ kind: "resyncing" });
    await snapshots.resolve(1, snapshot(0, [project(1)], { epoch: EPOCH_2 }));
    expect(store.getState()).toMatchObject({ epoch: EPOCH_2, seq: 1, banner: null });
    expect(store.getState().projects.map((p) => p.name)).toEqual(["p1", "p7"]);
    expect(store.position()).toEqual({ epoch: EPOCH_2, seq: 1 });
  });

  it("shows stale after silence and hides it on the next frame", async () => {
    const { store, ws } = await started(snapshot(0, []), { staleMs: 20 });
    active = store;
    expect(store.getState().banner).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(store.getState().banner).toEqual({ kind: "stale" });
    ws.receive({ op: "ping" });
    expect(store.getState().banner).toBeNull();
  });

  it("retries a failed snapshot load, and stop resets everything", async () => {
    const { store, snapshots } = setup();
    store.start();
    await snapshots.reject(0);
    expect(snapshots.calls()).toBe(2);
    await snapshots.resolve(1, snapshot(3, [project(1)]));
    expect(store.getState()).toMatchObject({ phase: "live", seq: 3 });
    store.stop();
    expect(store.getState()).toMatchObject({
      phase: "idle",
      epoch: null,
      projects: [],
      banner: null,
    });
    expect(store.position()).toBeNull();
  });
});

describe("banner", () => {
  it("maps phase and socket status to the four banner states", () => {
    expect(bannerOf("idle", "idle", 0)).toBeNull();
    expect(bannerOf("loading", "idle", 0)).toEqual({ kind: "connecting" });
    expect(bannerOf("live", "connecting", 0)).toEqual({ kind: "connecting" });
    expect(bannerOf("live", "reconnecting", 3)).toEqual({ kind: "reconnecting", attempt: 3 });
    expect(bannerOf("resyncing", "live", 0)).toEqual({ kind: "resyncing" });
    expect(bannerOf("live", "stale", 0)).toEqual({ kind: "stale" });
    expect(bannerOf("live", "live", 0)).toBeNull();
  });
});

describe("roster providers (FB-49 P7)", () => {
  const info = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: id.toUpperCase(),
    version: "1.0.0",
    state: "on",
    capabilities: { sessions: true },
    texts: {},
    notices: [],
    ...extra,
  });

  it("is null for a snapshot without providers and the list when it has one", async () => {
    const legacy = await started(snapshot(1, [project(1)]));
    active = legacy.store;
    expect(legacy.store.getState().providers).toBeNull();
    legacy.store.stop();
    const real = await started(snapshot(1, [project(1)], { providers: [info("a")] as never }));
    active = real.store;
    expect(real.store.getState().providers?.map((p) => p.id)).toEqual(["a"]);
  });

  it("replaces a provider by id on provider.updated and appends a new one", async () => {
    const { store, ws } = await started(
      snapshot(1, [project(1)], { providers: [info("a")] as never }),
    );
    active = store;
    ws.receive(event(2, "provider.updated", { provider: info("a", { state: "restarting" }) }));
    ws.receive(event(3, "provider.updated", { provider: info("b") }));
    expect(store.getState().providers?.map((p) => `${p.id}:${p.state}`)).toEqual([
      "a:restarting",
      "b:on",
    ]);
    ws.receive(event(4, "provider.updated", { provider: { id: "c" } }));
    expect(store.getState().providers).toHaveLength(2);
  });

  it("drops the provider of a computer that machines.changed no longer lists", async () => {
    const machine = {
      label: "PC",
      link: "online",
      since: T,
      lastSeenAt: T,
      version: "0.3.0",
      os: "windows",
    };
    const { store, ws } = await started(
      snapshot(1, [project(1)], {
        providers: [info("a"), info("pc", { machine }), info("wsl", { machine })] as never,
      }),
    );
    active = store;
    const kept = { id: "wsl", ...machine, origin: "https://wsl.example", addedAt: T };
    ws.receive(event(2, "machines.changed", { items: [kept], pairings: [] }));
    expect(store.getState().providers?.map((p) => p.id)).toEqual(["a", "wsl"]);
  });

  it("starts a list from provider.updated when the snapshot had none", async () => {
    const { store, ws } = await started(snapshot(1, [project(1)]));
    active = store;
    ws.receive(event(2, "provider.updated", { provider: info("a") }));
    expect(store.getState().providers?.map((p) => p.id)).toEqual(["a"]);
  });
});
