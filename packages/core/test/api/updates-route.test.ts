/**
 * FB-64 D4 over HTTP: `GET /api/v1/updates` (token) and `updates.check`, `updates.install`,
 * `updates.rollback` (idempotent by `commandId`; 409 codes; 422 in a checkout).
 */
import { type UpdateStatus, UpdatesCheckAccepted } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UpdatesPort } from "../../src/api/updates-routes.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";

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

  beforeEach(async () => {
    calls = [];
    enabled = true;
    const port: UpdatesPort = {
      get enabled() {
        return enabled;
      },
      status: () => STATUS,
      check: async () => {
        calls.push("check");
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
      rollback: (request) => {
        calls.push(`rollback ${request.version}`);
        return { ok: false, httpStatus: 409, code: "update_data_loss", message: "Older data." };
      },
    };
    api = await createTestApi({ updates: port });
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
});
