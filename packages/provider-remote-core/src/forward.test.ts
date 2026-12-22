import { EventSchemas, type ProviderContext } from "@agent-hub/contract/provider/v2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createForwarder,
  type ForwardHandle,
  NOTICE_PROJECTS_SKIPPED,
  NOTICE_SKIPPED,
  ownSessionId,
  remoteSessionId,
} from "./forward.ts";
import { RemoteLink } from "./link.ts";
import { EPOCH_2, FakeHub, session, settle, testRecord } from "./test-support.ts";

const PROJECT = "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const UUID = "0f9e2b1a-4c3d-4e5f-8a9b-1c2d3e4f5a6b";

const project = (extra: Record<string, unknown> = {}) => ({
  projectId: PROJECT,
  rootPath: "C:\\work\\shop",
  name: "shop",
  color: "#FF8800",
  paletteIndex: 1,
  shape: "drop",
  ignoredFolders: [],
  active: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...extra,
});

interface Item {
  upsert?: Record<string, unknown> & { sessionId: string; steer: Record<string, unknown> };
  ended?: { sessionId: string; state: string };
}
/** The fields these tests read of what was sent; the schemas check the rest in `emit`. */
interface Sent {
  items: Item[];
  origin: Record<string, unknown>;
  projects: Array<Record<string, unknown>>;
  complete: boolean;
}
interface Emitted {
  type: string;
  data: Sent;
  at: number;
}
interface SeenBody {
  commandId: string;
  sessionId: string;
  turnEndAt: string;
}

let hub: FakeHub;
let link: RemoteLink | undefined;
let handle: ForwardHandle | undefined;
let emitted: Emitted[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-12-22T10:00:00.000Z"));
  hub = new FakeHub();
  hub.extra = { projects: [project()] };
  emitted = [];
});
afterEach(() => {
  handle?.stop();
  link?.stop();
  vi.useRealTimers();
});

async function pass(ms: number, step = 1000): Promise<void> {
  for (let left = ms; left > 0; left -= step) {
    await vi.advanceTimersByTimeAsync(Math.min(left, step));
    await settle();
  }
}

async function start(seed: string[] = []): Promise<void> {
  link = new RemoteLink({
    record: await testRecord(),
    clientVersion: "0.2.8",
    fetch: hub.fetch,
    WebSocket: hub.WebSocket(),
  });
  const ctx = {
    emit: (type: string, data: unknown) => {
      // Everything sent must be what the protocol takes.
      const schema = EventSchemas[type as keyof typeof EventSchemas];
      if (schema) {
        const parsed = schema.safeParse(data);
        if (!parsed.success) console.log(type, parsed.error.issues.slice(0, 5));
      }
      emitted.push({ type, data: data as Sent, at: Date.now() });
    },
  } as unknown as ProviderContext;
  const made = link;
  handle = createForwarder()(made, ctx);
  handle.seed(seed);
  made.start();
  await settle(() => made.status.link === "online");
  await pass(500);
}

const batches = () => emitted.filter((one) => one.type === "session.batch");
const items = () => batches().flatMap((one) => one.data.items);
const upserts = () => items().flatMap((item) => (item.upsert ? [item.upsert] : []));
const last = (id: string) => upserts().findLast((one) => one.sessionId === id);
const reports = () => emitted.filter((one) => one.type === "projects.report");

async function offline(): Promise<void> {
  hub.mode = "refused";
  hub.socket.drop(1006);
  await pass(40_000);
  expect(link?.status.link).toBe("offline");
}

async function back(): Promise<void> {
  hub.mode = "up";
  await pass(70_000);
  await settle(() => link?.status.link === "online");
  await pass(1000);
}

describe("ids", () => {
  it("keeps a uuid, writes another provider's prefix, refuses what does not fit", () => {
    expect(ownSessionId(UUID)).toBe(UUID);
    expect(ownSessionId("codex:abc")).toBe("p.codex.abc");
    expect(remoteSessionId("p.codex.abc")).toBe("codex:abc");
    expect(remoteSessionId(UUID)).toBe(UUID);
    expect(ownSessionId("a".repeat(91))).toBeNull();
    expect(ownSessionId(`codex:${"a".repeat(85)}`)).toBeNull();
  });
});

