/**
 * FB-49 P11 over HTTP: `GET /api/v1/sessions/:id/context` through the real gateway and a stubbed
 * runtime: token, 404 unknown session, 422 without the capability, 404 when the op answers null,
 * 200 with the plugin's own session id and the labelled rows.
 */

import type { SessionContextDetail } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProviderGateway } from "../../src/providers/gateway.ts";
import { ProviderCallError } from "../../src/providers/runtime/runtime.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import type { DeviceClient } from "../support/device-client.ts";

const DETAIL: SessionContextDetail = {
  categories: [
    { id: "messages", label: "Повідомлення", tokens: 100, kind: "used" },
    { id: "free_space", label: "Вільно", tokens: 900, kind: "free" },
  ],
};

describe("session context route (FB-49 P11)", () => {
  let api: TestApi;
  let client: DeviceClient;
  let caps: { context?: { categories?: boolean } } | null;
  let answer: SessionContextDetail | null;
  let sent: Array<{ op: string; args: unknown }>;

  beforeEach(async () => {
    caps = { context: { categories: true } };
    answer = DETAIL;
    sent = [];
    const runtime = {
      capabilities: () => caps,
      ownSessionId: (_provider: string, id: string) => `own-${id}`,
      call: async (_provider: string, op: string, args: unknown) => {
        sent.push({ op, args });
        return answer;
      },
    };
    const gateway = new ProviderGateway({
      runtime: runtime as never,
      roster: { entry: (id) => (id === "s1" ? { record: { provider: "demo" } } : undefined) },
    });
    api = await createTestApi({
      sessionContext: (sessionId) =>
        gateway.call({ sessionId }, "session.contextDetail", { sessionId }),
    });
    client = await pairedDevice(api);
  });
  afterEach(async () => {
    await api.close();
  });

  const get = (id: string, token: string | null = client.token) =>
    client.http({
      method: "GET",
      url: `/api/v1/sessions/${id}/context`,
      ...(token === null ? {} : { token }),
    });

  it("needs a token", async () => {
    expect((await get("s1", null)).status).toBe(401);
  });

  it("answers 200 with the rows and hands the plugin its own session id", async () => {
    const res = await get("s1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual(DETAIL);
    expect(sent).toEqual([{ op: "session.contextDetail", args: { sessionId: "own-s1" } }]);
  });

  it("answers 404 session_not_found for an unknown session", async () => {
    const res = await get("nope");
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: { code: "session_not_found" } });
  });

  it("answers 422 unsupported without the capability", async () => {
    caps = { context: {} };
    const res = await get("s1");
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ error: { code: "unsupported" } });
    expect(sent).toHaveLength(0);
  });

  it("answers 404 not_found when the op answers null", async () => {
    answer = null;
    const res = await get("s1");
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: { code: "not_found" } });
  });

  it("maps a failing plugin to 502", async () => {
    const gateway = new ProviderGateway({
      runtime: {
        capabilities: () => caps,
        ownSessionId: () => "x",
        call: async () => {
          throw new ProviderCallError("internal", "boom");
        },
      } as never,
      roster: { entry: () => ({ record: { provider: "demo" } }) },
    });
    await expect(
      gateway.call({ sessionId: "s1" }, "session.contextDetail", { sessionId: "s1" }),
    ).rejects.toMatchObject({ statusCode: 502 });
  });
});
