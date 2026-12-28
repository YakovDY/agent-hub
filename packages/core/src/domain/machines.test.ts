/**
 * FB-83/FB-99: pairing, the machine files and discovery against a fake hub written from the
 * contract (an injected `fetch`), with a fake runtime.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CORE_LINK_FEATURE,
  type MachineLinkStatus,
  type MachineList,
  pairRequestCode,
  pairRequestCommit,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Line, recordingLog, until } from "../providers/runtime/test-support.ts";
import { type MachineRuntime, Machines, type MachinesOptions } from "./machines.ts";
import { machineOrigin, parsePairingLink } from "./machines-client.ts";
import { computersOf } from "./machines-discovery.ts";

const PC = "https://pc.example.ts.net:47843";
const EPOCH = "ep_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const OWN_EPOCH = "ep_01BX5ZZKBKACTAV9WEVGEMMVRZ";
const CORE = "core_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const OWN_CORE = "core_01BX5ZZKBKACTAV9WEVGEMMVRZ";
const DEVICE = "dev_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const REQUEST = "pr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const NONCE = "n".repeat(43);

class OtherHub {
  meta: Record<string, unknown> = {
    apiVersion: 1,
    minClientVersion: "0.1.0",
    coreVersion: "0.3.0",
    epoch: EPOCH,
    features: [CORE_LINK_FEATURE],
    os: "windows",
  };
  coreId: string | null = CORE;
  status: "pending" | "accepted" | "declined" = "pending";
  down = false;
  redirect = false;
  refuse: string | null = null;
  commit: string | null = null;
  publicKey: unknown = null;
  clientNonce: string | null = null;
  rights: unknown = null;
  /** What the reveal answers: a computer in the middle could swap it. */
  nonce: string | null = NONCE;
  role: unknown = null;
  expiresAt = "2099-01-01T00:00:00.000Z";
  deviceId: unknown = DEVICE;
  /** Paths that get no answer. */
  /** FB-126: null: an older hub. */
  deviceName: string | null = null;
  readonly dead = new Set<string>();
  readonly calls: string[] = [];
  readonly revoked: string[] = [];

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    this.calls.push(`${url.origin}${path}`);
    if (this.down || [...this.dead].some((end) => path.endsWith(end)))
      throw new TypeError("fetch failed");
    if (this.redirect) {
      return new Response(null, { status: 302, headers: { location: "https://evil.example/" } });
    }
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const error = (code: string, status: number) => json({ error: { code, message: "" } }, status);
    if (path === "/api/meta") return json(this.meta);
    if (path === "/api/v1/pair") {
      this.role = body.role;
      if (this.refuse) return error(this.refuse, 401);
      return json({ device: { deviceId: DEVICE } });
    }
    if (path === "/api/v1/pair/requests") {
      if (this.refuse) return error(this.refuse, 409);
      this.commit = body.commit;
      this.publicKey = body.publicKey;
      this.role = body.role;
      this.rights = body.rights;
      return json({
        requestId: REQUEST,
        nonceCommit: await pairRequestCommit(NONCE),
        expiresAt: this.expiresAt,
      });
    }
    if (path.endsWith("/reveal")) {
      this.clientNonce = body.clientNonce;
      return json(
        this.nonce === null ? { status: "expired" } : { status: "pending", nonce: this.nonce },
      );
    }
    if (path.endsWith("/status")) {
      return json({
        status: this.status,
        ...(this.status === "accepted" ? { device: { deviceId: this.deviceId } } : {}),
      });
    }
    if (path === "/api/v1/auth/challenge") return json({ nonce: NONCE });
    if (path === "/api/v1/auth/token") return json({ token: "t" });
    if (path === "/api/v1/snapshot") {
      const named = this.deviceName === null ? {} : { deviceName: this.deviceName };
      return json({ core: this.coreId === null ? {} : { coreId: this.coreId, ...named } });
    }
    if (path === "/api/v1/commands/devices.revoke") {
      this.revoked.push(body.deviceId);
      return json({ commandId: body.commandId, status: "accepted", result: {} });
    }
    return error("not_found", 404);
  };
}

