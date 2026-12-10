import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchSnapshot, registerProject, removeProject, updateProject } from "./projects.ts";

const T = "2026-12-01T10:00:00.000Z";
const PROJECT = {
  projectId: "prj_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  name: "shop",
  rootPath: "/Users/me/Projects/shop",
  color: "#E5484D",
  active: true,
  shape: "dome",
  ignoredFolders: [],
  sleepSweepMs: 86_400_000,
  groupAsleep: true,
  createdAt: T,
  updatedAt: T,
};
const SNAPSHOT = {
  epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  seq: 3,
  generatedAt: T,
  core: { version: "0.1.0", startedAt: T, reconciledAt: T },
  health: { agentsPoll: "ok", swttch: "absent", history: "ok", lastPollAt: null, lastHookAt: null },
  projects: [PROJECT],
  sessions: [],
  attention: [],
  subagents: [],
};

function stubFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    }),
  );
  return calls;
}

function sentBody(calls: Array<{ init: RequestInit }>): Record<string, unknown> {
  return JSON.parse(String(calls[0]?.init.body));
}

afterEach(() => vi.unstubAllGlobals());

describe("project API", () => {
  it("fetches the snapshot with the token and parses it with the contract", async () => {
    const calls = stubFetch(200, SNAPSHOT);
    expect(await fetchSnapshot("tok")).toEqual(SNAPSHOT);
    expect(calls[0]?.url).toBe("/api/v1/snapshot");
    expect((calls[0]?.init.headers as Record<string, string> | undefined)?.authorization).toBe(
      "Bearer tok",
    );

    stubFetch(200, { ...SNAPSHOT, projects: [{ ...PROJECT, color: "red" }] });
    await expect(fetchSnapshot("tok")).rejects.toThrow();
    stubFetch(200, { ...SNAPSHOT, seq: -1 });
    await expect(fetchSnapshot("tok")).rejects.toThrow();
  });

  it("registers with the user's input as typed and returns the core's project", async () => {
    const calls = stubFetch(200, {
      commandId: "cmd_x",
      status: "accepted",
      result: { project: PROJECT },
    });
    expect(await registerProject("tok", { path: "~/Projects/shop" })).toEqual(PROJECT);
    expect(calls[0]?.url).toBe("/api/v1/commands/projects.register");
    expect(sentBody(calls)).toEqual({
      path: "~/Projects/shop",
      commandId: expect.stringMatching(/^cmd_[0-9A-HJKMNP-TV-Z]{26}$/),
    });

    const withAll = stubFetch(200, {
      commandId: "cmd_x",
      status: "accepted",
      result: { project: PROJECT },
    });
    await registerProject("tok", { path: "relative", name: "x", color: "#e5484d" });
    expect(sentBody(withAll)).toMatchObject({ path: "relative", name: "x", color: "#e5484d" });
  });

  it("sends the idle settings with update (FB-50) and reads them back", async () => {
    const changed = {
      ...PROJECT,
      ignoredFolders: ["sandbox"],
      sleepSweepMs: null,
      groupAsleep: false,
    };
    const upd = stubFetch(200, {
      commandId: "cmd_x",
      status: "accepted",
      result: { project: changed },
    });
    const project = await updateProject("tok", {
      projectId: PROJECT.projectId,
      ignoredFolders: ["sandbox"],
      sleepSweepMs: null,
      groupAsleep: false,
    });
    expect(sentBody(upd)).toMatchObject({
      ignoredFolders: ["sandbox"],
      sleepSweepMs: null,
      groupAsleep: false,
    });
    expect(project).toMatchObject({ ignoredFolders: ["sandbox"], sleepSweepMs: null });
  });

  it("sends the shape with register and update (E05) and reads it back", async () => {
    const eared = { ...PROJECT, shape: "eared" };
    const reg = stubFetch(200, {
      commandId: "cmd_x",
      status: "accepted",
      result: { project: eared },
    });
    expect((await registerProject("tok", { path: "/x", shape: "eared" })).shape).toBe("eared");
    expect(sentBody(reg)).toMatchObject({ path: "/x", shape: "eared" });
    const upd = stubFetch(200, {
      commandId: "cmd_x",
      status: "accepted",
      result: { project: eared },
    });
    await updateProject("tok", { projectId: PROJECT.projectId, shape: "eared" });
    expect(sentBody(upd)).toMatchObject({ projectId: PROJECT.projectId, shape: "eared" });
  });

  it("surfaces every register rejection code", async () => {
    for (const [status, code] of [
      [400, "path_not_found"],
      [400, "path_not_directory"],
      [400, "path_forbidden"],
      [409, "path_already_registered"],
      [409, "path_overlaps"],
      [400, "color_invalid"],
      [409, "command_id_reused"],
    ] as const) {
      stubFetch(status, {
        commandId: "cmd_x",
        status: "rejected",
        error: { code, message: "No." },
      });
      await expect(registerProject("tok", { path: "/x" })).rejects.toMatchObject({
        status,
        code,
      });
    }
    stubFetch(400, { error: { code: "bad_request", message: "Invalid request body." } });
    await expect(registerProject("tok", { path: "x" })).rejects.toMatchObject({
      code: "bad_request",
    });
  });

  it("updates and removes, parsing results and rejections", async () => {
    const renamed = { ...PROJECT, name: "Shop" };
    const calls = stubFetch(200, {
      commandId: "cmd_x",
      status: "accepted",
      result: { project: renamed },
    });
    expect(await updateProject("tok", { projectId: PROJECT.projectId, name: "Shop" })).toEqual(
      renamed,
    );
    expect(calls[0]?.url).toBe("/api/v1/commands/projects.update");
    expect(sentBody(calls)).toMatchObject({ projectId: PROJECT.projectId, name: "Shop" });

    stubFetch(404, {
      commandId: "cmd_x",
      status: "rejected",
      error: { code: "project_not_found", message: "Unknown project." },
    });
    await expect(
      updateProject("tok", { projectId: PROJECT.projectId, color: "#000000" }),
    ).rejects.toMatchObject({ code: "project_not_found" });

    const removeCalls = stubFetch(200, { commandId: "cmd_x", status: "accepted", result: {} });
    await expect(removeProject("tok", PROJECT.projectId)).resolves.toBeUndefined();
    expect(removeCalls[0]?.url).toBe("/api/v1/commands/projects.remove");

    stubFetch(200, { commandId: "cmd_x", status: "accepted", result: { project: { bad: 1 } } });
    await expect(updateProject("tok", { projectId: "p", name: "n" })).rejects.toThrow();
  });
});
