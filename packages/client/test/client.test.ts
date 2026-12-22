import { DevicesList, Meta } from "@agent-hub/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError, requestJson, sendCommand } from "../src/client.ts";

const fetchMeta = () => requestJson("/api/meta", { schema: Meta });

const META = {
  apiVersion: 1,
  minClientVersion: "0.1.0",
  coreVersion: "0.1.0",
  epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubFetch(...answers: Array<Response | Error>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const answer = answers.shift();
    if (!answer) throw new Error("no more answers");
    if (answer instanceof Error) throw answer;
    return answer;
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("requestJson", () => {
  it("parses a 2xx answer with the contract and ignores unknown fields", async () => {
    stubFetch(jsonResponse(200, { ...META, extra: true }));
    expect(await fetchMeta()).toEqual(META);
  });

  it("rejects an answer that does not match the contract (an unknown value alone would pass)", async () => {
    stubFetch(jsonResponse(200, { ...META, coreVersion: 2 }));
    await expect(requestJson("/api/meta", { schema: Meta })).rejects.toThrow();
  });

  it("sends the bearer token and JSON body, never in the URL", async () => {
    const calls = stubFetch(jsonResponse(200, { items: [] }));
    await requestJson("/api/v1/devices", { token: "secret-token", schema: DevicesList });
    expect(calls[0]?.url).toBe("/api/v1/devices");
    expect(calls[0]?.url).not.toContain("secret-token");
    expect((calls[0]?.init.headers as Record<string, string> | undefined)?.authorization).toBe(
      "Bearer secret-token",
    );
  });

  it("turns an error envelope into ApiError with status and code", async () => {
    stubFetch(jsonResponse(401, { error: { code: "token_expired", message: "Token expired." } }));
    const error = await requestJson("/api/v1/devices", { schema: DevicesList }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 401, code: "token_expired" });
  });

  it("turns a rejected command into ApiError with its commandId", async () => {
    stubFetch(
      jsonResponse(409, {
        commandId: "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
        status: "rejected",
        error: { code: "command_id_reused", message: "Reused." },
      }),
    );
    const error = await requestJson("/x", { body: {}, schema: DevicesList }).catch((e) => e);
    expect(error).toMatchObject({
      status: 409,
      code: "command_id_reused",
      commandId: "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
      details: undefined,
    });
  });

  it("keeps a rejection's details (launch_failed stage)", async () => {
    stubFetch(
      jsonResponse(502, {
        commandId: "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
        status: "rejected",
        error: { code: "launch_failed", message: "No.", details: { stage: "init" } },
      }),
    );
    const error = await requestJson("/x", { body: {}, schema: DevicesList }).catch((e) => e);
    expect(error).toMatchObject({ code: "launch_failed", details: { stage: "init" } });
  });

  it("answers a non-JSON error with code unknown, and a failed fetch with NetworkError", async () => {
    stubFetch(new Response("oops", { status: 502 }), new TypeError("fetch failed"));
    await expect(requestJson("/x", { schema: DevicesList })).rejects.toMatchObject({
      status: 502,
      code: "unknown",
    });
    await expect(requestJson("/x", { schema: DevicesList })).rejects.toBeInstanceOf(NetworkError);
  });
});

describe("sendCommand", () => {
  it("re-sends the same commandId after a network failure", async () => {
    const calls = stubFetch(
      new TypeError("fetch failed"),
      jsonResponse(200, { commandId: "x", status: "accepted", result: {} }),
    );
    await sendCommand(
      "devices.revoke",
      { deviceId: "dev_1" },
      { token: "t", schema: { parse: (v) => v } },
    );
    expect(calls).toHaveLength(2);
    const bodies = calls.map((call) => JSON.parse(String(call.init.body)));
    expect(bodies[0].commandId).toMatch(/^cmd_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(bodies[1].commandId).toBe(bodies[0].commandId);
    expect(bodies[0].deviceId).toBe("dev_1");
    expect(calls[0]?.url).toBe("/api/v1/commands/devices.revoke");
  });

  it("does not retry a refused command and gives up after the retries", async () => {
    stubFetch(
      jsonResponse(404, {
        commandId: "c",
        status: "rejected",
        error: { code: "device_not_found", message: "" },
      }),
    );
    await expect(
      sendCommand("devices.revoke", { deviceId: "d" }, { token: "t", schema: { parse: (v) => v } }),
    ).rejects.toMatchObject({ code: "device_not_found" });

    const calls = stubFetch(new TypeError("a"), new TypeError("b"), new TypeError("c"));
    await expect(
      sendCommand("devices.revoke", { deviceId: "d" }, { token: "t", schema: { parse: (v) => v } }),
    ).rejects.toBeInstanceOf(NetworkError);
    expect(calls).toHaveLength(3);
  });
});
