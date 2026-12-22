import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./client.ts";
import { fetchHistory } from "./history.ts";
import { removeSession } from "./sessions.ts";

const T = "2026-12-01T10:00:00.000Z";
const ITEM = {
  sessionId: "11111111-1111-4111-8111-111111111111",
  projectId: "prj_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  title: "Fix",
  relativeCwd: "",
  state: "asleep",
  removed: true,
  lastActivityAt: T,
  createdAt: null,
  origin: null,
  gitBranch: null,
};

function stubFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("history and session API", () => {
  it("fetches a history page with limit and cursor and parses it with the contract", async () => {
    const calls = stubFetch(200, { items: [ITEM], nextCursor: "abc" });
    expect(await fetchHistory("tok", ITEM.projectId)).toEqual({ items: [ITEM], nextCursor: "abc" });
    expect(calls[0]?.url).toBe(`/api/v1/projects/${ITEM.projectId}/history`);
    await fetchHistory("tok", ITEM.projectId, { limit: 10, cursor: "a-b_c" });
    expect(calls[1]?.url).toBe(`/api/v1/projects/${ITEM.projectId}/history?limit=10&cursor=a-b_c`);
    const headers = (calls[1]?.init.headers ?? {}) as Record<string, string>;
    expect(headers.authorization).toBe("Bearer tok");

    // FB-106: a state of a newer core would pass; a wrong type is still refused.
    stubFetch(200, { items: [{ ...ITEM, state: 7 }], nextCursor: null });
    await expect(fetchHistory("tok", ITEM.projectId)).rejects.toThrow();
  });

  it("surfaces 404 and 503 as ApiError codes", async () => {
    stubFetch(503, { error: { code: "history_unavailable", message: "m" } });
    await expect(fetchHistory("tok", ITEM.projectId)).rejects.toMatchObject({
      status: 503,
      code: "history_unavailable",
    });
    stubFetch(404, { error: { code: "project_not_found", message: "m" } });
    await expect(fetchHistory("tok", ITEM.projectId)).rejects.toBeInstanceOf(ApiError);
  });

  it("sends sessions.remove with a command id", async () => {
    const calls = stubFetch(200, { commandId: "cmd_x", status: "accepted", result: {} });
    await removeSession("tok", ITEM.sessionId);
    expect(calls[0]?.url).toBe("/api/v1/commands/sessions.remove");
    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body.sessionId).toBe(ITEM.sessionId);
    expect(body.commandId).toMatch(/^cmd_[0-9A-HJKMNP-TV-Z]{26}$/);

    stubFetch(409, {
      commandId: "cmd_x",
      status: "rejected",
      error: { code: "session_active", message: "m" },
    });
    await expect(removeSession("tok", ITEM.sessionId)).rejects.toMatchObject({
      code: "session_active",
    });
  });
});