class FakeRuntime implements MachineRuntime {
  readonly added = new Map<string, unknown>();
  taken: string[] = ["claude"];
  add(record: { id: string }) {
    this.added.set(record.id, record);
    return true;
  }
  async remove(id: string) {
    this.added.delete(id);
  }
  async reconnect() {}
  rename() {}
  roads() {}
  takenIds() {
    return this.taken;
  }
  facts: MachineLinkStatus | null = null;
  status() {
    return this.facts;
  }
}

let dir: string;
let other: OtherHub;
let runtime: FakeRuntime;
let lines: Line[];
let lists: MachineList[];
let forgotten: string[];
let made: Machines[];

beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), "ah-machines-")), "machines");
  other = new OtherHub();
  runtime = new FakeRuntime();
  lines = [];
  lists = [];
  forgotten = [];
  made = [];
});
afterEach(() => {
  for (const machines of made) machines.stop();
  rmSync(join(dir, ".."), { recursive: true, force: true });
});

function machines(extra: Partial<MachinesOptions> = {}): Machines {
  const service = new Machines({
    dir,
    log: recordingLog(lines),
    runtime,
    publish: (list) => lists.push(list),
    forgetState: (id) => forgotten.push(id),
    clientVersion: "0.2.8",
    epoch: OWN_EPOCH,
    ownCoreId: () => OWN_CORE,
    ownOrigin: () => "https://mac.example.ts.net:47843",
    deviceName: () => "Mac",
    tailscale: () => null,
    fetch: other.fetch,
    pollMs: 5,
    ...extra,
  });
  made.push(service);
  return service;
}

const files = () => {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
};

