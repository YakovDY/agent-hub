/** FB-99: pairing another hub with a matching code, and what the exchange refuses. */
import { randomBytes } from "node:crypto";
import {
  CommandNames,
  ErrorEnvelope,
  EventTypes,
  PairRequestCreated,
  PairRequestList,
  PairRequestRevealed,
  PairRequestStatus,
  PairResponse,
  pairRequestCode,
  pairRequestCommit,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { DeviceClient, newCommandId } from "../support/device-client.ts";

const nonce = () => randomBytes(32).toString("base64url");

describe("pair requests", () => {
  let api: TestApi;
  beforeEach(async () => {
    api = await createTestApi({ fakeClock: true });
  });
  afterEach(() => api.close());

  const post = (url: string, body: unknown, headers?: Record<string, string>) =>
    api.http({ method: "POST", url, body, ...(headers ? { headers } : {}) });
  const code = (body: unknown) => ErrorEnvelope.parse(body).error.code;

  async function ask(client?: DeviceClient, name = "Mac") {
    const other = client ?? (await DeviceClient.create(api.http));
    const clientNonce = nonce();
    const response = await post("/api/v1/pair/requests", {
      name,
      publicKey: other.publicKey,
      role: "core",
      commit: await pairRequestCommit(clientNonce),
    });
    return { other, clientNonce, response };
  }

  async function asked(client?: DeviceClient) {
    const { other, clientNonce, response } = await ask(client);
    return { other, clientNonce, ...PairRequestCreated.parse(response.body) };
  }

  const reveal = (requestId: string, clientNonce: string) =>
    post(`/api/v1/pair/requests/${requestId}/reveal`, { clientNonce });
  const status = (requestId: string, clientNonce: string) =>
    post(`/api/v1/pair/requests/${requestId}/status`, { clientNonce });

  async function waiting(person: DeviceClient) {
    const response = await api.http({
      method: "GET",
      url: "/api/v1/pair/requests",
      token: person.token ?? "",
    });
    return PairRequestList.parse(response.body).items;
  }

  const answer = (person: DeviceClient, requestId: string, accept: boolean) =>
    person.command(CommandNames.devicesAnswerPairRequest, {
      commandId: newCommandId(),
      requestId,
      accept,
    });

  it("shows nothing before the reveal, then the same code on both sides, and pairs on accept", async () => {
    const person = await pairedDevice(api);
    const seen: unknown[] = [];
    api.bus.subscribe((event) => {
      if (event.type === EventTypes.pairRequestsChanged) seen.push(event.data);
    });
    const request = await asked();
    expect(await waiting(person)).toEqual([]);
    expect(seen).toEqual([]);
    const early = await answer(person, request.requestId, true);
    expect(early.status).toBe(404);

    const revealed = PairRequestRevealed.parse(
      (await reveal(request.requestId, request.clientNonce)).body,
    );
    expect(revealed.status).toBe("pending");
    // The nonce comes only now, and it is the one promised at the start.
    const hubNonce = String(revealed.nonce);
    expect(await pairRequestCommit(hubNonce)).toBe(request.nonceCommit);
    const [shown] = await waiting(person);
    expect(shown).toMatchObject({ requestId: request.requestId, name: "Mac" });
    expect(shown?.code).toBe(
      await pairRequestCode(request.other.publicKey, request.clientNonce, hubNonce),
    );
    expect(seen).toHaveLength(1);
    // A repeat of the reveal changes nothing.
    expect((await reveal(request.requestId, request.clientNonce)).status).toBe(200);
    expect(seen).toHaveLength(1);

    expect((await answer(person, request.requestId, true)).status).toBe(200);
    const done = PairRequestStatus.parse(
      (await status(request.requestId, request.clientNonce)).body,
    );
    expect(done.status).toBe("accepted");
    expect(done.device).toMatchObject({ role: "core", name: "Mac" });
    request.other.deviceId = done.device?.deviceId ?? null;
    await request.other.signIn();
    expect(await waiting(person)).toEqual([]);
    // Over: neither another answer nor the same key again.
    expect((await answer(person, request.requestId, false)).status).toBe(404);
    const again = await ask(request.other);
    expect([again.response.status, code(again.response.body)]).toEqual([409, "key_already_paired"]);
    expect(api.logLines.join("\n")).not.toContain(request.clientNonce);
    expect(api.logLines.join("\n")).not.toContain(hubNonce);
  });

  it("tells a declined request so", async () => {
    const person = await pairedDevice(api);
    const request = await asked();
    await reveal(request.requestId, request.clientNonce);
    expect((await answer(person, request.requestId, false)).status).toBe(200);
    expect((await status(request.requestId, request.clientNonce)).body).toEqual({
      status: "declined",
    });
    expect(await person.listDevices()).toHaveLength(1);
  });

  it("answers nobody who does not know the client nonce", async () => {
    await pairedDevice(api);
    const request = await asked();
    for (const call of [reveal, status]) {
      const wrong = await call(request.requestId, nonce());
      expect([wrong.status, code(wrong.body)]).toEqual([403, "pair_request_mismatch"]);
    }
    const unknown = await status("pr_01J9Z3K5V7X8Y9Z0A1B2C3D4E5", request.clientNonce);
    expect([unknown.status, code(unknown.body)]).toEqual([404, "pair_request_not_found"]);
  });

  it("is refused when nobody could confirm it", async () => {
    const none = await ask();
    expect([none.response.status, code(none.response.body)]).toEqual([409, "pairing_unavailable"]);
    // A core device cannot confirm anything either.
    const hub = await DeviceClient.create(api.http);
    PairResponse.parse(
      (
        await post("/api/v1/pair", {
          code: api.auth.createPairingCode(api.port()).code,
          name: "Other hub",
          publicKey: hub.publicKey,
          role: "core",
        })
      ).body,
    );
    expect((await ask()).response.status).toBe(409);
  });

  it("keeps at most three open, frees an unrevealed place after 30 s and expires after 5 min", async () => {
    const person = await pairedDevice(api);
    const first = await asked();
    await asked();
    await asked();
    const full = await ask();
    expect([full.response.status, code(full.response.body)]).toEqual([429, "pair_requests_full"]);
    // The same key again replaces its older request.
    const replaced = await asked(first.other);
    expect((await status(first.requestId, first.clientNonce)).body).toEqual({ status: "expired" });
    // It was never shown, so its nonce (and with it the code) stays unknown.
    expect((await reveal(first.requestId, first.clientNonce)).body).toEqual({ status: "expired" });
    await reveal(replaced.requestId, replaced.clientNonce);

    api.clock.now += 31_000;
    const next = await asked();
    await reveal(next.requestId, next.clientNonce);
    expect(await waiting(person)).toHaveLength(2);

    api.clock.now += 5 * 60_000;
    expect(await waiting(person)).toEqual([]);
    expect((await answer(person, next.requestId, true)).status).toBe(404);
    expect((await status(next.requestId, next.clientNonce)).body).toEqual({ status: "expired" });
  });

  it("takes the characters out of a name that could mislead", async () => {
    const person = await pairedDevice(api);
    const trick = "Mac\u202e\u200b\n\n  of\u0007 mine\u2066";
    const { response, clientNonce } = await ask(undefined, trick);
    const { requestId } = PairRequestCreated.parse(response.body);
    await reveal(requestId, clientNonce);
    expect((await waiting(person)).map((item) => item.name)).toEqual(["Mac of mine"]);
    const empty = await ask(undefined, "\u200b \u202e");
    expect([empty.response.status, code(empty.response.body)]).toEqual([400, "bad_request"]);
  });

  it("tells the pages when a request they show is replaced", async () => {
    const person = await pairedDevice(api);
    const first = await asked();
    await reveal(first.requestId, first.clientNonce);
    const seen: unknown[] = [];
    api.bus.subscribe((event) => seen.push(event.data));
    await asked(first.other);
    expect(await waiting(person)).toEqual([]);
    expect(seen).toEqual([{ items: [] }]);
  });

  describe("through the tunnel", () => {
    const HOST = "desk.tail-test.ts.net:47843";
    beforeEach(async () => {
      await api.close();
      api = await createTestApi({ fakeClock: true, remoteOrigin: `https://${HOST}` });
    });

    async function from(address: string) {
      const headers = { "x-forwarded-host": HOST, "x-forwarded-for": address };
      const other = await DeviceClient.create(api.http);
      const clientNonce = nonce();
      const response = await post(
        "/api/v1/pair/requests",
        {
          name: address,
          publicKey: other.publicKey,
          role: "core",
          commit: await pairRequestCommit(clientNonce),
        },
        headers,
      );
      if (response.status !== 200) return response.status;
      const { requestId } = PairRequestCreated.parse(response.body);
      const url = `/api/v1/pair/requests/${requestId}`;
      return {
        reveal: async () => (await post(`${url}/reveal`, { clientNonce }, headers)).status,
        status: async () => (await post(`${url}/status`, { clientNonce }, headers)).status,
      };
    }

    it("one computer that floods cannot keep another from being paired", async () => {
      const person = await pairedDevice(api);
      const statuses: number[] = [];
      for (let i = 0; i < 20; i += 1) {
        // What a client puts in front of the header changes nothing: the proxy's own is last.
        const asked = await from(`10.0.0.${i}, 100.64.0.66`);
        statuses.push(typeof asked === "number" ? asked : await asked.reveal());
      }
      expect(statuses.filter((it) => it === 200)).toHaveLength(5);
      const mine = await from("100.64.0.2");
      if (typeof mine === "number") throw new Error(`refused: ${mine}`);
      expect(await mine.reveal()).toBe(200);
      expect((await waiting(person)).map((item) => item.name)).toContain("100.64.0.2");
      expect(await waiting(person)).toHaveLength(2);
    });

    it("a flood of polls does not use up another computer's", async () => {
      await pairedDevice(api);
      const mine = await from("100.64.0.2");
      const flood = await from("100.64.0.66");
      if (typeof mine === "number" || typeof flood === "number") throw new Error("refused");
      let last = 200;
      for (let i = 0; i < 400 && last === 200; i += 1) last = await flood.status();
      expect(last).toBe(429);
      expect(await mine.status()).toBe(200);
    });
  });

  it("limits how fast anybody may ask", async () => {
    await pairedDevice(api);
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) statuses.push((await ask()).response.status);
    expect(statuses.filter((it) => it === 429).length).toBeGreaterThan(0);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  it("takes no answer from a device that was revoked, and nothing but the role core", async () => {
    const person = await pairedDevice(api);
    const request = await asked();
    await reveal(request.requestId, request.clientNonce);
    api.auth.revokeDevice(person.deviceId ?? "");
    expect((await answer(person, request.requestId, true)).status).toBe(401);
    const wrongRole = await post("/api/v1/pair/requests", {
      name: "Mac",
      publicKey: request.other.publicKey,
      role: "person",
      commit: await pairRequestCommit(nonce()),
    });
    expect(wrongRole.status).toBe(400);
  });
});
