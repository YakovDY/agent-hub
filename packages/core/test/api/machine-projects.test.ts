/**
 * FB-104 (AD-119): adding a project of another computer. Its paths are strings here: no file call
 * of this computer ever sees one, not even a path that exists on both.
 */
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import * as promises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CORE_GATEWAY_FEATURE,
  CORE_LINK_FEATURE,
  CORE_PROJECTS_FEATURE,
  CommandNames,
  EventTypes,
  type Machine,
} from "@agent-hub/contract";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api/errors.ts";
import { applyProjectsReport, chooseForeignLook } from "../../src/domain/foreign-projects.ts";
import { MachineProjects } from "../../src/domain/machine-projects.ts";
import { getForeignProject, listProjects } from "../../src/store/projects.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";

const calls = vi.hoisted(() => ({ paths: [] as string[] }));
const spied = vi.hoisted(() => (module: Record<string, unknown>) => {
  const out: Record<string, unknown> = { ...module };
  for (const [name, value] of Object.entries(module)) {
    if (typeof value !== "function" || /^[A-Z]/.test(name)) continue;
    const wrapped = (...args: unknown[]) => {
      for (const arg of args) if (typeof arg === "string") calls.paths.push(arg);
      return (value as (...a: unknown[]) => unknown)(...args);
    };
    out[name] = Object.assign(wrapped, value);
  }
  return { ...out, default: out };
});
vi.mock("node:fs", async (original) => spied(await original()));
vi.mock("node:fs/promises", async (original) => spied(await original()));

const AT = "2026-12-22T10:00:00.000Z";
const FEATURES = [CORE_LINK_FEATURE, CORE_PROJECTS_FEATURE];