describe("Machines: matching code", () => {
  it("shows the same code as the other hub and adds the machine once accepted", async () => {
    const service = machines();
    const { pairing, machine } = await service.pair({ origin: `${PC}/`, label: "Робочий ПК" });
    expect(machine).toBeNull();
    expect(other.role).toBe("core");
    expect(other.commit).toBe(await pairRequestCommit(String(other.clientNonce)));
    expect(pairing?.code).toBe(
      await pairRequestCode(other.publicKey as never, String(other.clientNonce), NONCE),
    );
    expect(service.list().pairings).toHaveLength(1);
    // FB-116: never `gateway` with the pairing: a hub without the feature refuses the name.
    expect(other.rights).toEqual(["projects"]);
    other.status = "accepted";
    await until("added", () => service.list().items.length === 1);
    // A label without Latin letters takes the id from the host name.
    expect(service.list()).toMatchObject({
      items: [{ id: "pc", label: "Робочий ПК", origin: PC, link: "connecting" }],
      pairings: [],
    });
    expect(files()).toEqual(["pc.json"]);
    if (process.platform !== "win32") {
      expect(statSync(join(dir, "pc.json")).mode & 0o777).toBe(0o600);
    }
    const record = JSON.parse(readFileSync(join(dir, "pc.json"), "utf8"));
    expect(record).toMatchObject({ version: 1, coreId: CORE, deviceId: DEVICE });
    expect(runtime.added.has("pc")).toBe(true);
    // Neither an event nor a log line carries a key, a device id or a host name.
    expect(JSON.stringify(lists)).not.toMatch(/privateKey|dev_|"d":/);
    expect(JSON.stringify(lines)).not.toMatch(/ts\.net|dev_|token/);
  });

  it.each([
    ["another nonce than the one promised", "x".repeat(43), "pair_request_mismatch"],
    ["no nonce", null, "expired"],
  ])("refuses %s and shows no code", async (_what, nonce, code) => {
    other.nonce = nonce;
    const service = machines();
    await expect(service.pair({ origin: PC })).rejects.toMatchObject({ details: { code } });
    expect(service.list().pairings).toEqual([]);
  });

  it("says declined and leaves nothing behind", async () => {
    const service = machines();
    await service.pair({ origin: PC });
    other.status = "declined";
    await until("declined", () => service.list().pairings[0]?.state === "declined");
    expect(files()).toEqual([]);
    service.cancelPairing(String(service.list().pairings[0]?.pairingId));
    expect(service.list().pairings).toEqual([]);
  });

  it("revokes a device accepted after the user cancelled", async () => {
    const service = machines();
    const { pairing } = await service.pair({ origin: PC });
    service.cancelPairing(String(pairing?.pairingId));
    expect(service.list().pairings).toEqual([]);
    other.status = "accepted";
    await until("revoked", () => other.revoked.length === 1);
    expect(files()).toEqual([]);
    expect(runtime.added.size).toBe(0);
  });

  it.each([
    ["machine_is_self", OWN_CORE],
    ["machine_outdated", null],
  ])("fails with %s after acceptance and revokes its device", async (code, coreId) => {
    other.coreId = coreId;
    other.status = "accepted";
    const service = machines();
    await service.pair({ origin: PC });
    await until("failed", () => service.list().pairings[0]?.state === "failed");
    expect(service.list().pairings[0]?.reason).toBe(code);
    expect(other.revoked).toEqual([DEVICE]);
    expect(files()).toEqual([]);
  });

  it("refuses before asking: itself, an old hub, a newer one, no answer, a redirect", async () => {
    const service = machines();
    const pair = (origin: string) => service.pair({ origin });
    await expect(pair("https://mac.example.ts.net:47843")).rejects.toMatchObject({
      code: "machine_is_self",
    });
    await expect(pair("http://pc.example.ts.net")).rejects.toMatchObject({
      code: "machine_address_invalid",
    });
    other.meta.epoch = OWN_EPOCH;
    await expect(pair(PC)).rejects.toMatchObject({ code: "machine_is_self" });
    other.meta.epoch = EPOCH;
    other.meta.features = [];
    await expect(pair(PC)).rejects.toMatchObject({ code: "machine_outdated" });
    other.meta.features = [CORE_LINK_FEATURE];
    other.meta.minClientVersion = "9.0.0";
    await expect(pair(PC)).rejects.toMatchObject({ code: "hub_outdated" });
    other.meta.minClientVersion = "0.1.0";
    other.refuse = "pairing_unavailable";
    await expect(pair(PC)).rejects.toMatchObject({
      code: "machine_pairing_refused",
      details: { code: "pairing_unavailable" },
    });
    other.redirect = true;
    await expect(pair(PC)).rejects.toMatchObject({ code: "machine_unreachable" });
    expect(other.calls.every((call) => call.startsWith(PC))).toBe(true);
    other.redirect = false;
    other.down = true;
    await expect(pair(PC)).rejects.toMatchObject({ code: "machine_unreachable" });
    expect(files()).toEqual([]);
  });
});

