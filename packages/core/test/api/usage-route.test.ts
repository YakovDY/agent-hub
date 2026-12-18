/**
 * FB-49 P8 over HTTP: `GET /api/v1/providers/:provider/usage` (token, 404 without a snapshot or
 * for an unknown provider) and `providers.refreshUsage` (the agent's snapshot, throttled to one
 * op per 30 s, 422 `unsupported` without the capability, idempotent by `commandId`).
 */
import { ProvidersRefreshUsageAccepted, type UsageSnapshot } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UsageService } from "../../src/providers/usage.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import type { DeviceClient } from "../support/device-client.ts";
import { newCommandId } from "../support/device-client.ts";

const SNAPSHOT: UsageSnapshot = {
  indicator: { valuePct: 57, label: "57%", tone: "ok" },
  panel: { title: "Synthetic usage", sections: [] },
  fetchedAt: "2026-12-17T10:00:00.000Z",
  refreshable: true,
};

describe("usage routes (FB-49 P8)", () => {
  let api: TestApi;
  let client: DeviceClient;
  let calls: string[];
  let cache: Map<string, UsageSnapshot | null>;
  let clock: number;

  beforeEach(async () => {
    calls = [];
    cache = new Map();
    clock = 1_000_000;
    const service = new UsageService({
      providers: () => [
        { id: "demo", usage: true, on: true },
        { id: "plain", usage: false, on: true },
      ],
      cached: (id) => cache.get(id) ?? null,
      call: async (id) => {
        calls.push(id);
        return SNAPSHOT;
      },
      adopt: (id, usage) => cache.set(id, usage),
      log: { debug() {}, info() {}, warn() {}, error() {} } as never,
      now: () => clock,
    });
    api = await createTestApi({ usage: service });
    client = await pairedDevice(api);
  });
  afterEach(async () => {
    await api.close();
  });

  const get = (provider: string, token: string | null = client.token) =>
    client.http({
      method: "GET",
      url: `/api/v1/providers/${provider}/usage`,
      ...(token === null ? {} : { token }),
    });

  it("needs a token and answers 404 without a snapshot, for a provider without usage, or unknown", async () => {
    expect((await get("demo", null)).status).toBe(401);
    expect((await get("demo")).status).toBe(404);
    cache.set("plain", SNAPSHOT);
    expect((await get("plain")).status).toBe(404);
    expect((await get("nope")).status).toBe(404);
    cache.set("demo", SNAPSHOT);
    const found = await get("demo");
    expect(found.status).toBe(200);
    expect(found.body).toEqual(SNAPSHOT);
  });

  it("refreshUsage answers the snapshot and a repeat inside 30 s does not ask again", async () => {
    const first = await client.command("providers.refreshUsage", {
      commandId: newCommandId(),
      provider: "demo",
    });
    expect(first.status).toBe(200);
    expect(ProvidersRefreshUsageAccepted.parse(first.body).result.usage).toEqual(SNAPSHOT);
    clock += 5_000;
    const second = await client.command("providers.refreshUsage", {
      commandId: newCommandId(),
      provider: "demo",
    });
    expect(ProvidersRefreshUsageAccepted.parse(second.body).result.usage).toEqual(SNAPSHOT);
    expect(calls).toEqual(["demo"]);
    clock += 31_000;
    await client.command("providers.refreshUsage", { commandId: newCommandId(), provider: "demo" });
    expect(calls).toEqual(["demo", "demo"]);
  });

  it("refuses a provider that is absent or has no usage capability with 422", async () => {
    for (const provider of ["plain", "nope"]) {
      const answer = await client.command("providers.refreshUsage", {
        commandId: newCommandId(),
        provider,
      });
      expect(answer.status).toBe(422);
      expect(answer.body).toMatchObject({
        status: "rejected",
        error: { code: "unsupported", details: { reason: "capability_absent" } },
      });
    }
    expect(calls).toEqual([]);
  });
});
