/**
 * FB-83/FB-99, both halves together: two real cores from source on loopback, each with its own
 * home. A asks, B's person confirms the same six digits, A's link plugin goes online with the role
 * `core`; B revokes and A shows it; a removal on A revokes the device on B. No tunnel, no network
 * beyond 127.0.0.1, no real `claude`.
 */
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AdminPairingCode,
  MachineList,
  MachinesPairAccepted,
  PairRequestList,
  Snapshot,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminRequest,
  BASE_API,
  type CoreProcess,
  freeOffset,
  startCore,
  stopCore,
  waitForMeta,
} from "./support/core-process.ts";
import { DeviceClient, fetchHttp, newCommandId } from "./support/device-client.ts";

const POSIX = process.platform !== "win32";

async function until<T>(what: string, probe: () => Promise<T | false>, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== false) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

interface Hub {
  core: CoreProcess;
  home: string;
  origin: string;
  person: DeviceClient;
}

describe.skipIf(!POSIX)("two hubs pair with a matching code", { timeout: 90_000 }, () => {
  let tmp: string;
  let a: Hub;
  let b: Hub;

  async function hub(name: string): Promise<Hub> {
    const home = join(tmp, name);
    const userHome = join(tmp, `${name}-user`);
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(userHome);
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        claudeBin: "/usr/bin/false",
        pollBusyMs: 60_000,
        pollIdleMs: 60_000,
        swttch: { registryDir: join(tmp, "no-registry") },
      }),
    );
    const offset = await freeOffset();
    const core = startCore(home, offset, { env: { HOME: userHome } });
    await waitForMeta(BASE_API + offset, core, 40_000);
    const origin = `http://127.0.0.1:${BASE_API + offset}`;
    const code = AdminPairingCode.parse(
      (await adminRequest(join(home, "admin.sock"), "POST", "/admin/v1/pairing-codes")).body,
    );
    const person = await DeviceClient.create(fetchHttp(origin));
    await person.pair(code.code, `Person of ${name}`);
    await person.signIn();
    return { core, home, origin, person };
  }

  const get = async (from: Hub, url: string, token = from.person.token) =>
    (await from.person.http({ method: "GET", url, token: token ?? "" })).body;
  const machines = async () => MachineList.parse(await get(a, "/api/v1/machines"));
  const coresOnB = async () =>
    (await b.person.listDevices()).filter((device) => device.role === "core");
  const files = () => readdirSync(join(a.home, "machines"));

  async function pairByCode(): Promise<string> {
    const asked = await a.person.command("machines.pair", {
      commandId: newCommandId(),
      origin: b.origin,
      label: "PC",
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const { pairing } = MachinesPairAccepted.parse(asked.body).result;
    const waiting = PairRequestList.parse(await get(b, "/api/v1/pair/requests")).items;
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.code).toBe(pairing?.code);
    const answered = await b.person.command("devices.answerPairRequest", {
      commandId: newCommandId(),
      requestId: waiting[0]?.requestId,
      accept: true,
    });
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    return until("online", async () => {
      const list = await machines();
      const machine = list.items[0];
      const open = list.pairings.some((item) => item.origin === b.origin);
      return machine?.link === "online" && !open && machine.id;
    });
  }

  beforeAll(async () => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "ah-2h-")));
    [a, b] = await Promise.all([hub("a"), hub("b")]);
  }, 90_000);
  afterAll(async () => {
    for (const one of [a, b]) {
      if (one && one.core.child.exitCode === null) await stopCore(one.core).catch(() => undefined);
    }
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it("pairs with equal codes, as a `core` device, and the link goes online", async () => {
    expect(await pairByCode()).toBe("pc");
    expect(files()).toEqual(["pc.json"]);
    expect(await coresOnB()).toHaveLength(1);
    expect((await machines()).items[0]).toMatchObject({ label: "PC", origin: b.origin });
    const provider = Snapshot.parse(await get(a, "/api/v1/snapshot")).providers?.find(
      (item) => item.id === "pc",
    );
    expect(provider).toMatchObject({ state: "on", machine: { link: "online", label: "PC" } });
  });

  it("refuses the hub it knows already, and itself", async () => {
    const pair = async (origin: string) =>
      (await a.person.command("machines.pair", { commandId: newCommandId(), origin })).body;
    expect(await pair(b.origin)).toMatchObject({ error: { code: "machine_known" } });
    expect(await pair(b.origin.replace("127.0.0.1", "localhost"))).not.toMatchObject({
      result: { machine: { id: expect.any(String) } },
    });
    expect(await pair(a.origin)).toMatchObject({ error: { code: "machine_is_self" } });
  });

  it("shows a revocation over there as unpaired, and can then be removed and paired again", async () => {
    const [device] = await coresOnB();
    await b.person.command("devices.revoke", {
      commandId: newCommandId(),
      deviceId: device?.deviceId,
    });
    await until("unpaired", async () => (await machines()).items[0]?.link === "unpaired");
    const removed = await a.person.command("machines.remove", {
      commandId: newCommandId(),
      id: "pc",
    });
    expect(removed.body).toMatchObject({ result: { revoked: true } });
    expect(files()).toEqual([]);
  });

  it("a removal here revokes the device there", async () => {
    // The request of the second test to `localhost` is still open there: decline it.
    for (const item of PairRequestList.parse(await get(b, "/api/v1/pair/requests")).items) {
      await b.person.command("devices.answerPairRequest", {
        commandId: newCommandId(),
        requestId: item.requestId,
        accept: false,
      });
    }
    const id = await pairByCode();
    expect(await coresOnB()).toHaveLength(1);
    const removed = await a.person.command("machines.remove", { commandId: newCommandId(), id });
    expect(removed.body).toMatchObject({ result: { revoked: true } });
    expect(await coresOnB()).toEqual([]);
    expect((await machines()).items).toEqual([]);
    expect(files()).toEqual([]);
    const providers = Snapshot.parse(await get(a, "/api/v1/snapshot")).providers ?? [];
    expect(providers.some((provider) => provider.id === id)).toBe(false);
  });
});
