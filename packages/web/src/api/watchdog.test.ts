/** `getWatchdogLog` (E04 story 4, req 2): the route, the paging query and the contract parse. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./client.ts";
import { getWatchdogLog } from "./watchdog.ts";

const entry = {
  id: "wdg_01J9ZZZZZZZZZZZZZZZZZZZZZZ",
  sessionId: "s 1",
  agentId: "a1",
  episodeId: null,
  at: "2026-12-03T10:00:00.000Z",
  kind: "tracked",
  fromState: null,
  toState: "running",
  reason: null,
  detail: {},
};

function stubFetch(status: number, body: unknown) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("getWatchdogLog", () => {
  it("reads the page, passing limit and before", async () => {
    const calls = stubFetch(200, { items: [entry], nextBefore: entry.id });
    const page = await getWatchdogLog("tok", "s 1", { limit: 2, before: "wdg_X" });
    expect(page.items).toHaveLength(1);
    expect(page.nextBefore).toBe(entry.id);
    expect(calls[0]).toBe("/api/v1/sessions/s%201/watchdog?limit=2&before=wdg_X");
  });

  it("asks for the newest page without a query", async () => {
    const calls = stubFetch(200, { items: [], nextBefore: null });
    await getWatchdogLog("tok", "s1");
    expect(calls[0]).toBe("/api/v1/sessions/s1/watchdog");
  });

  it("turns session_not_found into an ApiError", async () => {
    stubFetch(404, { error: { code: "session_not_found", message: "no" } });
    const error = await getWatchdogLog("tok", "nope").catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 404, code: "session_not_found" });
  });
});
