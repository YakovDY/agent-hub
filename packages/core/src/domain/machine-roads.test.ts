/** FB-116: roads through linked computers, against fake hubs behind one injected `fetch`. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CORE_GATEWAY_FEATURE,
  CORE_LINK_FEATURE,
  type MachineLinkStatus,
  type MachineList,
  pairRequestCommit,
} from "@agent-hub/contract";
import type { ViaRoad } from "@agent-hub/contract/provider/v2";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Line, recordingLog, until } from "../providers/runtime/test-support.ts";
import { chainsTo } from "./machine-roads.ts";
import { type MachineRuntime, Machines } from "./machines.ts";
import { MachineRecord, MachineStore } from "./machines-store.ts";

const OWN = "core_01ARZ3NDEKTSV4RRFFQ69G5FA0";
const B = "core_01ARZ3NDEKTSV4RRFFQ69G5FAB";
const C = "core_01ARZ3NDEKTSV4RRFFQ69G5FAC";
const D = "core_01ARZ3NDEKTSV4RRFFQ69G5FAD";
const E = "core_01ARZ3NDEKTSV4RRFFQ69G5FAE";
const PC = "https://pc.example.ts.net:47843";
const WSL = "https://wsl.example.ts.net:47843";

const computer = (coreId: string, origin?: string) => ({ coreId, origin });
const lists = (entries: Record<string, string[]>) =>
  new Map(Object.entries(entries).map(([at, items]) => [at, new Set(items)]));

describe("chainsTo", () => {
  it("starts at an address and goes through what each gateway is linked to", () => {
    const computers = [computer(B, PC), computer(C), computer(D)];
    const known = lists({ [B]: [C], [C]: [D] });
    expect(chainsTo(D, computers, known, OWN)).toEqual([[B, C]]);
    expect(chainsTo(C, computers, known, OWN)).toEqual([[B]]);
  });

  it("has at most three steps, none twice, never this computer or the target", () => {
    const computers = [computer(B, PC), computer(C), computer(D), computer(E)];
    const known = lists({ [B]: [C, OWN], [C]: [B, D], [D]: [E] });
    expect(chainsTo(E, computers, known, OWN)).toEqual([[B, C, D]]);
    const longer = lists({ [B]: [C], [C]: [D], [D]: ["x"], x: [E] });
    expect(chainsTo(E, computers, longer, OWN)).toEqual([]);
    expect(chainsTo(B, computers, lists({ [C]: [B], [B]: [C] }), OWN)).toEqual([]);
  });

  it("orders the shortest first and stays the same whatever the order of the records", () => {
    const known = lists({ [B]: [D], [C]: [D], [E]: [B] });
    const one = chainsTo(D, [computer(E, "x"), computer(C, "y"), computer(B, "z")], known, OWN);
    const two = chainsTo(D, [computer(B, "z"), computer(C, "y"), computer(E, "x")], known, OWN);
    expect(one).toEqual([[B], [C], [E, B]]);
    expect(two).toEqual(one);
  });

  it("goes through nobody that is not a computer of ours", () => {
    expect(chainsTo(D, [computer(B, PC)], lists({ [B]: [C], [C]: [D] }), OWN)).toEqual([]);
  });
});

// --- fake hubs ------------------------------------------------------------------------------

interface Hub {
  coreId: string;
  /** Null: no address of its own. */
  origin: string | null;
  linked: string[];
  features: string[];
  /** Devices it knows. */
  devices: Set<string>;
  /** Whether this hub lets us use it as a gateway. */
  lets: boolean;
  down: boolean;
  rights: unknown;
  revoked: string[];
}

class Net {
  readonly hubs = new Map<string, Hub>();
  readonly calls: string[] = [];
  private issued = 0;
  private readonly tokens = new Map<string, string>();

