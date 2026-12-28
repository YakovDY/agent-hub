/**
 * FB-116 (AD-130): a linked hub with the right `gateway` asks for a code that pairs a browser of
 * the user here. It gets a person's code and nothing else: short-lived, a few at a time, gone with
 * the right, never stored or logged, and the device it makes says which hub it came through.
 */
import { CommandNames, PairResponse } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { DeviceClient, newCommandId } from "../support/device-client.ts";

const REMOTE = "https://pc.example.ts.net:47843";

describe("a code for a linked hub (FB-116)", () => {
  let api: TestApi;
  let person: DeviceClient;
  let hub: DeviceClient;

  const open = async (options: { remoteOrigin?: string } = {}) => {
    api = await createTestApi({ fakeClock: true, ...options });
    person = await pairedDevice(api);
    hub = await pair(api.auth.createPairingCode(api.port()).code, { role: "core", name: "Mac" });
    await hub.signIn();
  };
  beforeEach(() => open());
  afterEach(() => api.close());

  async function pair(
    code: string,
    extra: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ): Promise<DeviceClient> {
    const client = await DeviceClient.create(api.http);
    const response = await api.http({
      method: "POST",
      url: "/api/v1/pair",
      headers,
      body: { code, name: "Browser", publicKey: client.publicKey, ...extra },
    });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    client.deviceId = PairResponse.parse(response.body).device.deviceId;
    return client;
  }
  const grant = (rights: string[]) =>
    person.command(CommandNames.devicesSetRights, {
      commandId: newCommandId(),
      deviceId: hub.deviceId,
      rights,
    });
  const ask = (by: DeviceClient, extra: Record<string, unknown> = {}) =>
    by.command(CommandNames.devicesCreatePairingCode, { commandId: newCommandId(), ...extra });
  const codeOf = (answer: { body: unknown }) =>
    (answer.body as { result: { code: string; url: string } }).result;
  const deviceNamed = async (name: string) =>
    (await person.listDevices()).find((device) => (device as { name: string }).name === name);

  it("is refused without the right, also with `projects`", async () => {
    for (const rights of [[], ["projects"]]) {
      await grant(rights);
      expect(await ask(hub)).toMatchObject({
        status: 403,
        body: { error: { code: "right_missing" } },
      });
    }
  });

  it("pairs a person's device that says which hub it came through", async () => {
    await grant(["gateway"]);
    const { code } = codeOf(await ask(hub));
    // The code cannot make another hub.
    await expect(pair(code, { role: "core" })).rejects.toThrow("pairing_code_invalid");
    const browser = await pair(code, { name: "x".repeat(64) });
    const device = await deviceNamed(`${"x".repeat(58)} · Mac`);
    expect(device).toMatchObject({ deviceId: browser.deviceId });
    expect((device as { role?: string }).role).toBeUndefined();
    await expect(pair(code)).rejects.toThrow("pairing_code_invalid");
  });

  it("keeps the code out of the log and the stored answers", async () => {
    await grant(["gateway"]);
    const { code } = codeOf(await ask(hub));
    await pair(code);
    expect(api.logLines.join("\n")).not.toContain(code);
    expect(api.logLines.join("\n")).not.toContain(code.replace("-", ""));
    const stored = api.db.prepare("SELECT response_json FROM commands").all();
    expect(JSON.stringify(stored)).not.toContain(code);
    expect(api.logLines.join("\n")).toContain(`"via":"${hub.deviceId}"`);
  });

  it("is good for two minutes and ends with the right or the hub", async () => {
    await grant(["gateway"]);
    const late = codeOf(await ask(hub)).code;
    api.clock.now += 2 * 60_000;
    await expect(pair(late)).rejects.toThrow("pairing_code_expired");

    const taken = codeOf(await ask(hub)).code;
    await grant([]);
    await expect(pair(taken)).rejects.toThrow("pairing_code_invalid");

    await grant(["gateway"]);
    const orphaned = codeOf(await ask(hub)).code;
    api.auth.revokeDevice(hub.deviceId ?? "");
    await expect(pair(orphaned)).rejects.toThrow("pairing_code_invalid");
  });

  it("gives a few in five minutes", async () => {
    await grant(["gateway"]);
    for (let n = 0; n < 5; n += 1) expect((await ask(hub)).status).toBe(200);
    expect(await ask(hub)).toMatchObject({
      status: 429,
      body: { error: { code: "rate_limited" } },
    });
    // The user's own codes are not counted with them.
    expect((await ask(person)).status).toBe(200);
    api.clock.now += 5 * 60_000;
    await hub.signIn();
    expect((await ask(hub)).status).toBe(200);
  });

  it("does not tell the user's code to the hub that repeats its command id", async () => {
    await grant(["gateway"]);
    const commandId = newCommandId();
    const mine = await person.command(CommandNames.devicesCreatePairingCode, { commandId });
    const theirs = await hub.command(CommandNames.devicesCreatePairingCode, { commandId });
    expect(theirs).toMatchObject({ status: 409, body: { error: { code: "command_id_reused" } } });
    expect(JSON.stringify(theirs.body)).not.toContain(codeOf(mine).code);
  });

  it("decides itself where the code is redeemed", async () => {
    await api.close();
    await open({ remoteOrigin: REMOTE });
    await grant(["gateway"]);
    const made = codeOf(await ask(hub, { target: "local" }));
    expect(made.url).toBe(`${REMOTE}/pair#code=${made.code}`);
    // Not good on this computer's own address.
    await expect(pair(made.code)).rejects.toThrow("pairing_code_invalid");
  });
});
