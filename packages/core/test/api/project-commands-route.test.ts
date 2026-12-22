/**
 * FB-45 over HTTP: `GET /api/v1/projects/:projectId/commands` (token, 404 for an unknown
 * project, one listing at the project root, then the per-cwd cache, nothing logged).
 * Synthetic command names only.
 */
import { ProjectModels, ProjectsRegisterAccepted, SessionCommands } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markFolderTrusted } from "../../src/store/projects.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import type { DeviceClient } from "../support/device-client.ts";
import { newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

describe("project commands route (FB-45)", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let projectId: string;
  let projectRoot: string;

  beforeEach(async () => {
    sandbox = createSandbox("project-commands");
    api = await createTestApi({ homeDir: sandbox.dir("home") });
    client = await pairedDevice(api);
    sandbox.dir("home/shop/src");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: "~/shop",
    });
    const project = ProjectsRegisterAccepted.parse(registered.body).result.project;
    projectId = project.projectId;
    projectRoot = project.rootPath;
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  const get = (id: string, token: string | null = client.token) =>
    client.http({
      method: "GET",
      url: `/api/v1/projects/${id}/commands`,
      ...(token === null ? {} : { token }),
    });

  it("needs a token and a known project", async () => {
    expect((await get(projectId, null)).status).toBe(401);
    expect((await get("prj_unknown")).status).toBe(404);
  });

  it("lists once at the project root, then serves the cache", async () => {
    const first = await get(projectId);
    expect(first.status).toBe(200);
    const body = SessionCommands.parse(first.body);
    expect(body.source).toBe("listing");
    expect(body.commands.map((c) => c.name)).toEqual(["synthetic-builtin", "synthetic-skill"]);
    expect(api.listCalls).toHaveLength(1);
    expect(api.listCalls[0]?.cwd).toBe(projectRoot);

    const second = SessionCommands.parse((await get(projectId)).body);
    expect(second.source).toBe("cache");
    expect(api.listCalls).toHaveLength(1);
    expect(api.logLines.join("")).not.toContain("synthetic");
  });

  it("serves the models of the same run: default marked, effort per model, one listing", async () => {
    const getModels = (id: string, token: string | null = client.token) =>
      client.http({
        method: "GET",
        url: `/api/v1/projects/${id}/models`,
        ...(token === null ? {} : { token }),
      });
    expect((await getModels(projectId, null)).status).toBe(401);
    expect((await getModels("prj_unknown")).status).toBe(404);

    const body = ProjectModels.parse((await getModels(projectId)).body);
    expect(body.source).toBe("listing");
    expect(body.defaultEffort).toBe("high");
    expect(body.models.map((m) => [m.value, m.isDefault, m.effortLevels])).toEqual([
      ["alpha", true, ["low", "high"]],
      ["old", false, []],
    ]);
    // The commands route right after shares the cached run.
    expect(SessionCommands.parse((await get(projectId)).body).source).toBe("cache");
    expect(ProjectModels.parse((await getModels(projectId)).body).source).toBe("cache");
    expect(api.listCalls).toHaveLength(1);
    // FB-84: ?refresh=1 (a user's retry) lists again at once, through the op to the service.
    const again = await client.http({
      method: "GET",
      url: `/api/v1/projects/${projectId}/models?refresh=1`,
      token: client.token,
    });
    expect(ProjectModels.parse(again.body).source).toBe("listing");
    expect(api.listCalls).toHaveLength(2);
  });

  it("FB-95: tells the plugin the core's own record of trust, never more", async () => {
    const asked: Array<unknown> = [];
    const commands = vi
      .spyOn(api.commands, "getByCwd")
      .mockImplementation(async (_cwd, options) => {
        asked.push(options?.trusted);
        return { source: "none", fetchedAt: null, commands: [] };
      });
    const models = vi.spyOn(api.models, "get").mockImplementation(async (_cwd, options) => {
      asked.push(options?.trusted);
      return { source: "none", fetchedAt: null, models: [], defaultEffort: null };
    });
    const read = async () => {
      await get(projectId);
      await client.http({
        method: "GET",
        url: `/api/v1/projects/${projectId}/models`,
        token: client.token,
      });
    };
    await read();
    expect(asked).toEqual([false, false]); // a new folder with no sessions and no answer
    markFolderTrusted(api.db, projectId, Date.now());
    asked.length = 0;
    await read();
    expect(asked).toEqual([true, true]);
    commands.mockRestore();
    models.mockRestore();
  });

  it("FB-83 R7: says which agent of another computer is meant, never for a project here", async () => {
    const asked: unknown[] = [];
    vi.spyOn(api.commands, "getByCwd").mockImplementation(async (_cwd, options) => {
      asked.push(options);
      return { source: "none", fetchedAt: null, commands: [] };
    });
    vi.spyOn(api.models, "get").mockImplementation(async (_cwd, options) => {
      asked.push(options);
      return { source: "none", fetchedAt: null, models: [], defaultEffort: null };
    });
    const read = async (route: string, query: string) =>
      (
        await client.http({
          method: "GET",
          url: `/api/v1/projects/${projectId}/${route}?${query}`,
          token: client.token ?? "",
        })
      ).status;
    for (const route of ["models", "commands"]) {
      expect(await read(route, "agent=codex")).toBe(422);
      expect(await read(route, "sessionId=abc")).toBe(200);
      expect(asked.at(-1)).not.toHaveProperty("sessionId");
    }
    api.db
      .prepare("UPDATE projects SET owner = 'pc', remote_id = 'x', root_path = ? WHERE id = ?")
      .run("pc::C:\\work\\shop", projectId);
    for (const route of ["models", "commands"]) {
      expect(await read(route, "agent=codex&sessionId=pc:p.codex.abc")).toBe(200);
      expect(asked.at(-1)).toMatchObject({
        provider: "pc",
        agent: "codex",
        sessionId: "pc:p.codex.abc",
      });
      expect(await read(route, "agent=no%20such")).toBe(400);
      expect(await read(route, "sessionId=pc:a&sessionId=pc:b")).toBe(400);
    }
  });
});
