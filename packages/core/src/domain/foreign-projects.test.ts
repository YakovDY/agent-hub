/**
 * FB-83 R3 (AD-119): two projects with the identical path, one of this computer and one of a
 * machine. Every file call of the process is recorded: nothing is touched for the machine's one,
 * and nothing about it reaches Claude.
 */
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PALETTE, type ProviderInfo, Session } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gatewayControl } from "../api/steer-control.ts";
import { EventBus } from "../events/bus.ts";
import { createLogger } from "../log.ts";
import { LaunchService } from "../providers/launch.ts";
import { MarkerMatcher } from "../providers/runtime/markers.ts";
import { type Db, openStore } from "../store/db.ts";
import {
  getForeignProject,
  getProject,
  insertProject,
  listProjects,
  listProjectsOf,
  localRoot,
  ownerPath,
  toWireProject,
} from "../store/projects.ts";
import { loadSessions, upsertSession } from "../store/sessions.ts";
import { ArtifactService } from "./artifacts.ts";
import { ConversationService, SessionNotFound } from "./conversation.ts";
import { foreignIsUnder, foreignRelativeCwd } from "./foreign-paths.ts";
import { applyProjectsReport, type ForeignProjectsDeps } from "./foreign-projects.ts";
import { ProjectHistory } from "./history.ts";
import { Membership } from "./membership.ts";
import { historyProject, Owners } from "./owners.ts";
import { rootConflict } from "./projects.ts";
import { type Change, type ProviderUpsert, Roster } from "./roster.ts";
import type { UploadService } from "./uploads.ts";

/** Every path handed to a file function while `recording`. */
const spy = vi.hoisted(() => ({ recording: false, paths: [] as string[] }));

vi.mock("node:fs", async (original) => wrapped(await original()));
vi.mock("node:fs/promises", async (original) => wrapped(await original()));

function wrapped(module: Record<string, unknown>): Record<string, unknown> {
  const wrap = (fn: (...args: unknown[]) => unknown) => {
    const out = (...args: unknown[]) => {
      if (spy.recording && typeof args[0] === "string") spy.paths.push(args[0]);
      return fn(...args);
    };
    // `realpathSync.native`, `stat.native` and the like.
    for (const [key, value] of Object.entries(fn)) {
      (out as unknown as Record<string, unknown>)[key] =
        typeof value === "function" ? wrap(value as typeof fn) : value;
    }
    return out;
  };
  const made = Object.fromEntries(
    Object.entries(module).map(([key, value]) => [
      key,
      typeof value === "function" && /^[a-z]/.test(key) ? wrap(value as never) : value,
    ]),
  );
  return { ...made, default: made };
}

const T = Date.parse("2026-12-22T10:00:00.000Z");
const at = (wall: number) => ({ wall, mono: wall });
const HOUR = 3_600_000;

