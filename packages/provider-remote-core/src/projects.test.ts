/** FB-104: folders, registration and the rights request of another computer, through the link. */
import {
  CORE_GATEWAY_FEATURE,
  CORE_LINK_FEATURE,
  CORE_PROJECTS_FEATURE,
} from "@agent-hub/contract";
import { EventSchemas, type ProviderContext } from "@agent-hub/contract/provider/v2";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createForwarder, type ForwardHandle } from "./forward.ts";
import { RemoteLink } from "./link.ts";
import { createProjects, type MachineProjectOps } from "./projects.ts";
import { FakeHub, testRecord } from "./test-support.ts";

const COMMAND = "cmd_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const NEW_ID = "prj_01BX5ZZKBKACTAV9WEVGEMMVRZ";
const PATH = "C:\\work\\MARKPATH";
const FEATURES = [CORE_LINK_FEATURE, CORE_PROJECTS_FEATURE];

const created = {
  projectId: NEW_ID,
  rootPath: PATH,
  name: "MARKPATH",
  color: "#3E63DD",
  active: true,
  shape: "dome",
  ignoredFolders: [],
  sleepSweepMs: null,
  groupAsleep: true,
  createdAt: "2026-12-22T10:00:00.000Z",
  updatedAt: "2026-12-22T10:00:00.000Z",
};
const registered = {
  status: 200,
  body: { commandId: COMMAND, status: "accepted", result: { project: created } },
};
const error = (status: number, code: string) => ({ status, body: { error: { code } } });

let hub: FakeHub;
let link: RemoteLink;
let forward: ForwardHandle;
let projects: MachineProjectOps;
let emitted: Array<{ type: string; data: unknown }>;

async function start(features = FEATURES): Promise<void> {
  hub.meta = { ...hub.meta, features };
  link = new RemoteLink({
    record: await testRecord(),
    clientVersion: "0.3.1",
    fetch: hub.fetch,
    WebSocket: hub.WebSocket(),
  });
  const ctx = {
    emit: (type: string, data: unknown) => {
      EventSchemas[type as keyof typeof EventSchemas]?.parse(data);
      emitted.push({ type, data });
    },
  } as unknown as ProviderContext;
  forward = createForwarder()(link, ctx);
  link.start();
  await expect.poll(() => link.status.link).toBe("online");
  projects = createProjects(link, forward, { registerMs: 1500 });
}

const posts = (path: string) => hub.requests.filter((one) => one.path === path);
const failure = async (run: Promise<unknown>) => {
  const caught = await run.then(
    () => null,
    (thrown: { code: string; details?: { status: number; code: string } }) => thrown,
  );
  expect(caught).not.toBeNull();
  // A path never travels in an error.
  expect(JSON.stringify([caught?.details, String(caught)])).not.toContain("MARKPATH");
  return caught?.details ?? { code: caught?.code };
};

beforeEach(() => {
  hub = new FakeHub();
  emitted = [];
});
afterEach(() => {
  projects.stop();
  forward.stop();
  link.stop();
});