  add(coreId: string, origin: string | null, linked: string[] = []): Hub {
    const hub: Hub = {
      coreId,
      origin,
      linked,
      features: [CORE_LINK_FEATURE, CORE_GATEWAY_FEATURE],
      devices: new Set(),
      lets: true,
      down: false,
      rights: null,
      revoked: [],
    };
    this.hubs.set(coreId, hub);
    return hub;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    let hub = [...this.hubs.values()].find((one) => one.origin === url.origin);
    let path = url.pathname;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const gates = (headers["x-agent-hub-gate"] ?? "").split(", ");
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const error = (code: string, status: number, at?: string) =>
      json({ error: { code, message: "", details: at ? { at } : {} } }, status);
    this.calls.push(`${url.origin}${path}`);
    if (!hub || hub.down) throw new TypeError("fetch failed");
    for (let step = 0; path.startsWith("/api/v1/via/"); step += 1) {
      const [, , , , next = "", ...rest] = path.split("/");
      if (this.tokens.get(gates[step] ?? "") !== hub.coreId) {
        return error("unauthenticated", 401, "gateway");
      }
      if (!hub.lets) return error("right_missing", 403, "gateway");
      const far: Hub | undefined = this.hubs.get(next);
      if (!far || !hub.linked.includes(next)) return error("gateway_computer_unknown", 404);
      if (far.down) return error("gateway_unreachable", 502);
      hub = far;
      path = `/${rest.join("/")}`;
    }
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (path === "/api/meta") {
      return json({
        apiVersion: 1,
        minClientVersion: "0.1.0",
        coreVersion: "0.10.0",
        epoch: `ep_${hub.coreId.slice(5)}`,
        features: hub.features,
      });
    }
    if (path === "/api/v1/pair/requests") {
      hub.rights = body.rights;
      return json({
        requestId: "pr_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        nonceCommit: await pairRequestCommit("n".repeat(43)),
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
    }
    if (path.endsWith("/reveal")) return json({ status: "pending", nonce: "n".repeat(43) });
    if (path.endsWith("/status")) {
      const deviceId = `dev_01ARZ3NDEKTSV4RRFFQ69G5F${String(10 + this.issued++)}`;
      hub.devices.add(deviceId);
      return json({ status: "accepted", device: { deviceId } });
    }
    if (path === "/api/v1/auth/challenge") {
      return hub.devices.has(body.deviceId)
        ? json({ nonce: "n".repeat(43) })
        : error("device_unknown", 401);
    }
    if (path === "/api/v1/auth/token") {
      const token = `t${this.issued++}`;
      this.tokens.set(token, hub.coreId);
      return json({ token });
    }
    if (path === "/api/v1/links") {
      if (!hub.lets) return error("right_missing", 403);
      return json({
        items: hub.linked.map((coreId) => ({
          coreId,
          label: coreId === C ? "wsl" : "other",
          link: "online",
        })),
      });
    }
    if (path === "/api/v1/snapshot") return json({ core: { coreId: hub.coreId } });
    if (path === "/api/v1/commands/devices.revoke") {
      hub.revoked.push(body.deviceId);
      hub.devices.delete(body.deviceId);
      return json({ commandId: body.commandId, status: "accepted", result: {} });
    }
    return error("not_found", 404);
  };

  forgetTokens(): void {
    this.tokens.clear();
  }
}

class Runtime implements MachineRuntime {
  readonly links = new Map<string, MachineLinkStatus>();
  readonly given = new Map<string, { origin: string | null; roads: ViaRoad[] }>();
  add(record: MachineRecord): boolean {
    this.links.set(record.id, {
      link: "online",
      since: "2026-12-28T10:00:00.000Z",
      lastSeenAt: null,
      version: "0.10.0",
      os: null,
      features: [CORE_LINK_FEATURE, CORE_GATEWAY_FEATURE],
    });
    return true;
  }
  remove = async (id: string) => {
    this.links.delete(id);
  };
  reconnect = async () => {};
  rename = () => {};
  takenIds = () => [];
  status = (id: string) => this.links.get(id) ?? null;
  roads = (id: string, origin: string | null, roads: ViaRoad[]) => {
    this.given.set(id, { origin, roads });
  };
}

let dir: string;
let net: Net;
let runtime: Runtime;
let lines: Line[];
let lists_: MachineList[];
const made: Machines[] = [];

function machines(): Machines {
  const one = new Machines({
    dir: join(dir, "machines"),
    log: recordingLog(lines),
    runtime,
    publish: (list) => lists_.push(list),
    forgetState: () => {},
    clientVersion: "0.10.0",
    epoch: "ep_01ARZ3NDEKTSV4RRFFQ69G5FA0",
    ownCoreId: () => OWN,
    ownOrigin: () => null,
    deviceName: () => "mac",
    tailscale: () => null,
    fetch: net.fetch,
    pollMs: 5,
    learnMs: 3_600_000,
  });
  one.load();
  made.push(one);
  return one;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ah-roads-"));
  net = new Net();
  net.add(B, PC, [C]);
  net.add(C, null);
  runtime = new Runtime();
  lines = [];
  lists_ = [];
});
afterEach(() => {
  for (const one of made.splice(0)) one.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** Pairs with an address or through a machine, and waits for the machine. */
async function add(
  hub: Machines,
  input: Parameters<Machines["pair"]>[0],
  items: number,
): Promise<MachineList["items"][number]> {
  await hub.pair(input);
  await until("that", () => hub.list().items.length === items && hub.list().pairings.length === 0);
  return hub.list().items[items - 1] as MachineList["items"][number];
}

async function throughPc(hub: Machines) {
  const pc = await add(hub, { origin: PC, label: "PC" }, 1);
  await hub.refresh();
  return pc;
}

const file = (id: string) => JSON.parse(readFileSync(join(dir, "machines", `${id}.json`), "utf8"));

describe("a computer through another one", () => {
  it("is offered, paired over the road and kept without an address", async () => {
    const hub = machines();
    const pc = await throughPc(hub);
    expect(hub.list().reachable).toEqual([{ coreId: C, label: "wsl", via: pc.id, link: "online" }]);
    expect(hub.list().items[0]?.gateway).toBe(true);

    const wsl = await add(hub, { via: pc.id, coreId: C }, 2);
    expect(wsl).toMatchObject({ label: "wsl", origin: "" });
    expect(net.hubs.get(C)?.rights).toEqual(["projects", "gateway"]);
    expect(file(wsl.id)).toMatchObject({ version: 2, coreId: C });
    expect(file(wsl.id)).not.toHaveProperty("origin");
    expect(hub.list().reachable).toEqual([]);
    // The road is only for computers with an address of their own.
    expect(hub.links().map((one) => one.coreId)).toEqual([B]);
    await until("that", () => (runtime.given.get(wsl.id)?.roads.length ?? 0) > 0);
    expect(runtime.given.get(wsl.id)).toMatchObject({
      origin: null,
      roads: [{ via: [B], base: `${PC}/api/v1/via/${C}` }],
    });
  });

  it("asks only the right an older hub knows", async () => {
    const hub = machines();
    const pc = await throughPc(hub);
    (net.hubs.get(C) as Hub).features = [CORE_LINK_FEATURE];
    await add(hub, { via: pc.id, coreId: C }, 2);
    expect(net.hubs.get(C)?.rights).toEqual(["projects"]);
  });

  it("refuses itself, what it has, and what that machine does not know", async () => {
    const hub = machines();
    const pc = await throughPc(hub);
    await expect(hub.pair({ via: pc.id, coreId: OWN })).rejects.toMatchObject({
      code: "machine_is_self",
    });
    await expect(hub.pair({ via: pc.id, coreId: B })).rejects.toMatchObject({
      code: "machine_known",
    });
    await expect(hub.pair({ via: pc.id, coreId: D })).rejects.toMatchObject({
      code: "machine_unreachable",
    });
    await expect(hub.pair({ via: "nobody", coreId: C })).rejects.toMatchObject({
      code: "machine_not_found",
    });
  });

  it("offers nothing once the right is taken back, and keeps the computer", async () => {
    const hub = machines();
    const pc = await throughPc(hub);
    const wsl = await add(hub, { via: pc.id, coreId: C }, 2);
    (net.hubs.get(B) as Hub).lets = false;
    net.forgetTokens();
    hub.roadRefused(wsl.id, [B]);
    await until("that", () => runtime.given.get(wsl.id)?.roads.length === 0);
    expect(hub.list().items.map((one) => one.id)).toEqual([pc.id, wsl.id]);
    expect(hub.list().items[0]?.gateway).toBe(false);
  });

  it("revokes its device over the road, and keeps the computer when the gateway goes", async () => {
    const hub = machines();
    const pc = await throughPc(hub);
    const wsl = await add(hub, { via: pc.id, coreId: C }, 2);
    await hub.remove(pc.id);
    await until("no road", () => runtime.given.get(wsl.id)?.roads.length === 0);
    expect(hub.list().items.map((one) => one.id)).toEqual([wsl.id]);
    // Without a road it cannot be told there.
    await expect(hub.remove(wsl.id)).resolves.toEqual({ revoked: false });
  });

  it("is told over the road when it is removed", async () => {
    const hub = machines();
    const pc = await throughPc(hub);
    const wsl = await add(hub, { via: pc.id, coreId: C }, 2);
    await expect(hub.remove(wsl.id)).resolves.toEqual({ revoked: true });
    expect(net.hubs.get(C)?.revoked).toHaveLength(1);
  });

  it("takes an address for a computer it has, keeping the device it had", async () => {
    const hub = machines();
    const pc = await throughPc(hub);
    const wsl = await add(hub, { via: pc.id, coreId: C }, 2);
    const before = file(wsl.id).deviceId;
    (net.hubs.get(C) as Hub).origin = WSL;
    await hub.pair({ origin: WSL });
    await until("that", () => hub.list().pairings.length === 0);
    expect(hub.list().items).toHaveLength(2);
    expect(hub.list().items[1]).toMatchObject({ id: wsl.id, origin: WSL });
    expect(file(wsl.id)).toMatchObject({ version: 1, origin: WSL, deviceId: before });
    // The device made for this pairing does not stay there.
    expect([...(net.hubs.get(C) as Hub).devices]).toEqual([before]);
    await until("handed", () => runtime.given.get(wsl.id)?.origin === WSL);
    expect(runtime.given.get(wsl.id)).toMatchObject({ roads: [{ via: [B] }] });
  });

  it("maps the road in use to machine ids", async () => {
    const hub = machines();
    const pc = await throughPc(hub);
    const wsl = await add(hub, { via: pc.id, coreId: C }, 2);
    const status = runtime.links.get(wsl.id) as MachineLinkStatus;
    runtime.links.set(wsl.id, { ...status, roadCores: [B] });
    expect(hub.list().items[1]?.via).toEqual([pc.id]);
  });

  it("logs no token, key or address", async () => {
    const hub = machines();
    const pc = await throughPc(hub);
    const wsl = await add(hub, { via: pc.id, coreId: C }, 2);
    await hub.remove(wsl.id);
    expect(JSON.stringify(lines)).not.toMatch(/"t\d+"|privateKey|example\.ts\.net/);
  });

  it("writes a record that a version 1 reader refuses and leaves alone", () => {
    const store = new MachineStore(join(dir, "other"), recordingLog(lines));
    const record = MachineRecord.parse({
      version: 2,
      id: "wsl",
      label: "wsl",
      deviceId: "dev_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      privateKeyJwk: { kty: "EC", d: "x" },
      coreId: C,
      addedAt: "2026-12-28T10:00:00.000Z",
    });
    store.write(record);
    expect(store.load()).toEqual([record]);
    // Version 1 as before FB-116 needs its address.
    expect(MachineRecord.safeParse({ ...record, version: 1 }).success).toBe(false);
  });
});