describe("Machines: pairing that breaks half way", () => {
  it("finishes a pairing that was accepted just before the hub went away", async () => {
    const service = machines();
    await service.pair({ origin: PC });
    other.dead.add("/auth/challenge");
    other.status = "accepted";
    const asked = () => other.calls.filter((call) => call.endsWith("/challenge")).length;
    await until("tried", () => asked() >= 2);
    expect(service.list().pairings[0]?.state).toBe("pending");
    other.dead.clear();
    await until("added", () => service.list().items.length === 1);
    expect(other.revoked).toEqual([]);
  });

  it("revokes later when the hub was away at the moment of the failure", async () => {
    other.coreId = OWN_CORE;
    other.status = "accepted";
    other.dead.add("devices.revoke");
    const service = machines({ cleanupMs: [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5] });
    await service.pair({ origin: PC });
    await until("failed", () => service.list().pairings[0]?.state === "failed");
    other.dead.clear();
    await until("revoked", () => other.revoked.length === 1);
  });

  it("watches a request whose reveal got no answer, and revokes an acceptance", async () => {
    other.dead.add("/reveal");
    const service = machines();
    await expect(service.pair({ origin: PC })).rejects.toMatchObject({
      code: "machine_unreachable",
    });
    expect(service.list().pairings).toEqual([]);
    other.status = "accepted";
    await until("revoked", () => other.revoked.length === 1);
    expect(files()).toEqual([]);
  });

  it("does not take the other hub's clock for the end of the request", async () => {
    other.expiresAt = "2020-01-01T00:00:00.000Z";
    const service = machines();
    const { pairing } = await service.pair({ origin: PC });
    expect(Date.parse(String(pairing?.expiresAt))).toBeGreaterThan(Date.now());
    other.status = "accepted";
    await until("added", () => service.list().items.length === 1);
  });

  it.each(["pending", "accepted"] as const)(
    "ends a request after 5 minutes whatever the other hub says (%s)",
    async (late) => {
      // The fake answers `expiresAt` in 2099.
      let now = Date.now();
      const created = now;
      const service = machines({ now: () => now });
      const { pairing } = await service.pair({ origin: PC });
      now = created + 5 * 60_000 - 1000;
      const polls = () => other.calls.filter((call) => call.endsWith("/status")).length;
      const before = polls();
      await until("polled", () => polls() > before + 1);
      expect(service.list().pairings[0]?.state).toBe("pending");
      now = created + 5 * 60_000;
      other.status = late;
      await until("expired", () => service.list().pairings[0]?.state === "expired", 2000);
      expect(Date.parse(String(pairing?.expiresAt))).toBe(created + 5 * 60_000);
      expect(files()).toEqual([]);
      expect(other.revoked).toEqual(late === "accepted" ? [DEVICE] : []);
    },
  );

  it("opens one request for two presses at once", async () => {
    const service = machines();
    const [a, b] = await Promise.all([service.pair({ origin: PC }), service.pair({ origin: PC })]);
    expect(a.pairing?.pairingId).toBe(b.pairing?.pairingId);
    expect(other.calls.filter((call) => call.endsWith("/pair/requests"))).toHaveLength(1);
  });

  it("never writes a record it could not read again", async () => {
    other.deviceId = "../../evil";
    other.status = "accepted";
    const service = machines();
    await service.pair({ origin: PC });
    await until("polled", () => other.calls.filter((c) => c.endsWith("/status")).length > 2);
    expect(files()).toEqual([]);
    expect(other.calls.some((call) => call.endsWith("/challenge"))).toBe(false);
  });

  it("leaves neither file nor record when the link cannot start", async () => {
    runtime.add = () => {
      throw new Error("no worker");
    };
    const service = machines();
    await expect(service.pair({ link: `${PC}/pair#code=K7QM-2XRT` })).rejects.toThrow();
    expect(files()).toEqual([]);
    expect(service.list().items).toEqual([]);
    expect(other.revoked).toEqual([DEVICE]);
  });
});