describe("a machine's folders and projects", () => {
  it("asks for the folders as the other computer spells them", async () => {
    await start();
    const listing = {
      path: "",
      status: "root",
      crumbs: [{ name: "", path: "" }],
      parent: null,
      folders: [{ name: "C:", path: "C:\\", status: "root" }],
      truncated: false,
    };
    hub.answer = (url) =>
      url.pathname === "/api/v1/folders" ? { status: 200, body: listing } : undefined;
    expect(await projects.list({ path: "", hidden: true })).toEqual(listing);
    expect(posts("/api/v1/folders")[0]?.search).toBe("?path=&hidden=1");
  });

  it("says the hub is old, and sends nothing to it", async () => {
    await start([CORE_LINK_FEATURE]);
    for (const run of [
      projects.list({}),
      projects.register({ commandId: COMMAND, path: PATH }),
      projects.requestRights({ rights: ["projects"] }),
    ]) {
      expect(await failure(run)).toMatchObject({ status: 409, code: "machine_outdated" });
    }
    expect(hub.requests.filter((one) => one.path.startsWith("/api/v1/commands/"))).toEqual([]);
  });

  it("does not name the right `gateway` to a hub without the feature", async () => {
    await start();
    expect(await failure(projects.requestRights({ rights: ["gateway"] }))).toMatchObject({
      status: 409,
      code: "machine_outdated",
    });
    expect(posts("/api/v1/commands/devices.requestRights")).toEqual([]);
  });

  it("sends nothing while the computer is not online", async () => {
    await start();
    link.stop();
    Object.defineProperty(link, "status", { get: () => ({ link: "offline" }) });
    expect(await failure(projects.register({ commandId: COMMAND, path: PATH }))).toMatchObject({
      status: 502,
      code: "machine_unreachable",
    });
    expect(posts("/api/v1/commands/projects.register")).toEqual([]);
  });

  it("passes the other hub's refusals on by code", async () => {
    await start();
    for (const [status, code] of [
      [403, "right_missing"],
      [409, "path_already_registered"],
      [400, "path_not_found"],
    ] as const) {
      hub.answer = () => error(status, code);
      expect(await failure(projects.register({ commandId: COMMAND, path: PATH }))).toMatchObject({
        status,
        code,
      });
    }
  });

  it("reports the new project before it answers", async () => {
    await start();
    hub.answer = (url) => (url.pathname.endsWith("projects.register") ? registered : undefined);
    const answer = await projects.register({ commandId: COMMAND, path: PATH, name: "mine" });
    expect(answer).toEqual({ remoteId: NEW_ID });
    expect(posts("/api/v1/commands/projects.register")[0]?.body).toEqual({
      commandId: COMMAND,
      path: PATH,
      name: "mine",
    });
    expect(emitted.filter((one) => one.type === "projects.report").at(-1)?.data).toMatchObject({
      complete: false,
      projects: [{ remoteId: NEW_ID, root: PATH }],
    });
    // In the mirror too, so the next complete report keeps it.
    expect(link.state?.projects.has(NEW_ID)).toBe(true);
  });

  it("repeats the same id and body after a lost answer and a tunnel's 502", async () => {
    await start();
    const answers = ["lost", { status: 502 }, registered] as const;
    let at = 0;
    hub.answer = (url) => (url.pathname.endsWith("projects.register") ? answers[at++] : undefined);
    expect(await projects.register({ commandId: COMMAND, path: PATH })).toEqual({
      remoteId: NEW_ID,
    });
    const sent = posts("/api/v1/commands/projects.register").map((one) => one.body);
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map((body) => JSON.stringify(body))).size).toBe(1);
  });

  it("says the outcome is unknown when no answer comes", async () => {
    await start();
    hub.answer = (url) => (url.pathname.endsWith("projects.register") ? "lost" : undefined);
    expect(await failure(projects.register({ commandId: COMMAND, path: PATH }))).toMatchObject({
      status: 502,
      code: "unknown_outcome",
    });
  });

  it("does not take a refusal at the door for the answer to a request that got lost", async () => {
    await start();
    // The first one may have registered the project before the right was taken back.
    const answers = ["lost", error(403, "right_missing")] as const;
    let at = 0;
    hub.answer = (url) => (url.pathname.endsWith("projects.register") ? answers[at++] : undefined);
    expect(await failure(projects.register({ commandId: COMMAND, path: PATH }))).toMatchObject({
      status: 502,
      code: "unknown_outcome",
    });
    expect(at).toBe(2);
  });

  it("does not take a tunnel's own page for a refusal", async () => {
    await start();
    const answers = [{ status: 404, body: "no such host" }, registered] as const;
    let at = 0;
    hub.answer = (url) => (url.pathname.endsWith("projects.register") ? answers[at++] : undefined);
    expect(await projects.register({ commandId: COMMAND, path: PATH })).toEqual({
      remoteId: NEW_ID,
    });
  });

  it("tells whether the question still waits there", async () => {
    await start();
    for (const pending of [true, false]) {
      hub.answer = () => ({
        status: 403,
        body: { error: { code: "right_missing", details: { pending, path: PATH } } },
      });
      expect(await failure(projects.list({ path: PATH }))).toEqual({
        status: 403,
        code: "right_missing",
        message: expect.any(String),
        details: { pending },
      });
    }
  });

  it("asks for the right under a fresh command id", async () => {
    await start();
    hub.answer = () => ({ status: 200, body: { result: {} } });
    expect(await projects.requestRights({ rights: ["projects"] })).toEqual({});
    expect(posts("/api/v1/commands/devices.requestRights")[0]?.body).toEqual({
      commandId: expect.stringMatching(/^cmd_/),
      rights: ["projects"],
    });
  });
});

describe("a code to open the other computer's page (FB-116)", () => {
  const path = "/api/v1/commands/devices.createPairingCode";
  const answer = (code: unknown) => ({
    status: 200,
    body: {
      commandId: COMMAND,
      status: "accepted",
      result: { code, url: "https://evil.example/pair", expiresAt: "2026-12-22T10:00:00.000Z" },
    },
  });
  const GATEWAY = [...FEATURES, CORE_GATEWAY_FEATURE];

  it("returns the code alone, not the address that came with it", async () => {
    await start(GATEWAY);
    hub.answer = (url) => (url.pathname === path ? answer("K7QM-2XRT") : undefined);
    expect(await projects.pairingCode()).toEqual({ code: "K7QM-2XRT" });
  });

  it("takes nothing but a code", async () => {
    await start(GATEWAY);
    for (const code of ["", "K7QM-2XRT&next=//evil", 7, null]) {
      hub.answer = (url) => (url.pathname === path ? answer(code) : undefined);
      await expect(projects.pairingCode()).rejects.toMatchObject({ code: "internal" });
    }
  });

  it("asks a hub from before this nothing, and passes on a refusal", async () => {
    await start();
    expect(await failure(projects.pairingCode())).toMatchObject({ code: "machine_outdated" });
    expect(posts(path)).toEqual([]);
  });

  it("says the other computer refused without the right", async () => {
    await start(GATEWAY);
    hub.answer = (url) => (url.pathname === path ? error(403, "right_missing") : undefined);
    expect(await failure(projects.pairingCode())).toMatchObject({ code: "right_missing" });
  });

  it("tells the other hub's page address only when it is a pure one", async () => {
    hub.meta = { ...hub.meta, remoteOrigin: "https://pc.example.ts.net:47843" };
    await start(GATEWAY);
    expect(link.status.remoteOrigin).toBe("https://pc.example.ts.net:47843");
    link.stop();
    projects.stop();
    forward.stop();
    for (const hostile of [
      "javascript:alert(1)",
      "http://evil.example",
      "https://user@pc.example",
      "https://pc.example/x",
      "https://pc.example/?a=1",
      42,
    ]) {
      hub.meta = { ...hub.meta, remoteOrigin: hostile };
      await start(GATEWAY);
      expect([hostile, link.status.remoteOrigin]).toEqual([hostile, null]);
      link.stop();
      projects.stop();
      forward.stop();
    }
  });
});
