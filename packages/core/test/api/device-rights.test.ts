/**
 * FB-104: the `projects` right of another hub. Nothing is granted without a person's answer on
 * this computer, it is read on every request, and a pairing by link never carries it.
 */
import { randomBytes } from "node:crypto";
import {
  CommandNames,
  Device,
  EventTypes,
  PairRequestCreated,
  PairRequestList,
  PairRequestRevealed,
  PairRequestStatus,
  PairResponse,
  pairRequestCommit,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type FolderRunner, folderRunner } from "../../src/domain/folders-child.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { DeviceClient, newCommandId } from "../support/device-client.ts";

const nonce = () => randomBytes(32).toString("base64url");

describe("the projects right (FB-104)", () => {
  let api: TestApi;
  let person: DeviceClient;
  /** Stands in for the real listing. */
  let listing: FolderRunner["list"] | null;
  beforeEach(async () => {
    listing = null;
    api = await createTestApi({
      fakeClock: true,
      folderRunner: { list: (query) => (listing ? listing(query) : folderRunner().list(query)) },
    });
    person = await pairedDevice(api);
  });
  afterEach(() => api.close());

  /** A hub paired before FB-104: by code, with no right. */
  async function core(extra: Record<string, unknown> = {}): Promise<DeviceClient> {
    const client = await DeviceClient.create(api.http);
    const response = await api.http({
      method: "POST",
      url: "/api/v1/pair",
      body: {
        code: api.auth.createPairingCode(api.port()).code,
        name: "Mac",
        publicKey: client.publicKey,
        role: "core",
        ...extra,
      },
    });
    client.deviceId = PairResponse.parse(response.body).device.deviceId;
    await client.signIn();
    return client;
  }

  const folders = (client: DeviceClient) =>
    api.http({
      method: "GET",
      url: `/api/v1/folders?path=${encodeURIComponent(api.dir)}`,
      token: client.token ?? "",
    });
  const register = (client: DeviceClient, path = api.dir) =>
    client.command(CommandNames.projectsRegister, { commandId: newCommandId(), path });
  const ask = (client: DeviceClient) =>
    client.command(CommandNames.devicesRequestRights, {
      commandId: newCommandId(),
      rights: ["projects"],
    });
  const set = (client: DeviceClient, deviceId: string, rights: string[]) =>
    client.command(CommandNames.devicesSetRights, {
      commandId: newCommandId(),
      deviceId,
      rights,
    });
  const waiting = async () =>
    PairRequestList.parse(
      (await api.http({ method: "GET", url: "/api/v1/pair/requests", token: person.token ?? "" }))
        .body,
    );
  const asked = async () => (await waiting()).rightsRequests ?? [];
  const rightsOf = async (client: DeviceClient) =>
    (await person.listDevices())
      .map((device) => Device.parse(device))
      .find((device) => device.deviceId === client.deviceId)?.rights ?? [];

  const missing = { status: 403, body: { error: { code: "right_missing" } } };

  it("refuses a paired hub until a person grants it, and again once it is taken back", async () => {
    const other = await core();
    expect(await folders(other)).toMatchObject(missing);
    expect(await register(other)).toMatchObject(missing);

    const events: unknown[] = [];
    api.bus.subscribe((event) => {
      if (event.type === EventTypes.pairRequestsChanged) events.push(event.data);
    });
    expect((await ask(other)).status).toBe(200);
    expect(await asked()).toMatchObject([
      { deviceId: other.deviceId, name: "Mac", rights: ["projects"] },
    ]);
    expect(events).toHaveLength(1);
    // Asking grants nothing, and asking again changes nothing.
    expect((await ask(other)).status).toBe(200);
    expect(events).toHaveLength(1);
    expect(await folders(other)).toMatchObject(missing);
    // Nor can the hub answer itself.
    expect((await set(other, other.deviceId ?? "", ["projects"])).status).toBe(403);
    expect(await rightsOf(other)).toEqual([]);

    // The token was issued before: the right counts at once.
    expect((await set(person, other.deviceId ?? "", ["projects"])).status).toBe(200);
    expect(await asked()).toEqual([]);
    expect(await rightsOf(other)).toEqual(["projects"]);
    expect((await folders(other)).status).toBe(200);
    expect((await register(other)).status).toBe(200);

    expect((await set(person, other.deviceId ?? "", [])).status).toBe(200);
    expect(await folders(other)).toMatchObject(missing);
    expect(await register(other)).toMatchObject(missing);
  });

  it("registers once under one command id", async () => {
    const other = await core();
    await set(person, other.deviceId ?? "", ["projects"]);
    const body = { commandId: newCommandId(), path: api.dir };
    const first = await other.command(CommandNames.projectsRegister, body);
    const again = await other.command(CommandNames.projectsRegister, body);
    expect(again.body).toEqual(first.body);
    expect(api.db.prepare("SELECT count(*) AS n FROM projects").get()).toEqual({ n: 1 });
  });

  it("does not put a refused question back on the screen at once", async () => {
    const other = await core();
    await ask(other);
    expect((await set(person, other.deviceId ?? "", [])).status).toBe(200);
    expect(await asked()).toEqual([]);
    expect(await ask(other)).toMatchObject({
      status: 429,
      body: { error: { code: "rate_limited" } },
    });
    api.clock.now += 61_000;
    expect((await ask(other)).status).toBe(200);
    expect(await asked()).toHaveLength(1);
    // It runs out by itself.
    api.clock.now += 5 * 60_000;
    expect(await asked()).toEqual([]);
  });

  it("keeps the wait after a second page refuses too, and after the right is taken back", async () => {
    const other = await core();
    const limited = { status: 429, body: { error: { code: "rate_limited" } } };
    await ask(other);
    await set(person, other.deviceId ?? "", []);
    await set(person, other.deviceId ?? "", []);
    expect(await ask(other)).toMatchObject(limited);

    await set(person, other.deviceId ?? "", ["projects"]);
    await set(person, other.deviceId ?? "", []);
    expect(await ask(other)).toMatchObject(limited);
  });

  it("tells the hub whether its question still waits", async () => {
    const other = await core();
    const pending = async () =>
      ((await folders(other)).body as { error: { details: unknown } }).error.details;
    expect(await pending()).toEqual({ pending: false });
    await ask(other);
    expect(await pending()).toEqual({ pending: true });
    await set(person, other.deviceId ?? "", []);
    expect(await pending()).toEqual({ pending: false });
    api.clock.now += 61_000;
    await ask(other);
    api.clock.now += 5 * 60_000;
    expect(await pending()).toEqual({ pending: false });
  });

  it("gives nothing of a folder that was being read when the right went away", async () => {
    for (const end of ["taken back", "revoked"] as const) {
      const other = await core();
      await set(person, other.deviceId ?? "", ["projects"]);
      let reading = () => {};
      let release = () => {};
      const started = new Promise<void>((resolve) => {
        reading = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      listing = async () => {
        reading();
        await held;
        const found = { path: "/MARK", status: "ok" as const, crumbs: [], parent: null };
        return { ok: true, listing: { ...found, folders: [], truncated: false } };
      };
      const answer = folders(other);
      await started;
      if (end === "revoked") api.auth.revokeDevice(other.deviceId ?? "");
      else await set(person, other.deviceId ?? "", []);
      release();
      expect(await answer).toMatchObject(missing);
      expect(JSON.stringify((await answer).body)).not.toContain("MARK");
    }
  });

  it("does not grant again when an old answer is sent again", async () => {
    const other = await core();
    const grant = {
      commandId: newCommandId(),
      deviceId: other.deviceId ?? "",
      rights: ["projects"],
    };
    expect((await person.command(CommandNames.devicesSetRights, grant)).status).toBe(200);
    await set(person, other.deviceId ?? "", []);
    expect((await person.command(CommandNames.devicesSetRights, grant)).status).toBe(200);
    expect(await folders(other)).toMatchObject(missing);
  });

  it("lets a hub ask for `gateway` right after it was allowed what it had asked", async () => {
    const other = await core();
    await ask(other);
    // Everything asked was granted: nothing was refused, whatever other rights exist.
    expect((await set(person, other.deviceId ?? "", ["projects"])).status).toBe(200);
    const next = await other.command(CommandNames.devicesRequestRights, {
      commandId: newCommandId(),
      rights: ["projects", "gateway"],
    });
    expect(next.status).toBe(200);
    expect((await waiting()).rightsRequests?.[0]?.rights).toEqual(["projects", "gateway"]);
    // Refused this time: it may not ask again at once.
    await set(person, other.deviceId ?? "", ["projects"]);
    const again = await other.command(CommandNames.devicesRequestRights, {
      commandId: newCommandId(),
      rights: ["gateway"],
    });
    expect(again.status).toBe(429);
  });

  it("is for another hub only, and a revoked one is no longer asked about", async () => {
    expect((await ask(person)).status).toBe(403);
    expect((await set(person, person.deviceId ?? "", ["projects"])).status).toBe(403);
    expect((await set(person, "dev_01ARZ3NDEKTSV4RRFFQ69G5FAV", [])).status).toBe(404);
    const other = await core();
    await ask(other);
    api.auth.revokeDevice(other.deviceId ?? "");
    expect(await asked()).toEqual([]);
  });

  it("gives a pairing by link no right, whatever it sends", async () => {
    const other = await core({ rights: ["projects"] });
    expect(await rightsOf(other)).toEqual([]);
    expect(await folders(other)).toMatchObject(missing);
  });

  /** A pairing with the matching code; the person answers with `answer`. */
  async function pairByCode(rights: string[] | undefined, answer: Record<string, unknown>) {
    const other = await DeviceClient.create(api.http);
    const clientNonce = nonce();
    const post = (url: string, body: unknown) => api.http({ method: "POST", url, body });
    const { requestId } = PairRequestCreated.parse(
      (
        await post("/api/v1/pair/requests", {
          name: "Mac",
          publicKey: other.publicKey,
          role: "core",
          commit: await pairRequestCommit(clientNonce),
          ...(rights ? { rights } : {}),
        })
      ).body,
    );
    PairRequestRevealed.parse(
      (await post(`/api/v1/pair/requests/${requestId}/reveal`, { clientNonce })).body,
    );
    const shown = (await waiting()).items[0];
    await person.command(CommandNames.devicesAnswerPairRequest, {
      commandId: newCommandId(),
      requestId,
      accept: true,
      ...answer,
    });
    const done = PairRequestStatus.parse(
      (await post(`/api/v1/pair/requests/${requestId}/status`, { clientNonce })).body,
    );
    other.deviceId = done.device?.deviceId ?? null;
    await other.signIn();
    return { shown, other };
  }

  it("grants with the pairing only what was asked and what the dialog named", async () => {
    const both = await pairByCode(["projects"], { rights: ["projects"] });
    expect(both.shown?.rights).toEqual(["projects"]);
    expect((await folders(both.other)).status).toBe(200);
    // A page that does not show the right answers without it.
    const oldPage = await pairByCode(["projects"], {});
    expect(await rightsOf(oldPage.other)).toEqual([]);
    // An older hub asks for nothing and gets nothing, whatever the page echoes.
    const oldHub = await pairByCode(undefined, { rights: ["projects"] });
    expect(oldHub.shown?.rights).toBeUndefined();
    expect(await folders(oldHub.other)).toMatchObject(missing);
  });
});
