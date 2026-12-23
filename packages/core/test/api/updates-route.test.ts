/**
 * FB-64 D4 over HTTP: `GET /api/v1/updates` (token) and `updates.check`, `updates.install`,
 * `updates.rollback` (idempotent by `commandId`; 409 codes; 422 in a checkout). FB-108:
 * `updates.configure`, and what the API tells the update about the hub being in use.
 */
import { request as httpRequest } from "node:http";
import {
  PairResponse,
  type UpdateStatus,
  UpdatesCheckAccepted,
  UpdatesConfigureAccepted,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UpdatesPort } from "../../src/api/updates-routes.ts";
import { HubUse } from "../../src/domain/updates/busy.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { DeviceClient, newCommandId } from "../support/device-client.ts";

const STATUS: UpdateStatus = {
  state: "current",
  version: "1.0.0",
  checkedAt: null,
  offer: null,
  reason: null,
  failedVersion: null,
  previous: null,
};

describe("updates routes (FB-64)", () => {
  let api: TestApi;
  let client: DeviceClient;
  let calls: string[];
  let enabled: boolean;
  let use: HubUse;
  let clock: number;
  let held: Promise<void> | null;

  beforeEach(async () => {
    calls = [];
    enabled = true;
    held = null;
    clock = Date.now();
    use = new HubUse(() => clock);
    const port: UpdatesPort = {
      get enabled() {
        return enabled;
      },
      status: () => STATUS,
      check: async () => {
        calls.push("check");
        await held;
        return { ...STATUS, state: "ready" };
      },
      install: (request) => {
        calls.push(`install ${request.version} ${request.acceptSettings}`);
        if (request.version === "3.0.0") {
          return {
            ok: false,
            httpStatus: 409,
            code: "update_settings_consent",
            message: "No list.",
            details: { reason: "no_plan" },
          };
        }
        return request.version === "1.1.0"
          ? { ok: true, status: { ...STATUS, state: "installing" } }
          : { ok: false, httpStatus: 409, code: "update_changed", message: "Another version." };
      },
      configure: (autoInstall) => {
        calls.push(`configure ${autoInstall}`);
        return enabled
          ? { ok: true, status: { ...STATUS, autoInstall } }
          : { ok: false, httpStatus: 422, code: "unsupported", message: "Checkout." };
      },
      rollback: (request) => {
        calls.push(`rollback ${request.version}`);
        return { ok: false, httpStatus: 409, code: "update_data_loss", message: "Older data." };
      },
    };
    api = await createTestApi({ updates: port, use, listen: true });
    client = await pairedDevice(api);
  });
  afterEach(async () => {
    await api.close();
  });

  it("serves the status to a paired device only", async () => {
    expect(
      (await client.http({ method: "GET", url: "/api/v1/updates", token: "nope" })).status,
    ).toBe(401);
    const got = await client.http({ method: "GET", url: "/api/v1/updates", token: client.token });
    expect(got.status).toBe(200);
    expect(got.body).toEqual(STATUS);
  });

  it("check answers the status and a repeated commandId does not check again", async () => {
    const commandId = newCommandId();
    const first = await client.command("updates.check", { commandId });
    expect(UpdatesCheckAccepted.parse(first.body).result.updates.state).toBe("ready");
    const again = await client.command("updates.check", { commandId });
    expect(again.body).toEqual(first.body);
    expect(calls).toEqual(["check"]);
  });

  it("check is 422 in a checkout", async () => {
    enabled = false;
    const answer = await client.command("updates.check", { commandId: newCommandId() });
    expect(answer.status).toBe(422);
    expect(answer.body).toMatchObject({ status: "rejected", error: { code: "unsupported" } });
  });

  it("install and rollback pass the service's answer through", async () => {
    const ok = await client.command("updates.install", {
      commandId: newCommandId(),
      version: "1.1.0",
      acceptSettings: true,
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      status: "accepted",
      result: { updates: { state: "installing" } },
    });
    const changed = await client.command("updates.install", {
      commandId: newCommandId(),
      version: "2.0.0",
    });
    expect(changed.status).toBe(409);
    expect(changed.body).toMatchObject({ error: { code: "update_changed" } });
    const noPlan = await client.command("updates.install", {
      commandId: newCommandId(),
      version: "3.0.0",
      acceptSettings: true,
    });
    expect(noPlan.body).toMatchObject({
      error: { code: "update_settings_consent", details: { reason: "no_plan" } },
    });
    const loss = await client.command("updates.rollback", {
      commandId: newCommandId(),
      version: "0.9.0",
    });
    expect(loss.body).toMatchObject({ error: { code: "update_data_loss" } });
    expect(calls).toEqual([
      "install 1.1.0 true",
      "install 2.0.0 undefined",
      "install 3.0.0 true",
      "rollback 0.9.0",
    ]);
  });

  it("configure turns the automatic install on; a checkout refuses; a core device may not", async () => {
    const on = await client.command("updates.configure", {
      commandId: newCommandId(),
      autoInstall: true,
    });
    expect(on.status).toBe(200);
    expect(UpdatesConfigureAccepted.parse(on.body).result.updates.autoInstall).toBe(true);
    enabled = false;
    const refused = await client.command("updates.configure", {
      commandId: newCommandId(),
      autoInstall: false,
    });
    expect(refused.status).toBe(422);
    expect(calls).toEqual(["configure true", "configure false"]);

    const core = await DeviceClient.create(api.http);
    const paired = await api.http({
      method: "POST",
      url: "/api/v1/pair",
      body: {
        code: api.auth.createPairingCode(api.port()).code,
        name: "Other hub",
        publicKey: core.publicKey,
        role: "core",
      },
    });
    core.deviceId = PairResponse.parse(paired.body).device.deviceId;
    await core.signIn();
    const forbidden = await core.command("updates.configure", {
      commandId: newCommandId(),
      autoInstall: true,
    });
    expect(forbidden.status).toBe(403);
    expect(calls).toEqual(["configure true", "configure false"]);
  });

  it("counts a person's command and conversation read as use, the page's own requests not", async () => {
    const get = (url: string) => client.http({ method: "GET", url, token: client.token ?? "" });
    await get("/api/v1/updates");
    await client.command("sessions.markSeen", { commandId: newCommandId() });
    await get("/api/v1/sessions/none/conversation?limit=1");
    expect(use.personRecently).toBe(false);
    await get("/api/v1/sessions/none/conversation");
    expect(use.personRecently).toBe(true);
    clock += 3_600_000;
    expect(use.personRecently).toBe(false);
    await client.command("updates.check", { commandId: newCommandId() });
    expect(use.personRecently).toBe(true);
  });

  it("a command that still runs counts until it ends", async () => {
    let release = () => {};
    held = new Promise((done) => {
      release = done;
    });
    const answer = client.command("updates.check", { commandId: newCommandId() });
    await expect.poll(() => use.commandRunning).toBe(true);
    release();
    await answer;
    expect(use.commandRunning).toBe(false);
  });

  it("an upload counts while its body arrives, also when it breaks off", async () => {
    const [host, port] = api.host.split(":");
    const sent = httpRequest({
      host,
      port: Number(port),
      method: "POST",
      path: "/api/v1/uploads?name=a.txt",
      headers: {
        authorization: `Bearer ${client.token}`,
        "content-type": "application/octet-stream",
        "content-length": "100000",
      },
    });
    sent.on("error", () => {});
    sent.write("x".repeat(10_000));
    await expect.poll(() => use.uploading).toBe(true);
    sent.destroy();
    await expect.poll(() => use.uploading).toBe(false);
  });
});
