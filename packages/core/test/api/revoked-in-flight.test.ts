/**
 * AD-76: revocation is immediate on every path, also for a request whose headers arrived while
 * the device was still paired and whose body ends afterwards. Requests go over a real socket.
 */
import { type ClientRequest, request } from "node:http";
import { CommandNames, DevicesCreatePairingCodeAccepted, PairResponse } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REQUEST_TIMEOUT_MS } from "../../src/api/server.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { DeviceClient, fetchHttp, newCommandId } from "../support/device-client.ts";

describe("a request finished after its device was revoked", () => {
  let api: TestApi;

  beforeEach(async () => {
    api = await createTestApi({ listen: true });
  });
  afterEach(async () => {
    await api.close();
  });

  async function coreDevice(): Promise<DeviceClient> {
    const http = fetchHttp(`http://${api.host}`);
    const client = await DeviceClient.create(http);
    const response = await http({
      method: "POST",
      url: "/api/v1/pair",
      body: {
        code: api.auth.createPairingCode(api.port()).code,
        name: "Other hub",
        publicKey: client.publicKey,
        role: "core",
      },
    });
    client.deviceId = PairResponse.parse(response.body).device.deviceId;
    await client.signIn();
    return client;
  }

  /** Sends the headers and a first piece, revokes the device, then sends the rest. */
  async function finishedAfterRevocation(
    who: DeviceClient,
    path: string,
    body: Buffer,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: string }> {
    const arrived = new Promise<void>((resolve) => api.app.server.once("request", () => resolve()));
    let req: ClientRequest | undefined;
    const answer = new Promise<{ status: number; body: string }>((resolve, reject) => {
      req = request(
        {
          host: "127.0.0.1",
          port: api.port(),
          method: "POST",
          path,
          agent: false,
          headers: {
            host: api.host,
            authorization: `Bearer ${who.token}`,
            "content-length": body.length,
            ...headers,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () =>
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }),
          );
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.write(body.subarray(0, 5));
    });
    await arrived;
    // The token check runs on the headers alone; let it finish.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.auth.revokeDevice(who.deviceId)).toBe(true);
    req?.end(body.subarray(5));
    return answer;
  }

  const json = { "content-type": "application/json" };

  const launch = { projectId: "prj_01J9Z3K5V7X8Y9Z0A1B2C3D4E5", prompt: "dummy" };

  it.each([
    ["a person's device", CommandNames.sessionsLaunch, launch],
    ["a person's device", CommandNames.devicesCreatePairingCode, {}],
    ["another hub", CommandNames.sessionsLaunch, launch],
  ])("refuses %s its %s with 401 and runs nothing", async (kind, name, fields) => {
    const who = kind === "another hub" ? await coreDevice() : await pairedDevice(api);
    const commandId = newCommandId();
    const answer = await finishedAfterRevocation(
      who,
      `/api/v1/commands/${name}`,
      Buffer.from(JSON.stringify({ commandId, ...fields })),
      json,
    );
    expect(answer.status).toBe(401);
    expect(answer.body).toContain("device_unknown");
    expect(
      api.db.prepare("SELECT 1 FROM commands WHERE command_id = ?").get(commandId),
    ).toBeUndefined();
  });

  it("keeps no upload of a person's device", async () => {
    const person = await pairedDevice(api);
    const answer = await finishedAfterRevocation(person, "/api/v1/uploads", Buffer.alloc(64, 1), {
      "x-upload-name": "a.bin",
    });
    expect(answer.status).toBe(401);
    expect(api.db.prepare("SELECT 1 FROM uploads WHERE deleted_at IS NULL").all()).toEqual([]);
  });

  it("limits how long a whole request may take to arrive", () => {
    expect(api.app.server.requestTimeout).toBe(REQUEST_TIMEOUT_MS);
  });
});

describe("a pairing code made by a device that is then revoked (AD-76)", () => {
  let api: TestApi;

  beforeEach(async () => {
    api = await createTestApi();
  });
  afterEach(async () => {
    await api.close();
  });

  async function codeBy(who: DeviceClient): Promise<string> {
    const made = await who.command(CommandNames.devicesCreatePairingCode, {
      commandId: newCommandId(),
    });
    expect(made.status).toBe(200);
    return DevicesCreatePairingCodeAccepted.parse(made.body).result.code;
  }

  const redeem = async (code: string) => {
    const client = await DeviceClient.create(api.http);
    return api.http({
      method: "POST",
      url: "/api/v1/pair",
      body: { code, name: "New", publicKey: client.publicKey },
    });
  };

  it("no longer pairs, while the others still do", async () => {
    const lost = await pairedDevice(api, "Lost");
    const kept = await pairedDevice(api, "Kept");
    const fromLost = await codeBy(lost);
    const fromKept = await codeBy(kept);
    const fromTerminal = api.auth.createPairingCode(api.port()).code;

    api.auth.revokeDevice(lost.deviceId);

    const refused = await redeem(fromLost);
    expect(refused.status).not.toBe(200);
    expect(JSON.stringify(refused.body)).toContain("pairing_code_invalid");
    expect((await redeem(fromKept)).status).toBe(200);
    expect((await redeem(fromTerminal)).status).toBe(200);
  });
});