describe("projects and sessions of a machine", () => {
  let dir: string;
  /** The folder both projects name. */
  let shared: string;
  let db: Db;
  let bus: EventBus;
  let roster: Roster;
  let owners: Owners;
  let deps: ForeignProjectsDeps;
  let machine: { link: string; since: string };
  let now: number;
  const events: Array<{ type: string; data: Record<string, unknown> }> = [];
  const log = createLogger({ dir: null });

  const providers = (): ProviderInfo[] => [
    {
      id: "claude",
      name: "Claude",
      version: "1",
      state: "on",
      capabilities: { sessions: true, launch: true, history: true, conversation: {} },
      texts: {},
      notices: [],
    },
    {
      id: "pc",
      name: "Agent Hub",
      version: "1",
      state: "on",
      capabilities: { sessions: true },
      texts: {},
      notices: [],
      machine: {
        label: "PC",
        link: machine.link as never,
        since: machine.since,
        lastSeenAt: null,
        version: null,
        os: null,
      },
    },
  ];

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "ah-foreign-")));
    shared = join(dir, "work", "shop");
    fs.mkdirSync(shared, { recursive: true });
    fs.writeFileSync(join(shared, "secret.txt"), "local");
    fs.writeFileSync(join(shared, "CLAUDE.md"), "local");
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
    events.length = 0;
    bus = new EventBus({ epoch: "ep_01ARZ3NDEKTSV4RRFFQ69G5FAV" });
    bus.subscribe((event) =>
      events.push({ type: event.type, data: event.data as Record<string, unknown> }),
    );
    now = T;
    machine = { link: "online", since: new Date(T - HOUR).toISOString() };
    owners = new Owners(db, () => "claude");
    roster = new Roster({
      roots: () =>
        listProjects(db).flatMap((row) => {
          const rootPath = localRoot(row);
          return rootPath === null
            ? []
            : [{ projectId: row.id, rootPath, sleepSweepMs: row.sleepSweepMs ?? null }];
        }),
      settings: () =>
        listProjects(db).map((row) => ({
          projectId: row.id,
          sleepSweepMs: row.sleepSweepMs ?? null,
        })),
      foreignProject: (owner, remoteId) => {
        const row = getForeignProject(db, owner, remoteId);
        return row ? { projectId: row.id, root: ownerPath(row) } : null;
      },
      sweepPaused: (projectId) => owners.sweepPaused(projectId, now),
      rosterWindowMs: 24 * HOUR,
      log,
    });
    owners.connect({
      providers,
      providerOf: (sessionId) => roster.entry(sessionId)?.record.provider ?? null,
      providerByPrefix: (sessionId) => (sessionId.startsWith("pc:") ? "pc" : null),
      projectOfSession: (sessionId) => roster.entry(sessionId)?.record.projectId ?? null,
    });
    deps = {
      db,
      bus,
      log,
      roster,
      attention: { forgetProject: () => {} },
      metrics: { censorProjectWaits: () => {} },
      rosterWindowMs: 24 * HOUR,
      now: () => now,
      added: (projectId) => owners.remember(projectId),
    };
    insertProject(db, {
      id: "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      root: { kind: "local", path: shared },
      name: "shop",
      color: "#46A758",
      paletteIndex: 3,
      shape: "cube",
      createdAt: T,
      updatedAt: T,
    });
  });

  afterEach(() => {
    spy.recording = false;
    spy.paths.length = 0;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const report = (
    projects: Array<{ remoteId: string; root: string; name?: string }>,
    complete = true,
  ) =>
    applyProjectsReport(deps, "pc", {
      complete,
      projects: projects.map((item) => ({
        name: "there",
        color: "#0090FF",
        shape: "drop",
        ignoredFolders: [],
        active: true,
        ...item,
      })),
    });

  const upsert = (
    id: string,
    cwd: string,
    extra: Partial<ProviderUpsert> = {},
    remoteId: string | null = "prj_remote",
  ): Change[] =>
    roster.upsert(
      "pc",
      id,
      {
        cwd,
        state: "idle",
        lastActivityAt: now,
        machine: remoteId === null ? {} : { projectRemoteId: remoteId },
        ...extra,
      },
      at(now),
    );

  const foreignRow = () => {
    const row = getForeignProject(db, "pc", "prj_remote");
    if (!row) throw new Error("no foreign project");
    return row;
  };

  const local = () => getProject(db, "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV");

  it("gives another project a free colour when a project here has the machine's", () => {
    db.prepare("UPDATE projects SET color = '#0090FF', palette_index = ?").run(
      PALETTE.indexOf("#0090FF"),
    );
    report([
      { remoteId: "prj_1", root: "/there/one" },
      { remoteId: "prj_2", root: "/there/two" },
    ]);
    const colors = ["prj_1", "prj_2"].map((id) => getForeignProject(db, "pc", id)?.color);
    expect(new Set([...colors, "#0090FF"]).size).toBe(3);
  });

  it("keeps both and touches nothing on this disk for the machine's one", async () => {
    report([{ remoteId: "prj_remote", root: shared, name: "shop" }]);
    const row = foreignRow();
    // First sight: the colour and shape of the local project of the same folder.
    expect(toWireProject(row)).toMatchObject({
      rootPath: shared,
      provider: "pc",
      color: "#46A758",
      shape: "cube",
    });
    expect(row.id).not.toBe(local()?.id);

    const reader = { listSessions: vi.fn(async () => []) };
    const call = vi.fn(async (_target: unknown, _op: string, _args: unknown) => ({
      available: true,
      options: [],
      sessionId: "x",
    }));
    const history = new ProjectHistory({
      reader,
      defaultProvider: "claude",
      project: (id) => {
        const found = getProject(db, id);
        return found ? historyProject(found) : null;
      },
      knownCwds: () => [shared],
      session: (sessionId) => roster.entry(sessionId)?.record,
      historyMs: 90 * 24 * HOUR,
      onHealth: () => {},
      // The machine has no history of its own yet.
      plugins: {
        providers: (owner) => (owner === null || owner === undefined ? [] : []),
        list: async () => ({ items: [], nextCursor: null }),
        coreId: (provider, id) => `${provider}:${id}`,
        ownId: () => null,
      },
    });
    const conversation = new ConversationService({
      defaultProvider: () => "claude",
      gateway: { call } as never,
      session: (sessionId) => roster.entry(sessionId)?.record,
      project: (id) => {
        const found = getProject(db, id);
        return found ? historyProject(found) : null;
      },
      projects: () => listProjects(db).map(historyProject),
      history,
      log,
    });
    const artifacts = new ArtifactService({
      defaultProvider: () => "claude",
      db,
      bus,
      log,
      roster,
      projectRoot: (id) => {
        const found = getProject(db, id);
        return found ? localRoot(found) : null;
      },
      locate: (sessionId) => conversation.locate(sessionId),
      maxBytes: 1024,
    });
    const markers = new MarkerMatcher({
      projects: () =>
        listProjects(db).flatMap((item) => {
          const root = localRoot(item);
          return root === null ? [] : [{ projectId: item.id, root }];
        }),
      markers: () => ["CLAUDE.md"],
    });
    const launch = new LaunchService({
      gateway: { call: call as never },
      providers,
      markersMatch: (id, provider) => markers.matches(id, provider),
      rootOf: (id) => owners.rootOf(id),
      ownerOf: (id) => owners.ofProject(id),
    });
    const control = gatewayControl({
      defaultProvider: () => "claude",
      gateway: {
        providerOf: (sessionId) => roster.entry(sessionId)?.record.provider ?? null,
        call: call as never,
      },
      uploads: {} as UploadService,
      launch,
      rootOf: (id) => owners.rootOf(id),
      machineOf: {
        project: (id) => owners.ofProject(id),
        session: (sessionId) => owners.ofSession(sessionId),
      },
    });

    spy.recording = true;
    const placed = upsert("pc:s1", shared, { state: "working" });
    expect(placed).toMatchObject([{ kind: "session", event: "added" }]);
    expect(Session.parse(roster.wireSession("pc:s1"))).toMatchObject({
      projectId: row.id,
      cwd: shared,
      relativeCwd: "",
    });
    upsert("pc:s2", join(shared, "src", "deep"));
    expect(roster.entry("pc:s2")?.record.relativeCwd).toBe("src/deep");

    await artifacts.onShared({
      sessionId: "pc:s1",
      path: "secret.txt",
      title: "t",
      note: null,
      key: "k",
    });
    await expect(artifacts.openFile("pc:s1", "secret.txt")).rejects.toMatchObject({
      code: "session_not_found",
    });
    expect(await artifacts.list("pc:s1")).toEqual([]);

    expect(await history.read(row.id, { limit: 50, cursor: null, now })).toMatchObject({
      items: [],
    });
    await expect(history.locate("abc", [historyProject(row)])).resolves.toBeNull();

    expect(await launch.candidates(row.id)).toEqual({ providers: [] });
    await expect(launch.pick(row.id, "claude")).rejects.toMatchObject({ statusCode: 422 });
    await expect(launch.pick(row.id, undefined)).rejects.toMatchObject({ statusCode: 422 });
    expect(await control.launch({ projectId: row.id, prompt: "go" })).toMatchObject({ ok: false });
    expect(
      await control.launch({ projectId: row.id, prompt: "go", provider: "claude" }),
    ).toMatchObject({ ok: false });
    expect(
      await control.launch({ projectId: row.id, prompt: "go", attachments: ["upl_1"] }),
    ).toMatchObject({ ok: false, status: 422 });
    // Unknown ids of the machine are never Claude's.
    expect(await control.continue({ sessionId: "pc:gone", text: "go" })).toMatchObject({
      ok: false,
    });
    expect(await control.continue({ sessionId: "other:gone", text: "go" })).toMatchObject({
      ok: false,
      status: 404,
    });
    await expect(conversation.locate("pc:gone")).rejects.toBeInstanceOf(SessionNotFound);
    expect(owners.providerOfSession("pc:gone")).toBe("pc");
    expect(owners.providerOfSession("gone:x")).toBe("gone");
    spy.recording = false;

    expect(spy.paths.filter((path) => path.includes("shop"))).toEqual([]);
    expect(reader.listSessions).not.toHaveBeenCalled();
    for (const [target] of call.mock.calls) {
      expect((target as { provider?: string }).provider).not.toBe("claude");
    }

    // The spy sees the same calls for the local project.
    spy.recording = true;
    expect(markers.matches("prj_01ARZ3NDEKTSV4RRFFQ69G5FAV", "claude")).toBe(true);
    roster.upsert("claude", "local-1", { cwd: shared, state: "idle" }, at(now));
    spy.recording = false;
    expect(spy.paths.filter((path) => path.includes("shop")).length).toBeGreaterThan(0);
    expect(roster.entry("local-1")?.record.projectId).toBe("prj_01ARZ3NDEKTSV4RRFFQ69G5FAV");
  });

  it("takes Windows and POSIX roots of another computer, around and inside a local one", () => {
    report([
      { remoteId: "win", root: "C:\\" },
      { remoteId: "slash", root: "/" },
      { remoteId: "above", root: join(dir, "work") },
      { remoteId: "inside", root: join(shared, "packages", "web") },
    ]);
    expect(listProjectsOf(db, "pc").map((row) => ownerPath(row))).toHaveLength(4);
    spy.recording = true;
    upsert("pc:w", "c:/Users/me/x", {}, "win");
    upsert("pc:r", "/etc", {}, "slash");
    upsert("pc:u", shared, {}, "above");
    spy.recording = false;
    expect(spy.paths).toEqual([]);
    expect(roster.entry("pc:w")?.record.relativeCwd).toBe("Users/me/x");
    expect(roster.entry("pc:r")?.record.relativeCwd).toBe("etc");
    expect(roster.entry("pc:u")?.record.relativeCwd).toBe("shop");
    // A local session there is still the local project's, whatever a machine registered.
    roster.upsert("claude", "local-1", { cwd: shared, state: "idle" }, at(now));
    expect(roster.entry("local-1")?.record.projectId).toBe("prj_01ARZ3NDEKTSV4RRFFQ69G5FAV");
  });

  it("reads a machine's paths as strings only", () => {
    expect(foreignIsUnder("C:\\Work\\Shop\\src", "c:/work/shop")).toBe(true);
    expect(foreignIsUnder("/Work/shop", "/work/shop")).toBe(false);
    expect(foreignIsUnder("/work/shop2", "/work/shop")).toBe(false);
    expect(foreignIsUnder("/work/shop/../x", "/work/shop")).toBe(false);
    expect(foreignIsUnder("C:\\x", "/")).toBe(false);
    expect(foreignRelativeCwd("C:\\", "C:\\a\\b")).toBe("a/b");
  });

  it("previous rules read a stored foreign root as no folder at all", () => {
    report([{ remoteId: "prj_remote", root: shared }]);
    const stored = db.prepare("SELECT root_path FROM projects WHERE owner = 'pc'").get() as {
      root_path: string;
    };
    expect(stored.root_path).toBe(`@pc:${shared}`);
    const old = [{ projectId: "foreign", rootPath: stored.root_path }];
    expect(new Membership({ realpath: (path) => path }).admit(shared, old)).toBeNull();
    expect(rootConflict(shared, [stored.root_path])).toBeNull();
    expect(fs.existsSync(stored.root_path)).toBe(false);
    expect(stored.root_path.startsWith("/")).toBe(false);
  });

  it("holds a session that came before its project's report, else drops it", () => {
    expect(upsert("pc:early", "C:\\work\\shop")).toEqual([]);
    expect(upsert("pc:lost", "C:\\other", {}, "never")).toEqual([]);
    expect(upsert("pc:none", "C:\\other", {}, null)).toEqual([]);
    expect(roster.size).toBe(0);
    report([{ remoteId: "prj_remote", root: "C:\\work\\shop" }]);
    const placed = roster.placeWaiting("pc", at(now));
    expect(placed).toMatchObject([{ kind: "session", event: "added" }]);
    expect(roster.entry("pc:early")?.record.projectId).toBe(foreignRow().id);
    expect(roster.entry("pc:lost")).toBeUndefined();
    expect(roster.placeWaiting("pc", at(now))).toEqual([]);
  });

  it("keeps the user's name, colour and switch, and deletes what a complete report leaves out", () => {
    report([{ remoteId: "prj_remote", root: "/w/x", name: "x" }]);
    const id = foreignRow().id;
    db.prepare("UPDATE projects SET name = 'mine', color = '#000000', active = 0").run();
    report([{ remoteId: "prj_remote", root: "/w/x", name: "renamed there" }]);
    expect(getProject(db, id)).toMatchObject({ name: "mine", color: "#000000", active: false });
    upsert("pc:s", "/w/x");
    upsertSession(db, roster.entry("pc:s")?.record as never);
    report([], false);
    expect(getProject(db, id)).not.toBeNull();
    report([]);
    expect(getProject(db, id)).toBeNull();
    expect(roster.entry("pc:s")).toBeUndefined();
    expect(loadSessions(db)).toEqual([]);
    expect(events.map((event) => event.type)).toContain("project.removed");
    expect(events.find((event) => event.type === "session.removed")?.data).toMatchObject({
      sessionId: "pc:s",
      reason: "project_removed",
    });
    expect(owners.isForeignProject(id)).toBe(true);
    // The same folder under a new id there.
    report([{ remoteId: "again", root: "/w/x" }]);
    expect(listProjectsOf(db, "pc")).toHaveLength(1);
  });

  it("loads a stored session of a machine with the folder cut as a string", () => {
    report([{ remoteId: "prj_remote", root: "C:\\work\\shop" }]);
    upsert("pc:s", "C:\\work\\shop\\src\\a");
    upsertSession(db, roster.entry("pc:s")?.record as never);
    expect(loadSessions(db)).toMatchObject([{ sessionId: "pc:s", relativeCwd: "src/a" }]);
  });

  it("sleeps and wakes with the machine and is not swept while it is away", () => {
    report([{ remoteId: "prj_remote", root: "/w/x" }]);
    upsert("pc:working", "/w/x", { state: "working" });
    upsert("pc:waiting", "/w/x", { state: "waiting", waitingFor: "permission_prompt" });
    upsert("pc:idle", "/w/x", { state: "idle" });
    const ids = ["pc:working", "pc:waiting", "pc:idle"];
    const offline = () => {
      machine = { link: "offline", since: new Date(now).toISOString() };
      for (const id of ids) {
        upsert(id, "/w/x", { state: "asleep", live: false, stateSince: now, lastActivityAt: T });
      }
    };
    now = T + 30_000;
    offline();
    expect(ids.map((id) => roster.entry(id)?.record.state)).toEqual(["asleep", "asleep", "asleep"]);
    now = T + 60 * HOUR;
    expect(roster.sweepAsleep(now, () => 0)).toEqual([]);
    // Back: the link is online before the last facts arrive; the sweep still waits.
    machine = { link: "online", since: new Date(now).toISOString() };
    expect(roster.sweepAsleep(now, () => 0)).toEqual([]);
    upsert("pc:working", "/w/x", { state: "working", stateSince: T });
    upsert("pc:idle", "/w/x", { state: "idle", stateSince: T, lastActivityAt: now });
    expect(roster.entry("pc:working")?.record).toMatchObject({
      state: "working",
      live: true,
      stateSince: T,
      removedAt: null,
    });
    // One still asleep a while after the return is swept like any other.
    now += 61_000;
    expect(roster.sweepAsleep(now + 25 * HOUR, () => 0).map((e) => e.record.sessionId)).toEqual([
      "pc:waiting",
    ]);
  });

  it("takes the seen mark of the machine at first sight, and keeps its own afterwards", () => {
    report([{ remoteId: "prj_remote", root: "/w/x" }]);
    const turn = (lastTurnEndAt: number, seenTurnEndAt?: number) =>
      upsert("pc:s", "/w/x", {
        lastTurnEndAt,
        machine: {
          projectRemoteId: "prj_remote",
          ...(seenTurnEndAt === undefined ? {} : { seenTurnEndAt }),
        },
      });
    turn(T - HOUR, T - HOUR);
    expect(roster.wireSession("pc:s")?.unseenTurnEndAt).toBeNull();
    turn(T);
    expect(roster.wireSession("pc:s")?.unseenTurnEndAt).toBe(new Date(T).toISOString());
    // Read there later: here it is still news.
    turn(T, T);
    expect(roster.wireSession("pc:s")?.unseenTurnEndAt).toBe(new Date(T).toISOString());
  });

  it("removes here what the user removed there, and work brings it back", () => {
    report([{ remoteId: "prj_remote", root: "/w/x" }]);
    upsert("pc:idle", "/w/x", { state: "idle" });
    const removed = roster.upsert(
      "pc",
      "pc:idle",
      { machine: { removedByUser: true } },
      at(now + 1000),
    );
    expect(removed).toContainEqual(expect.objectContaining({ kind: "removed", reason: "user" }));
    expect(roster.isInRoster("pc:idle", now + 1000)).toBe(false);
    upsert("pc:idle", "/w/x", { state: "working" });
    expect(roster.isInRoster("pc:idle", now + 1000)).toBe(true);
  });
});