describe("Machines: link and records", () => {
  const LINK = `${PC}/pair#code=K7QM-2XRT`;

  it("pairs with a link, refuses the same hub again, renames and removes", async () => {
    const service = machines();
    const { machine } = await service.pair({ link: LINK });
    expect(machine).toMatchObject({ id: "pc", label: "pc" });
    await expect(service.pair({ link: LINK })).rejects.toMatchObject({ code: "machine_known" });
    // The same core at another address is refused after the fact and revoked.
    await expect(
      service.pair({ link: "https://pc2.example.ts.net/pair#code=K7QM-2XRT" }),
    ).rejects.toMatchObject({ code: "machine_known" });
    expect(other.revoked).toEqual([DEVICE]);
    expect(service.rename("pc", "Desk").label).toBe("Desk");
    expect(await service.remove("pc")).toEqual({ revoked: true });
    expect(other.revoked).toEqual([DEVICE, DEVICE]);
    expect(files()).toEqual([]);
    expect(forgotten).toEqual(["pc"]);
    expect(runtime.added.size).toBe(0);
  });

  it("gives the road its computers, and tells it when one is being removed", async () => {
    const service = machines();
    await service.pair({ link: LINK });
    expect(service.links()).toEqual([
      { coreId: CORE, label: "pc", origin: PC, link: "connecting" },
    ]);
    const unlinked: Array<[string, number]> = [];
    service.onUnlinked((coreId) => unlinked.push([coreId, service.links().length]));
    const removing = service.remove("pc");
    // Before the other hub was even told, and no longer a way anywhere.
    expect(unlinked).toEqual([[CORE, 1]]);
    expect(service.links()).toEqual([]);
    await removing;
  });

  it("gives a computer's page address only as a pure one, and its core id (FB-116)", async () => {
    const service = machines();
    await service.pair({ link: LINK });
    const said = (remoteOrigin: string | null | undefined) => {
      runtime.status = () => ({
        link: "online",
        since: "2026-12-22T10:00:00.000Z",
        lastSeenAt: null,
        version: null,
        os: null,
        ...(remoteOrigin === undefined ? {} : { remoteOrigin }),
      });
      return service.list().items[0];
    };
    expect(said("https://pc.tail.ts.net")).toMatchObject({
      coreId: CORE,
      pageOrigin: "https://pc.tail.ts.net",
    });
    // Not known, none there, or not a page: the address this hub reaches it at.
    for (const value of [undefined, null, "javascript:alert(1)", "http://evil.example"]) {
      expect([value, said(value)?.pageOrigin]).toEqual([value, PC]);
    }
  });

  it("does not take a later pairing under the same id for the one a command went to", async () => {
    let now = Date.parse("2026-12-22T10:00:00.000Z");
    const service = machines({ now: () => now });
    const passedOn = now + 60_000;
    expect(service.gone("pc", passedOn)).toBe(false);
    service.load();
    await service.pair({ link: LINK });
    expect(service.gone("pc", passedOn)).toBe(false);
    await service.remove("pc");
    expect(service.gone("pc", passedOn)).toBe(true);
    now += 120_000;
    // Another computer that gets the free name would say `never` of a command it never saw.
    const { machine } = await service.pair({ link: LINK });
    expect(machine?.id).toBe("pc");
    expect(service.gone("pc", passedOn)).toBe(true);
    expect(service.gone("pc", now + 1000)).toBe(false);
  });

  it("removes a machine that cannot be reached and says it was not revoked", async () => {
    const service = machines();
    await service.pair({ link: LINK });
    other.down = true;
    expect(await service.remove("pc")).toEqual({ revoked: false });
    expect(files()).toEqual([]);
  });

  it("takes an id no provider and no file holds", async () => {
    runtime.taken = ["claude", "pc"];
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "pc-2.json"), "not json");
    const service = machines();
    expect((await service.pair({ link: LINK })).machine?.id).toBe("pc-3");
    expect(files()).toEqual(["pc-2.json", "pc-3.json"]);
  });

  it("loads the records, skips an unreadable file with one line and keeps it", async () => {
    await machines().pair({ link: LINK });
    writeFileSync(join(dir, "broken.json"), "{");
    runtime = new FakeRuntime();
    const service = machines();
    service.load();
    expect(service.list().items.map((item) => item.id)).toEqual(["pc"]);
    expect([...runtime.added.keys()]).toEqual(["pc"]);
    expect(lines.filter((line) => line.event === "machine_file_skipped")).toHaveLength(1);
    expect(files()).toEqual(["broken.json", "pc.json"]);
  });

  it("starts no link for a file somebody edited, nor for this hub itself", async () => {
    await machines().pair({ link: LINK });
    const good = JSON.parse(readFileSync(join(dir, "pc.json"), "utf8"));
    const put = (name: string, change: object) =>
      writeFileSync(join(dir, `${name}.json`), JSON.stringify({ ...good, id: name, ...change }));
    const id = (n: number) => `core_01ARZ3NDEKTSV4RRFFQ69G5FA${n}`;
    put("plain", { origin: "http://pc.example.ts.net:47843", coreId: id(1) });
    put("path", { origin: `${PC}/x`, coreId: id(2) });
    put("user", { origin: "https://pc.example.ts.net@evil.example", coreId: id(3) });
    put("renamed", { id: "other", coreId: id(4) });
    put("self", { origin: "https://self.example", coreId: OWN_CORE });
    writeFileSync(join(dir, "pc.json.99999.tmp"), "half");
    runtime = new FakeRuntime();
    lines = [];
    const service = machines();
    service.load();
    expect([...runtime.added.keys()]).toEqual(["pc"]);
    expect(lines.filter((line) => line.event === "machine_file_skipped")).toHaveLength(5);
    expect(files()).not.toContain("pc.json.99999.tmp");
  });

  it("removes once when asked twice, and gives the name away only afterwards", async () => {
    const service = machines();
    await service.pair({ link: LINK });
    const [a, b] = await Promise.all([service.remove("pc"), service.remove("pc")]);
    expect(a).toEqual({ revoked: true });
    expect(b).toEqual(a);
    expect(other.revoked).toEqual([DEVICE]);
    expect(forgotten).toEqual(["pc"]);
  });

  it("answers machine_not_found for an unknown id", async () => {
    const service = machines();
    expect(() => service.rename("nope", "x")).toThrow(
      expect.objectContaining({ code: "machine_not_found" }),
    );
    await expect(service.remove("nope")).rejects.toMatchObject({ code: "machine_not_found" });
  });
});