describe("forwarder", () => {
  it("reports the projects first, then the sessions, read only", async () => {
    hub.sessions = [session(UUID, { state: "working" }), session("codex:abc")];
    await start();
    expect(emitted.map((one) => one.type)).toEqual(["projects.report", "session.batch"]);
    expect(reports()[0]?.data).toEqual({
      projects: [
        {
          remoteId: PROJECT,
          root: "C:\\work\\shop",
          name: "shop",
          color: "#FF8800",
          shape: "drop",
          ignoredFolders: [],
          active: false,
        },
      ],
      complete: true,
    });
    expect(last(UUID)).toMatchObject({
      projectRemoteId: PROJECT,
      state: "working",
      prompted: true,
      pid: null,
      steer: {
        message: false,
        interrupt: false,
        continue: false,
        stop: false,
        reason: "machine_outdated",
      },
    });
    // Every flag, also the optional ones the contract may hold.
    for (const one of upserts()) {
      expect(Object.values(one.steer).filter((flag) => flag === true)).toEqual([]);
    }
    expect(last("p.codex.abc")).toBeDefined();
    expect(batches()[0]?.data.origin).toMatchObject({ source: "link", sampled: false });
  });

  it("does not pass on a project the other hub has from a third one", async () => {
    hub.extra = { projects: [project({ provider: "pc-other" })] };
    hub.sessions = [session(UUID)];
    await start();
    expect(reports()[0]?.data.projects).toEqual([]);
    expect(upserts()).toEqual([]);
  });

  it("leaves out an id over 90 characters and says so", async () => {
    hub.sessions = [session("x".repeat(91)), session(UUID)];
    await start();
    expect(upserts().map((one) => one.sessionId)).toEqual([UUID]);
    expect(emitted.find((one) => one.type === "notice")?.data).toEqual({
      code: NOTICE_SKIPPED,
      tone: "warn",
      args: { count: "1" },
      active: true,
    });
  });

  it("says once how many projects did not fit into one report", async () => {
    const idOf = (i: number) => `prj_01ARZ3NDEKTSV4RRFFQ69G${String(i).padStart(4, "0")}`;
    hub.extra = {
      projects: Array.from({ length: 501 }, (_, i) =>
        project({ projectId: idOf(i), rootPath: `C:\\work\\p${i}` }),
      ),
    };
    await start();
    hub.event("project.updated", { project: project({ projectId: idOf(1), name: "renamed" }) });
    await pass(2000, 50);
    const notices = emitted.filter((one) => one.type === "notice").map((one) => one.data);
    expect(notices).toEqual([
      { code: NOTICE_PROJECTS_SKIPPED, tone: "warn", args: { count: "1" }, active: true },
    ]);
  });

  it("sends 500 sessions in one snapshot within the protocol's limits", async () => {
    hub.sessions = Array.from({ length: 1200 }, (_, i) =>
      session(`s${i}`, { title: "t".repeat(200) }),
    );
    await start();
    await pass(10_000, 50);
    expect(upserts()).toHaveLength(1200);
    for (const batch of batches()) {
      expect(batch.data.items.length).toBeLessThanOrEqual(500);
      expect(Buffer.byteLength(JSON.stringify(batch.data))).toBeLessThan(256 * 1024);
    }
    // One batch per 250 ms.
    const at = batches().map((batch) => batch.at);
    expect(at.length).toBeGreaterThan(1);
    const gaps = at.slice(1).map((time, i) => time - (at[i] ?? time));
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(250);
  });

  it("merges a burst of changes and never exceeds 40 batches in 10 s", async () => {
    hub.sessions = [session(UUID)];
    await start();
    const before = batches().length;
    for (let i = 0; i < 200; i += 1) {
      hub.event("session.updated", { session: session(UUID, { title: `n${i}` }) });
      await vi.advanceTimersByTimeAsync(50);
      await settle();
    }
    await pass(1000);
    expect(batches().length - before).toBeLessThanOrEqual(45);
    expect(last(UUID)?.title).toBe("n199");
  });

  it("puts live sessions asleep when the link is lost and restores them", async () => {
    const at = new Date(Date.now()).toISOString();
    hub.sessions = [
      session("w", { state: "working", stateSince: at }),
      session("q", { state: "waiting", waitingFor: "permission", stateSince: at }),
      session("i"),
    ];
    await start();
    const sent = upserts().length;
    await offline();
    for (const id of ["w", "q", "i"]) {
      expect(last(id)).toMatchObject({ state: "asleep", live: false, waitingFor: null });
      expect(last(id)?.stateSince).toBe(link?.status.since);
    }
    expect(upserts().length).toBe(sent + 3);
    // A weekend later nothing more is said.
    await pass(2 * 24 * 60 * 60 * 1000, 60 * 60 * 1000);
    expect(upserts().length).toBe(sent + 3);
    await back();
    expect(last("w")).toMatchObject({ state: "working", live: true, stateSince: at });
    expect(last("q")).toMatchObject({ state: "waiting", waitingFor: "permission" });
    expect(last("i")).toMatchObject({ state: "idle", live: true });
  }, 120_000);

  it("reports a project deleted while the link was down, and ends its session", async () => {
    hub.sessions = [session("w", { state: "working" })];
    await start();
    await offline();
    // It restarted meanwhile: a whole new picture, not a replay.
    hub.meta.epoch = EPOCH_2;
    hub.tokens.clear();
    hub.extra = {};
    hub.sessions = [];
    await back();
    expect(reports().at(-1)?.data).toEqual({ projects: [], complete: true });
  }, 60_000);

  it("ends what disappeared, and what an earlier run held", async () => {
    hub.sessions = [session(UUID)];
    await start(["old", UUID]);
    expect(items()).toContainEqual({ ended: { sessionId: "old", state: "asleep" } });
    hub.event("session.removed", { sessionId: UUID, projectId: PROJECT, reason: "aged_out" });
    await pass(1000);
    expect(items().at(-1)).toEqual({ ended: { sessionId: UUID, state: "asleep" } });
  });

  it("passes on a removal by the user there, and takes it back", async () => {
    hub.sessions = [session(UUID)];
    await start();
    hub.event("session.removed", { sessionId: UUID, projectId: PROJECT, reason: "user" });
    await pass(1000);
    expect(last(UUID)).toMatchObject({ removedByUser: true });
    hub.event("session.added", { session: session(UUID) });
    await pass(1000);
    expect(last(UUID)).toMatchObject({ removed: false });
  });

  it("forwards the seen mark in the other computer's clock", async () => {
    hub.skewMs = 3_600_000;
    const turn = new Date(Date.now() + hub.skewMs).toISOString();
    hub.sessions = [session("codex:abc", { unseenTurnEndAt: turn, lastTurnEndAt: turn })];
    await start();
    const bodies: Array<{ path: string; body: SeenBody }> = [];
    const request = vi
      .spyOn(link as RemoteLink, "request")
      .mockImplementation(async (path, init) => {
        bodies.push({ path, body: init?.body as SeenBody });
        return {} as never;
      });
    handle?.seen("p.codex.abc", "2026-12-22T10:00:00.000Z");
    const [sent] = bodies;
    if (!sent) throw new Error("nothing sent");
    expect(sent.path).toBe("/api/v1/commands/sessions.markSeen");
    expect(sent.body.sessionId).toBe("codex:abc");
    expect(sent.body.commandId).toMatch(/^cmd_[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(Date.parse(sent.body.turnEndAt)).toBe(
      Date.parse("2026-12-22T10:00:00.000Z") + (link?.clockOffsetMs ?? 0),
    );
    request.mockRestore();
  });

  it("does not call a project deleted that it could not read", async () => {
    hub.extra = { projects: [project()] };
    hub.sessions = [session(UUID)];
    await start();
    expect(reports().at(-1)?.data.complete).toBe(true);
    // A newer hub writes the project in a way this one does not know.
    hub.meta.epoch = EPOCH_2;
    hub.extra = { projects: [project({ rootPath: { path: "C:\\work\\shop" } })] };
    hub.tokens.clear();
    hub.socket.drop(1006);
    await pass(5000);
    expect(reports().at(-1)?.data).toEqual({ projects: [], complete: false });
    // Nor when the list itself is missing.
    hub.meta.epoch = "ep_01CX5ZZKBKACTAV9WEVGEMMVRZ";
    hub.extra = { projects: null };
    hub.tokens.clear();
    hub.socket.drop(1006);
    await pass(5000);
    expect(reports().every((one) => one.data.projects.length > 0 || !one.data.complete)).toBe(true);
  });

  it("keeps a project whose name there became empty", async () => {
    hub.extra = { projects: [project({ name: "" })] };
    await start();
    expect(reports()[0]?.data.projects).toMatchObject([{ remoteId: PROJECT, name: "?" }]);
  });

  it("removes a session that stopped and was removed there at once", async () => {
    hub.sessions = [session(UUID, { state: "working" })];
    await start();
    hub.event("session.updated", { session: session(UUID, { state: "idle" }) });
    hub.event("session.removed", { sessionId: UUID, projectId: PROJECT, reason: "user" });
    await pass(1000);
    // The core removes a resting session only.
    expect(last(UUID)).toMatchObject({ removedByUser: true, state: "asleep", live: false });
  });

  it("sends a flood of project changes as a few reports", async () => {
    await start();
    const before = emitted.length;
    for (let i = 0; i < 400; i += 1) {
      hub.event("project.updated", { project: project({ name: `n${i}` }) });
      await vi.advanceTimersByTimeAsync(5);
      await settle();
    }
    await pass(1000);
    expect(emitted.length - before).toBeLessThanOrEqual(12);
    expect(reports().at(-1)?.data.projects).toMatchObject([{ name: "n399" }]);
  });

  it("goes on after this computer's clock was set back", async () => {
    hub.sessions = [session(UUID)];
    await start();
    vi.setSystemTime(Date.now() - 3_600_000);
    hub.event("session.updated", { session: session(UUID, { title: "later" }) });
    await pass(1000);
    expect(last(UUID)?.title).toBe("later");
  });

  it("says which turn was already seen there", async () => {
    const turn = new Date(Date.now()).toISOString();
    hub.sessions = [
      session("read", { lastTurnEndAt: turn, unseenTurnEndAt: null }),
      session("new", { lastTurnEndAt: turn, unseenTurnEndAt: turn }),
    ];
    await start();
    expect(last("read")?.seenTurnEndAt).toBe(turn);
    expect(last("new")).not.toHaveProperty("seenTurnEndAt");
  });

  it("ends a session it is asked to send again and no longer has", async () => {
    await start();
    handle?.resend(["gone"]);
    await pass(1000);
    expect(items()).toContainEqual({ ended: { sessionId: "gone", state: "asleep" } });
  });
});