describe("projects of another computer (FB-104)", () => {
  let api: TestApi;
  let person: DeviceClient;
  let both: string;
  let machine: Machine;
  const sent: Array<{ op: string; args: unknown }> = [];
  let fail: ApiError | null = null;

  beforeAll(() => {
    // A folder that exists here as well as, so the story goes, over there.
    both = join(mkdtempSync(join(tmpdir(), "ah-both-")), "MARKPATH-both");
    mkdirSync(both);
  });
  afterAll(() => rmSync(join(both, ".."), { recursive: true, force: true }));

  beforeEach(async () => {
    sent.length = 0;
    fail = null;
    machine = {
      id: "pc",
      label: "Windows",
      origin: "https://pc.example.ts.net:47843",
      addedAt: AT,
      link: "online",
      since: AT,
      lastSeenAt: AT,
      version: "0.3.1",
      os: "windows",
      features: FEATURES,
    };
    const foreign = () => ({
      db: api.db,
      bus: api.bus,
      log: api.log,
      roster: { settingsStale() {}, forgetProject() {}, forgetWaiting() {} } as never,
      attention: { forgetProject() {} },
      metrics: { censorProjectWaits() {} },
      rosterWindowMs: 1000,
      now: () => Date.now(),
    });
    api = await createTestApi({
      machineProjects: new MachineProjects({
        machines: { list: () => ({ items: [machine], pairings: [] }) },
        call: (async (provider: string, op: string, args: Record<string, string>) => {
          sent.push({ op, args });
          if (fail) throw fail;
          if (op === "pairing.create") return { code: "K7QM-2XRT" };
          if (op === "folders.list") {
            return {
              path: args.path ?? "",
              status: "ok",
              crumbs: [],
              parent: null,
              folders: [],
              truncated: false,
            };
          }
          if (op === "project.register") {
            const remoteId = `prj_there_${args.path}`;
            applyProjectsReport(foreign(), provider, {
              complete: false,
              projects: [
                {
                  remoteId,
                  root: args.path as string,
                  name: "there",
                  color: "#3E63DD",
                  shape: "cube",
                  ignoredFolders: [],
                  active: true,
                },
              ],
            });
            return { remoteId };
          }
          return {};
        }) as never,
        choose: (owner, remoteId, look) => chooseForeignLook(foreign(), owner, remoteId, look),
      }),
    });
    person = await pairedDevice(api);
    calls.paths.length = 0;
  });
  afterEach(() => api.close());

  const folders = (path: string) =>
    api.http({
      method: "GET",
      url: `/api/v1/machines/pc/folders?path=${encodeURIComponent(path)}`,
      token: person.token ?? "",
    });
  const register = (path: string, extra: Record<string, unknown> = {}) =>
    person.command(CommandNames.machinesRegisterProject, {
      commandId: newCommandId(),
      id: "pc",
      path,
      ...extra,
    });

  it("keeps a path of that computer away from this disk and from the log", async () => {
    const paths = ["C:\\work\\MARKPATH", "/mnt/c/MARKPATH", both];
    // The spy sees what this computer is asked.
    fs.existsSync("/MARKPATH-control");
    await promises.stat("/MARKPATH-control").catch(() => {});
    expect(calls.paths.filter((path) => path.includes("MARKPATH"))).toHaveLength(2);
    calls.paths.length = 0;

    for (const path of paths) {
      expect((await folders(path)).body).toMatchObject({ path });
      const answer = await register(path);
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    }
    expect(calls.paths.filter((path) => path.includes("MARKPATH"))).toEqual([]);
    expect(api.logLines.filter((line) => line.includes("MARKPATH"))).toEqual([]);
    expect(listProjects(api.db).map((row) => row.root.kind)).toEqual([
      "foreign",
      "foreign",
      "foreign",
    ]);
  });

  it("puts the user's choices on this hub's copy and keeps the rest", async () => {
    const events: string[] = [];
    api.bus.subscribe((event) => events.push(event.type));
    const plain = await register("C:\\a");
    expect(plain.body).toMatchObject({
      result: { project: { name: "there", shape: "cube", provider: "pc" } },
    });
    const chosen = await register("C:\\b", { name: "Mine", color: "#112233", shape: "drop" });
    expect(chosen.body).toMatchObject({
      result: { project: { name: "Mine", color: "#112233", shape: "drop", rootPath: "C:\\b" } },
    });
    expect(getForeignProject(api.db, "pc", "prj_there_C:\\b")?.name).toBe("Mine");
    expect(events).toContain(EventTypes.projectUpdated);
    expect((await register("C:\\c", { color: "red" })).body).toMatchObject({
      error: { code: "color_invalid" },
    });
    expect(sent.filter((one) => one.op === "project.register")).toHaveLength(2);
  });

  it("says why a computer cannot be asked, and sends nothing", async () => {
    const cases: Array<[Partial<Machine>, number, string]> = [
      [{ link: "offline" }, 502, "machine_unreachable"],
      [{ link: "connecting" }, 502, "machine_unreachable"],
      [{ link: "unpaired" }, 502, "machine_unreachable"],
      [{ link: "outdated" }, 409, "machine_outdated"],
      [{ link: "main_outdated" }, 409, "hub_outdated"],
      [{ features: [CORE_LINK_FEATURE] }, 409, "machine_outdated"],
    ];
    const ready = machine;
    for (const [change, status, code] of cases) {
      machine = { ...ready, ...change };
      for (const answer of [await folders("C:\\"), await register("C:\\a")]) {
        expect([change, answer.status, answer.body]).toMatchObject([
          change,
          status,
          { error: { code } },
        ]);
      }
    }
    expect(sent).toEqual([]);
    const unknown = await person.command(CommandNames.machinesRegisterProject, {
      commandId: newCommandId(),
      id: "nas",
      path: "/srv/a",
    });
    expect(unknown.status).toBe(404);
  });

  it("asks for the right `gateway` only where the hub knows its name", async () => {
    const ask = (rights: string[]) =>
      person.command(CommandNames.machinesRequestRights, {
        commandId: newCommandId(),
        id: "pc",
        rights,
      });
    // An older hub parses the rights with a closed list and would refuse the whole request.
    for (const rights of [["gateway"], ["projects", "gateway"]]) {
      expect(await ask(rights)).toMatchObject({
        status: 409,
        body: { error: { code: "machine_outdated" } },
      });
    }
    expect(sent).toEqual([]);
    expect((await ask(["projects"])).status).toBe(200);
    machine = { ...machine, features: [...FEATURES, CORE_GATEWAY_FEATURE] };
    expect((await ask(["gateway"])).status).toBe(200);
    expect(sent.map((one) => one.args)).toEqual([
      { rights: ["projects"] },
      { rights: ["gateway"] },
    ]);
  });

  it("passes on its refusals, and calls a lost answer unknown", async () => {
    fail = new ApiError(403, "right_missing", "No.");
    expect(await folders("C:\\")).toMatchObject({
      status: 403,
      body: { error: { code: "right_missing" } },
    });
    expect((await register("C:\\a")).status).toBe(403);
    fail = new ApiError(502, "channel_failed", "Failed.", { code: "timeout" });
    expect(await register("C:\\a")).toMatchObject({
      status: 502,
      body: { error: { code: "unknown_outcome" } },
    });
    fail = null;
    const asked = await person.command(CommandNames.machinesRequestRights, {
      commandId: newCommandId(),
      id: "pc",
      rights: ["projects"],
    });
    expect(asked.status).toBe(200);
    expect(sent.at(-1)).toEqual({ op: "rights.request", args: { rights: ["projects"] } });
  });

  const openThere = (path?: string, id = "pc") =>
    person.command(CommandNames.machinesOpen, {
      commandId: newCommandId(),
      id,
      ...(path === undefined ? {} : { path }),
    });
  const urlOf = (answer: { body: unknown }) =>
    (answer.body as { result: { url: string } }).result.url;
  const PAGE = "https://pc.example.ts.net:47843";

  it("opens that computer's page with a one-time code, stored nowhere (FB-116)", async () => {
    machine = { ...machine, pageOrigin: PAGE, features: [...FEATURES, CORE_GATEWAY_FEATURE] };
    expect(urlOf(await openThere("/sessions/a%3Ab"))).toBe(
      `${PAGE}/pair#code=K7QM-2XRT&next=%2Fsessions%2Fa%253Ab`,
    );
    expect(urlOf(await openThere("/m/"))).toBe(`${PAGE}/m/pair#code=K7QM-2XRT&next=%2Fm%2F`);
    expect(urlOf(await openThere())).toBe(`${PAGE}/pair#code=K7QM-2XRT&next=%2F`);
    const stored = api.db.prepare("SELECT response_json FROM commands").all();
    expect(JSON.stringify(stored)).not.toContain("K7QM");
    expect(api.logLines.join("\n")).not.toContain("K7QM");
  });

  it("opens the plain page of an older hub, a silent one or one that says no", async () => {
    machine = { ...machine, pageOrigin: PAGE };
    expect(urlOf(await openThere("/settings"))).toBe(`${PAGE}/settings`);
    machine = { ...machine, features: [...FEATURES, CORE_GATEWAY_FEATURE] };
    fail = new ApiError(403, "right_missing", "No.");
    expect(urlOf(await openThere())).toBe(`${PAGE}/`);
    fail = null;
    machine = { ...machine, link: "offline" };
    sent.length = 0;
    expect(urlOf(await openThere())).toBe(`${PAGE}/`);
    expect(sent).toEqual([]);
  });

  it("refuses a path that leads elsewhere, an unknown computer and one with no page", async () => {
    machine = { ...machine, pageOrigin: PAGE };
    for (const path of [
      "//evil.example",
      "/\\evil.example",
      "https://evil.example/",
      "/api/v1/snapshot",
      "/x/../api/meta",
      "/.//evil.example",
      "/\t/evil.example",
    ]) {
      expect([path, (await openThere(path)).status]).toEqual([path, 400]);
    }
    expect((await openThere("/", "nas")).status).toBe(404);
    machine = { ...machine, pageOrigin: null };
    expect(await openThere()).toMatchObject({
      status: 409,
      body: { error: { code: "machine_unreachable" } },
    });
  });
});