describe("Machines: the computer's own name (FB-126)", () => {
  const facts = (deviceName: string, os: "linux" | null = "linux"): MachineLinkStatus => ({
    link: "online",
    since: "2026-12-28T10:00:00.000Z",
    lastSeenAt: null,
    version: "0.15.0",
    os,
    deviceName,
  });
  const record = () => JSON.parse(readFileSync(join(dir, "pc.json"), "utf8"));
  async function add(service: Machines, label?: string) {
    other.status = "accepted";
    await service.pair({ origin: PC, ...(label ? { label } : {}) });
    await until("added", () => service.list().items.length === 1);
  }

  it("takes it as the first name, follows a change, and a name given by hand wins", async () => {
    other.deviceName = "Study";
    const service = machines();
    await add(service);
    expect(service.list().items[0]).toMatchObject({ label: "Study" });
    runtime.facts = facts("Attic");
    service.changed();
    expect(service.list().items[0]).toMatchObject({ label: "Attic", os: "linux" });
    service.rename("study", "Mine");
    runtime.facts = facts("Cellar");
    service.changed();
    expect(service.list().items[0]?.label).toBe("Mine");
  });

  it("keeps the name from the address for an older hub, and the system while away", async () => {
    const service = machines();
    await add(service);
    expect(service.list().items[0]?.label).toBe("pc");
    runtime.facts = facts("pc");
    service.changed();
    runtime.facts = null;
    expect(service.list().items[0]?.os).toBe("linux");
    expect(record()).toMatchObject({ follows: "name", os: "linux" });
  });

  it("one named by the hub it was added through takes only a name the user set there", async () => {
    const first = machines();
    await add(first);
    writeFileSync(join(dir, "pc.json"), JSON.stringify({ ...record(), follows: "custom" }));
    const service = machines();
    service.load();
    runtime.facts = facts("same-host-name");
    service.changed();
    expect(service.list().items[0]?.label).toBe("pc");
    runtime.facts = { ...facts("Study"), deviceNameCustom: true };
    service.changed();
    expect(service.list().items[0]?.label).toBe("Study");
  });

  it("never renames a computer linked before the mark", async () => {
    const first = machines();
    await add(first);
    const { follows: _, ...old } = record();
    writeFileSync(join(dir, "pc.json"), JSON.stringify(old));
    runtime.facts = facts("Attic");
    const service = machines();
    service.load();
    expect(service.list().items[0]?.label).toBe("pc");
  });

  it("does not follow a name given while adding", async () => {
    other.deviceName = "Study";
    const service = machines();
    await add(service, "Mine");
    runtime.facts = facts("Attic");
    service.changed();
    expect(service.list().items[0]?.label).toBe("Mine");
  });
});

