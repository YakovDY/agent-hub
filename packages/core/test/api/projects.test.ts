import { readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CommandRejected,
  ErrorEnvelope,
  EventEnvelope,
  PALETTE,
  type Project,
  ProjectRegisteredData,
  ProjectsRegisterAccepted,
  ProjectsRemoveAccepted,
  ProjectsSetActiveAccepted,
  ProjectsUpdateAccepted,
  ProjectUpdatedData,
  Snapshot,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, type HttpResult, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";
import { seedSession, sessionIds } from "../support/sessions.ts";
import { authed, signedIn } from "../support/ws.ts";

function expectRejected(result: HttpResult, status: number, code: string): void {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  expect(CommandRejected.parse(result.body).error.code).toBe(code);
}

function expectBadRequest(result: HttpResult): void {
  expect(result.status, JSON.stringify(result.body)).toBe(400);
  expect(ErrorEnvelope.parse(result.body).error.code).toBe("bad_request");
}

function count(api: TestApi, table: "projects" | "commands" | "sessions"): number {
  return (api.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
}

/** Names, sizes and mtimes of everything under `dir`, the dir itself included. */
function fingerprint(dir: string): string {
  const entries = readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
  return JSON.stringify([
    statSync(dir).mtimeMs,
    ...entries.map((entry) => {
      const stat = statSync(join(dir, entry));
      return [entry, stat.size, stat.mtimeMs];
    }),
  ]);
}

describe("project commands", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let home: string;
  let client: DeviceClient;
  let events: EventEnvelope[];

  beforeEach(async () => {
    sandbox = createSandbox("api-projects");
    home = sandbox.dir("home");
    api = await createTestApi({ homeDir: home, fakeClock: true });
    client = await pairedDevice(api);
    events = [];
    api.bus.subscribe((event) => events.push(event));
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  async function register(body: Record<string, unknown>): Promise<Project> {
    const response = await client.command("projects.register", {
      commandId: newCommandId(),
      ...body,
    });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return ProjectsRegisterAccepted.parse(response.body).result.project;
  }

  it("registers an absolute path: realpath, basename, first palette colour, one event", async () => {
    const dir = sandbox.dir("home/work/shop");
    symlinkSync(dir, join(sandbox.root, "shop-link"));
    const commandId = newCommandId();
    const response = await client.command("projects.register", {
      commandId,
      path: join(sandbox.root, "shop-link"),
    });
    expect(response.status).toBe(200);
    const accepted = ProjectsRegisterAccepted.parse(response.body);
    expect(accepted).toMatchObject({ commandId, status: "accepted" });
    const project = accepted.result.project;
    expect(project).toEqual({
      projectId: expect.stringMatching(/^prj_[0-9A-HJKMNP-TV-Z]{26}$/),
      name: "shop",
      rootPath: dir,
      color: "#E5484D",
      active: true,
      shape: "dome",
      ignoredFolders: [],
      sleepSweepMs: 86_400_000,
      groupAsleep: true,
      createdAt: new Date(api.clock.now).toISOString(),
      updatedAt: new Date(api.clock.now).toISOString(),
    });
    expect(events.map((e) => e.type)).toEqual(["project.registered"]);
    expect(ProjectRegisteredData.parse(events[0]?.data)).toEqual({ project });
  });

  it("registers a ~-relative path against $HOME, with a given name and colour", async () => {
    const dir = sandbox.dir("home/blog");
    const project = await register({ path: "~/blog", name: "My blog", color: "#123ABC" });
    expect(project).toMatchObject({ rootPath: dir, name: "My blog", color: "#123ABC" });
    const row = api.db.prepare("SELECT palette_index FROM projects").get() as {
      palette_index: number | null;
    };
    expect(row.palette_index).toBeNull();
    // A palette colour given explicitly counts as used.
    sandbox.dir("home/b");
    const second = await register({ path: "~/b", color: "#E5484D" });
    expect(second.color).toBe("#E5484D");
    sandbox.dir("home/c");
    expect((await register({ path: "~/c" })).color).toBe(PALETTE[1]);
  });

  it("assigns palette colours in order, then the least-used with the lowest index", async () => {
    const colors: string[] = [];
    const projects: Project[] = [];
    for (let i = 0; i < 14; i += 1) {
      sandbox.dir(`home/p${i}`);
      const project = await register({ path: `~/p${i}` });
      projects.push(project);
      colors.push(project.color);
    }
    expect(colors.slice(0, 12)).toEqual([...PALETTE]);
    expect(colors[12]).toBe(PALETTE[0]);
    expect(colors[13]).toBe(PALETTE[1]);

    // Recolouring the amber project off-palette frees index 2.
    const update = await client.command("projects.update", {
      commandId: newCommandId(),
      projectId: projects[2]?.projectId,
      color: "#010203",
    });
    expect(update.status).toBe(200);
    sandbox.dir("home/p14");
    expect((await register({ path: "~/p14" })).color).toBe(PALETTE[2]);
  });

  it("refuses bad paths with their codes and stores nothing", async () => {
    sandbox.dir("home/shop/api");
    writeFileSync(join(home, "notes.txt"), "x");
    await register({ path: "~/shop" });
    const before = count(api, "projects");
    events.length = 0;

    const cases: Array<[string, number, string]> = [
      [join(home, "missing"), 400, "path_not_found"],
      [join(home, "notes.txt", "deeper"), 400, "path_not_found"],
      [join(home, "notes.txt"), 400, "path_not_directory"],
      ["/", 400, "path_forbidden"],
      ["~", 400, "path_forbidden"],
      [home, 400, "path_forbidden"],
      [join(home, "shop"), 409, "path_already_registered"],
      ["~/shop/", 409, "path_already_registered"],
      [join(home, "shop", "api"), 409, "path_overlaps"],
      [sandbox.root, 409, "path_overlaps"],
    ];
    for (const [path, status, code] of cases) {
      const response = await client.command("projects.register", {
        commandId: newCommandId(),
        path,
      });
      expectRejected(response, status, code);
    }
    expect(count(api, "projects")).toBe(before);
    expect(events).toEqual([]);
  });

  it("refuses a path that is neither absolute nor ~-prefixed with a bad_request envelope", async () => {
    const commandId = newCommandId();
    for (const path of ["relative/dir", "", "~other/x", 42]) {
      expectBadRequest(await client.command("projects.register", { commandId, path }));
    }
    for (const name of ["", "n".repeat(65)]) {
      expectBadRequest(
        await client.command("projects.register", { commandId, path: "/tmp", name }),
      );
    }
    // Not stored: the same id is still free for a valid command.
    expect(count(api, "commands")).toBe(0);
    sandbox.dir("home/ok");
    const ok = await client.command("projects.register", { commandId, path: "~/ok" });
    expect(ok.status).toBe(200);
  });

  it("refuses a lower-case or malformed colour with color_invalid, stored like any answer", async () => {
    sandbox.dir("home/a");
    for (const color of ["#e5484d", "#E5484", "red", ""]) {
      const commandId = newCommandId();
      const body = { commandId, path: "~/a", color };
      const first = await client.command("projects.register", body);
      expectRejected(first, 400, "color_invalid");
      const repeat = await client.command("projects.register", body);
      expect(repeat).toMatchObject({ status: 400, body: first.body });
    }
    expect(count(api, "projects")).toBe(0);
    expect(events).toEqual([]);
  });

  it("renames and recolours, emitting project.updated with the full project", async () => {
    sandbox.dir("home/shop");
    const project = await register({ path: "~/shop" });
    events.length = 0;
    api.clock.now += 5_000;

    const renamed = await client.command("projects.update", {
      commandId: newCommandId(),
      projectId: project.projectId,
      name: "Shop",
    });
    expect(renamed.status).toBe(200);
    const afterRename = ProjectsUpdateAccepted.parse(renamed.body).result.project;
    expect(afterRename).toEqual({
      ...project,
      name: "Shop",
      updatedAt: new Date(api.clock.now).toISOString(),
    });

    const recoloured = await client.command("projects.update", {
      commandId: newCommandId(),
      projectId: project.projectId,
      name: "Shop 2",
      color: "#0090FF",
    });
    const afterRecolour = ProjectsUpdateAccepted.parse(recoloured.body).result.project;
    expect(afterRecolour).toMatchObject({ name: "Shop 2", color: "#0090FF" });

    expect(events.map((e) => e.type)).toEqual(["project.updated", "project.updated"]);
    expect(events.map((e) => ProjectUpdatedData.parse(e.data).project)).toEqual([
      afterRename,
      afterRecolour,
    ]);
  });

  it("gives a new project the dome, or the shape it was registered with (AD-93)", async () => {
    sandbox.dir("home/a");
    sandbox.dir("home/b");
    expect((await register({ path: "~/a" })).shape).toBe("dome");
    const eared = await register({ path: "~/b", shape: "eared" });
    expect(eared.shape).toBe("eared");
    expect(ProjectRegisteredData.parse(events.at(-1)?.data).project.shape).toBe("eared");
    expectBadRequest(
      await client.command("projects.register", {
        commandId: newCommandId(),
        path: "~/a",
        shape: "blob",
      }),
    );
  });

  it("changes the shape: stored, accepted with the full project, one project.updated", async () => {
    sandbox.dir("home/shop");
    const project = await register({ path: "~/shop" });
    for (const shape of ["drop", "cube", "eared", "dome"] as const) {
      events.length = 0;
      api.clock.now += 1_000;
      const response = await client.command("projects.update", {
        commandId: newCommandId(),
        projectId: project.projectId,
        shape,
      });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const accepted = ProjectsUpdateAccepted.parse(response.body).result.project;
      expect(accepted).toEqual({
        ...project,
        shape,
        updatedAt: new Date(api.clock.now).toISOString(),
      });
      expect(events.map((e) => e.type)).toEqual(["project.updated"]);
      expect(ProjectUpdatedData.parse(events[0]?.data).project).toEqual(accepted);
      const stored = api.db
        .prepare("SELECT shape FROM projects WHERE id = ?")
        .get(project.projectId) as { shape: string };
      expect(stored.shape).toBe(shape);
    }
  });

  it("refuses a shape outside the enum: 400, nothing stored or announced", async () => {
    sandbox.dir("home/shop");
    const project = await register({ path: "~/shop" });
    events.length = 0;
    expectBadRequest(
      await client.command("projects.update", {
        commandId: newCommandId(),
        projectId: project.projectId,
        shape: "blob",
      }),
    );
    const stored = api.db
      .prepare("SELECT shape FROM projects WHERE id = ?")
      .get(project.projectId) as { shape: string };
    expect(stored.shape).toBe("dome");
    expect(events).toEqual([]);
  });

  it("reads a stored shape outside the enum as dome and carries the shape in the snapshot", async () => {
    const snap = () =>
      client.http({ method: "GET", url: "/api/v1/snapshot", token: client.token ?? "" });
    sandbox.dir("home/shop");
    const project = await register({ path: "~/shop" });
    api.db.prepare("UPDATE projects SET shape = 'blob' WHERE id = ?").run(project.projectId);
    const snapshot = Snapshot.parse((await snap()).body);
    expect(snapshot.projects.find((p) => p.projectId === project.projectId)?.shape).toBe("dome");
    api.db.prepare("UPDATE projects SET shape = 'drop' WHERE id = ?").run(project.projectId);
    const again = Snapshot.parse((await snap()).body);
    expect(again.projects.find((p) => p.projectId === project.projectId)?.shape).toBe("drop");
  });

  it("switches a project inactive and back: event once, no-op on the same value", async () => {
    sandbox.dir("home/shop");
    const project = await register({ path: "~/shop" });
    expect(project.active).toBe(true);
    events.length = 0;
    api.clock.now += 5_000;

    const off = await client.command("projects.setActive", {
      commandId: newCommandId(),
      projectId: project.projectId,
      active: false,
    });
    expect(off.status).toBe(200);
    const inactive = ProjectsSetActiveAccepted.parse(off.body).result.project;
    expect(inactive).toEqual({
      ...project,
      active: false,
      updatedAt: new Date(api.clock.now).toISOString(),
    });
    expect(events.map((e) => e.type)).toEqual(["project.updated"]);
    expect(ProjectUpdatedData.parse(events[0]?.data).project).toEqual(inactive);

    api.clock.now += 5_000;
    const again = await client.command("projects.setActive", {
      commandId: newCommandId(),
      projectId: project.projectId,
      active: false,
    });
    expect(ProjectsSetActiveAccepted.parse(again.body).result.project).toEqual(inactive);
    expect(events).toHaveLength(1);

    const row = api.db.prepare("SELECT active FROM projects WHERE id = ?").get(project.projectId);
    expect(row).toEqual({ active: 0 });
    const snapRes = await client.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: client.token ?? "",
    });
    expect(Snapshot.parse(snapRes.body).projects.map((p) => p.active)).toEqual([false]);

    const on = await client.command("projects.setActive", {
      commandId: newCommandId(),
      projectId: project.projectId,
      active: true,
    });
    expect(ProjectsSetActiveAccepted.parse(on.body).result.project.active).toBe(true);
    expect(events).toHaveLength(2);
  });

  it("refuses to switch an unknown project", async () => {
    const result = await client.command("projects.setActive", {
      commandId: newCommandId(),
      projectId: "prj_00000000000000000000000000",
      active: false,
    });
    expectRejected(result, 404, "project_not_found");
    expect(events).toEqual([]);
  });

  it("refuses updates of unknown projects, bad colours and empty bodies", async () => {
    sandbox.dir("home/shop");
    const project = await register({ path: "~/shop" });
    events.length = 0;
    expectRejected(
      await client.command("projects.update", {
        commandId: newCommandId(),
        projectId: "prj_01J00000000000000000000000",
        name: "x",
      }),
      404,
      "project_not_found",
    );
    for (const color of ["#0090ff", "blue"]) {
      expectRejected(
        await client.command("projects.update", {
          commandId: newCommandId(),
          projectId: project.projectId,
          color,
        }),
        400,
        "color_invalid",
      );
    }
    expectBadRequest(
      await client.command("projects.update", {
        commandId: newCommandId(),
        projectId: project.projectId,
      }),
    );
    expectBadRequest(
      await client.command("projects.update", {
        commandId: newCommandId(),
        projectId: project.projectId,
        name: "",
      }),
    );
    expect(events).toEqual([]);
  });

  it("removes a project: session.removed per roster session, then project.removed", async () => {
    const dir = sandbox.dir("home/shop");
    writeFileSync(join(dir, "README.md"), "hello");
    sandbox.dir("home/shop/src");
    const untouched = fingerprint(dir);
    const project = await register({ path: "~/shop" });
    sandbox.dir("home/other");
    const other = await register({ path: "~/other" });

    const now = api.clock.now;
    const hour = 3_600_000;
    const seed = (sessionId: string, projectId: string, extra: Record<string, unknown>) =>
      seedSession(api.db, { sessionId, projectId, lastActivityAt: now - hour, ...extra });
    seed("s-recent", project.projectId, { lastActivityAt: now - hour });
    seed("s-older", project.projectId, { lastActivityAt: now - 2 * hour });
    seed("s-live", project.projectId, { live: true, lastActivityAt: now - 100 * hour });
    seed("s-aged", project.projectId, { lastActivityAt: now - 49 * hour });
    seed("s-removed", project.projectId, { removedAt: now - 10, lastActivityAt: now - 10 });
    seed("s-other", other.projectId, {});
    events.length = 0;

    const commandId = newCommandId();
    const response = await client.command("projects.remove", {
      commandId,
      projectId: project.projectId,
    });
    expect(response.status).toBe(200);
    expect(ProjectsRemoveAccepted.parse(response.body).result).toEqual({});

    expect(events.map((e) => [e.type, e.data])).toEqual([
      [
        "session.removed",
        { sessionId: "s-recent", projectId: project.projectId, reason: "project_removed" },
      ],
      [
        "session.removed",
        { sessionId: "s-older", projectId: project.projectId, reason: "project_removed" },
      ],
      [
        "session.removed",
        { sessionId: "s-live", projectId: project.projectId, reason: "project_removed" },
      ],
      ["project.removed", { projectId: project.projectId }],
    ]);
    const base = events[0]?.seq ?? 0;
    expect(events.map((e) => e.seq)).toEqual([base, base + 1, base + 2, base + 3]);
    expect(sessionIds(api.db)).toEqual(["s-other"]);
    expect(
      api.db
        .prepare("SELECT id FROM projects")
        .all()
        .map((row) => (row as { id: string }).id),
    ).toEqual([other.projectId]);

    // Nothing inside the directory was read into a change or written.
    expect(fingerprint(dir)).toBe(untouched);

    // A repeat answers from the store without a second event; the project stays gone.
    events.length = 0;
    const repeat = await client.command("projects.remove", {
      commandId,
      projectId: project.projectId,
    });
    expect(repeat).toMatchObject({ status: 200, body: response.body });
    expect(events).toEqual([]);
    expectRejected(
      await client.command("projects.remove", {
        commandId: newCommandId(),
        projectId: project.projectId,
      }),
      404,
      "project_not_found",
    );

    // Registering the same path again starts fresh.
    const again = await register({ path: "~/shop" });
    expect(again.projectId).not.toBe(project.projectId);
    expect(again.rootPath).toBe(project.rootPath);
  });

  it("removing a project forgets its live sessions: removed events, no rows, no re-add by the next poll", async () => {
    const shop = await register({ path: sandbox.dir("home/shop") });
    const blog = await register({ path: sandbox.dir("home/blog") });
    const rows = [
      {
        cwd: shop.rootPath,
        kind: "interactive",
        startedAt: 1,
        pid: 11,
        sessionId: "s-shop",
        status: "idle",
      },
      {
        cwd: blog.rootPath,
        kind: "interactive",
        startedAt: 1,
        pid: 12,
        sessionId: "s-blog",
        status: "idle",
      },
    ];
    const poll = () => {
      const at = { wall: api.clock.now, mono: performance.now() };
      return api.apply({ kind: "poll", rows: rows as never, startedAt: at, endedAt: at });
    };
    poll();
    expect(
      events
        .filter((e) => e.type === "session.added")
        .map((e) => (e.data.session as { sessionId: string }).sessionId),
    ).toEqual(["s-shop", "s-blog"]);
    expect(sessionIds(api.db)).toEqual(["s-blog", "s-shop"]);
    events.length = 0;

    const response = await client.command("projects.remove", {
      commandId: newCommandId(),
      projectId: blog.projectId,
    });
    expect(response.status).toBe(200);
    expect(events.map((e) => [e.type, e.data])).toEqual([
      [
        "session.removed",
        { sessionId: "s-blog", projectId: blog.projectId, reason: "project_removed" },
      ],
      ["project.removed", { projectId: blog.projectId }],
    ]);
    expect(sessionIds(api.db)).toEqual(["s-shop"]);
    expect(api.roster.entry("s-blog")).toBeUndefined();

    events.length = 0;
    expect(poll()).toEqual([]);
    expect(events).toEqual([]);
    expect(sessionIds(api.db)).toEqual(["s-shop"]);
    expect(api.roster.rosterSessions(api.clock.now).map((s) => s.sessionId)).toEqual(["s-shop"]);
  });

  it("recolouring a project changes no session: sessions resolve the colour by projectId", async () => {
    const shop = await register({ path: sandbox.dir("home/shop") });
    const at = { wall: api.clock.now, mono: performance.now() };
    api.apply({
      kind: "poll",
      rows: [
        {
          cwd: shop.rootPath,
          kind: "interactive",
          startedAt: 1,
          pid: 11,
          sessionId: "s-shop",
          status: "idle",
        },
      ] as never,
      startedAt: at,
      endedAt: at,
    });
    events.length = 0;
    await client.command("projects.update", {
      commandId: newCommandId(),
      projectId: shop.projectId,
      color: "#123456",
    });
    expect(events.map((e) => e.type)).toEqual(["project.updated"]);
    expect(api.roster.rosterSessions(api.clock.now)[0]?.projectId).toBe(shop.projectId);
  });

  it("answers a repeated command from the store without a second event", async () => {
    sandbox.dir("home/shop");
    const commandId = newCommandId();
    const body = { commandId, path: "~/shop" };
    const first = await client.command("projects.register", body);
    const second = await client.command("projects.register", body);
    expect(second).toMatchObject({ status: 200, body: first.body });
    expect(events.map((e) => e.type)).toEqual(["project.registered"]);
    expectRejected(
      await client.command("projects.register", { commandId, path: "~/shop", name: "x" }),
      409,
      "command_id_reused",
    );
    const projectId = ProjectsRegisterAccepted.parse(first.body).result.project.projectId;
    expectRejected(
      await client.command("projects.update", { commandId, projectId, name: "x" }),
      409,
      "command_id_reused",
    );

    const updateBody = { commandId: newCommandId(), projectId, name: "Renamed" };
    const updated = await client.command("projects.update", updateBody);
    expect(await client.command("projects.update", updateBody)).toMatchObject({
      status: 200,
      body: updated.body,
    });
    expect(events.map((e) => e.type)).toEqual(["project.registered", "project.updated"]);
  });

  it("requires a device token", async () => {
    for (const name of [
      "projects.register",
      "projects.update",
      "projects.setActive",
      "projects.remove",
    ]) {
      const response = await client.command(name, { commandId: newCommandId() }, null);
      expect(response.status).toBe(401);
      expect(ErrorEnvelope.parse(response.body).error.code).toBe("unauthenticated");
    }
  });

  it("logs ids and codes only: no paths, no project names", async () => {
    sandbox.dir("home/secret-client-shop");
    const project = await register({ path: "~/secret-client-shop", name: "Secret Client" });
    await client.command("projects.update", {
      commandId: newCommandId(),
      projectId: project.projectId,
      name: "Secret Renamed",
    });
    await client.command("projects.setActive", {
      commandId: newCommandId(),
      projectId: project.projectId,
      active: false,
    });
    await client.command("projects.register", {
      commandId: newCommandId(),
      path: join(home, "missing-secret-dir"),
    });
    await client.command("projects.remove", {
      commandId: newCommandId(),
      projectId: project.projectId,
    });
    const log = api.logLines.join("\n");
    expect(log).toContain("projects.register");
    for (const secret of [sandbox.root, "secret-client", "Secret Client", "Secret Renamed"]) {
      expect(log).not.toContain(secret);
    }
  });
});

describe("project events reach every client", { timeout: 15_000 }, () => {
  let api: TestApi;
  let sandbox: Sandbox;
  beforeEach(async () => {
    sandbox = createSandbox("api-projects-ws");
    api = await createTestApi({ listen: true, homeDir: sandbox.dir("home") });
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  it("sends project.registered and project.updated to two connected clients", async () => {
    const mac = await signedIn(api, "Mac");
    const phone = await signedIn(api, "Phone");
    const macSocket = (await authed(api, mac.token ?? "")).socket;
    const phoneSocket = (await authed(api, phone.token ?? "")).socket;
    const isType = (type: string) => (f: unknown) => (f as { type?: string }).type === type;

    sandbox.dir("home/shop");
    const registered = await mac.command("projects.register", {
      commandId: newCommandId(),
      path: "~/shop",
    });
    const project = ProjectsRegisterAccepted.parse(registered.body).result.project;
    for (const socket of [macSocket, phoneSocket]) {
      const event = EventEnvelope.parse(await socket.next(isType("project.registered")));
      expect(ProjectRegisteredData.parse(event.data).project).toEqual(project);
    }

    const started = Date.now();
    await phone.command("projects.update", {
      commandId: newCommandId(),
      projectId: project.projectId,
      name: "Shop",
      color: "#3E63DD",
    });
    for (const socket of [macSocket, phoneSocket]) {
      const event = EventEnvelope.parse(await socket.next(isType("project.updated"), 1_000));
      expect(ProjectUpdatedData.parse(event.data).project).toMatchObject({
        name: "Shop",
        color: "#3E63DD",
      });
    }
    expect(Date.now() - started).toBeLessThan(1_000);
    macSocket.ws.close();
    phoneSocket.ws.close();
  });
});