describe("addresses", () => {
  it("accepts https, and http on loopback only", () => {
    expect(machineOrigin(" https://PC.example.ts.net:47843/ ")).toBe(PC);
    expect(machineOrigin("http://127.0.0.1:47810")).toBe("http://127.0.0.1:47810");
    expect(machineOrigin("http://localhost:47810")).toBe("http://localhost:47810");
    expect(machineOrigin("http://192.168.0.2:47810")).toBeNull();
    expect(machineOrigin("https://user@pc.example")).toBeNull();
    expect(machineOrigin("https://pc.example/x")).toBeNull();
    expect(machineOrigin("pc")).toBeNull();
  });

  it("reads a pairing link", () => {
    expect(parsePairingLink(`${PC}/m/pair#code=K7QM-2XRT`)).toEqual({
      origin: PC,
      code: "K7QM-2XRT",
    });
    expect(parsePairingLink(`${PC}/pair`)).toBeNull();
    expect(parsePairingLink(`${PC}/other#code=K7QM-2XRT`)).toBeNull();
  });
});

describe("discovery", () => {
  const node = (name: string, extra: Record<string, unknown> = {}) => ({
    DNSName: `${name}.example.ts.net.`,
    OS: "windows",
    UserID: 7,
    Online: true,
    ...extra,
  });
  const STATUS = {
    BackendState: "Running",
    Self: node("mac", { OS: "macOS" }),
    Peer: {
      a: node("pc"),
      b: node("sleeping", { Online: false }),
      c: node("phone", { OS: "iOS" }),
      d: node("friend", { UserID: 8 }),
      e: node("quiet", { OS: "linux" }),
    },
  };

  it("asks only the user's online computers, this one included", () => {
    const computers = computersOf(STATUS);
    expect(Array.isArray(computers) && computers.map((c) => c.name)).toEqual([
      "mac",
      "pc",
      "quiet",
    ]);
    expect(computersOf({ BackendState: "Stopped" })).toEqual({ problem: "not_running" });
  });

  it("lists the hubs and the computers where none answered", async () => {
    const asked: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      const url = new URL(String(input));
      asked.push(url.host);
      const answers: Record<string, string> = {
        "pc.example.ts.net:47843": EPOCH,
        "mac.example.ts.net:47843": OWN_EPOCH,
        "mac.example.ts.net:47844": EPOCH,
      };
      const epoch = answers[url.host];
      if (!epoch) throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ ...other.meta, epoch }));
    };
    const exec = async () => ({ code: 0, stdout: JSON.stringify(STATUS) });
    const found = await machines({ fetch: fetchFn, tailscale: () => exec }).discover();
    expect(asked).toHaveLength(12);
    expect(found.problem).toBeNull();
    expect(found.hubs.map((hub) => [hub.origin, hub.state, hub.name])).toEqual([
      ["https://mac.example.ts.net:47844", "ready", "mac"],
      [PC, "ready", "pc"],
    ]);
    expect(found.silent).toEqual([{ name: "quiet", os: "linux" }]);
  });

  it("asks a bounded number of computers, and once for two dialogs", async () => {
    const Peer = Object.fromEntries(
      Array.from({ length: 300 }, (_, n) => [`p${n}`, node(`pc${n}`)]),
    );
    let runs = 0;
    const exec = async () => {
      runs += 1;
      return { code: 0, stdout: JSON.stringify({ ...STATUS, Peer }) };
    };
    let asked = 0;
    const fetchFn: typeof fetch = async () => {
      asked += 1;
      throw new TypeError("fetch failed");
    };
    const service = machines({ fetch: fetchFn, tailscale: () => exec });
    await Promise.all([service.discover(), service.discover()]);
    expect(runs).toBe(1);
    expect(asked).toBeLessThanOrEqual(50 * 4);
  });

  it("does not read a huge answer to /api/meta", async () => {
    let sent = 0;
    const fetchFn: typeof fetch = async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            sent += 65_536;
            controller.enqueue(new Uint8Array(65_536));
          },
        }),
      );
    const exec = async () => ({ code: 0, stdout: JSON.stringify({ ...STATUS, Peer: {} }) });
    const found = await machines({ fetch: fetchFn, tailscale: () => exec }).discover();
    expect(found.hubs).toEqual([]);
    expect(sent).toBeLessThan(4 * 1024 * 1024);
  });

  it("says why it could not look", async () => {
    expect((await machines().discover()).problem).toBe("cli_missing");
  });
});
