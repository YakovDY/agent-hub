/** `getSessionCommands` (FB-24): the route and the contract parse. */

import { OP_TIMEOUT_MS } from "@agent-hub/contract/provider/v2";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./client.ts";
import {
  COMMANDS_TIMEOUT_MS,
  getComposerCommands,
  getProjectCommands,
  getProjectModels,
  getSessionCommands,
} from "./session-commands.ts";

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

describe("getProjectCommands (FB-45)", () => {
  it("reads the list at a project root (id encoded)", async () => {
    const body = { source: "listing", fetchedAt: "2026-12-10T10:00:00.000Z", commands: [] };
    const calls = stubFetch(200, body);
    expect(await getProjectCommands("tok", "prj 1")).toEqual(body);
    expect(calls).toEqual(["/api/v1/projects/prj%201/commands"]);
  });
});

describe("provider query (FB-49)", () => {
  it("asks ?provider= only when a provider is given", async () => {
    const body = { source: "listing", fetchedAt: "2026-12-10T10:00:00.000Z", commands: [] };
    const calls = stubFetch(200, body);
    await getProjectCommands("tok", "prj 1", undefined, "other one");
    expect(calls).toEqual(["/api/v1/projects/prj%201/commands?provider=other%20one"]);
    const models = { source: "none", fetchedAt: null, models: [], defaultEffort: null };
    const modelCalls = stubFetch(200, models);
    await getProjectModels("tok", "prj 1", undefined, "other");
    await getProjectModels("tok", "prj 1");
    expect(modelCalls).toEqual([
      "/api/v1/projects/prj%201/models?provider=other",
      "/api/v1/projects/prj%201/models",
    ]);
  });
});

describe("getSessionCommands", () => {
  it("reads the list of a session (id encoded)", async () => {
    const body = {
      source: "listing",
      fetchedAt: "2026-12-09T10:00:00.000Z",
      commands: [{ name: "synthetic", description: "d", kind: "project" }],
    };
    const calls = stubFetch(200, body);
    expect(await getSessionCommands("tok", "s 1")).toEqual(body);
    expect(calls).toEqual(["/api/v1/sessions/s%201/commands"]);
  });

  it("surfaces a refusal as an ApiError and rejects a malformed answer", async () => {
    stubFetch(404, { error: { code: "session_not_found", message: "Unknown session." } });
    await expect(getSessionCommands("tok", "x")).rejects.toBeInstanceOf(ApiError);
    // FB-106: a source of a newer core would pass; a list that is no list is still refused.
    stubFetch(200, { source: "weird", fetchedAt: null, commands: "weird" });
    await expect(getSessionCommands("tok", "x")).rejects.toBeDefined();
  });
});

describe("FB-84", () => {
  it("a user's retry asks the core to list again (?refresh=1), with the agent when given", async () => {
    const body = { source: "none", fetchedAt: null, models: [], defaultEffort: null };
    const calls = stubFetch(200, body);
    await getProjectModels("tok", "p", undefined, undefined, true);
    await getProjectModels("tok", "p", undefined, "claude", true);
    await getProjectModels("tok", "p");
    await getProjectCommands("tok", "p", undefined, undefined, true).catch(() => {});
    expect(calls).toEqual([
      "/api/v1/projects/p/models?refresh=1",
      "/api/v1/projects/p/models?provider=claude&refresh=1",
      "/api/v1/projects/p/models",
      "/api/v1/projects/p/commands?refresh=1",
    ]);
  });

  it("the web read outlasts the gateway's op limit for both listings", () => {
    expect(COMMANDS_TIMEOUT_MS).toBeGreaterThan(OP_TIMEOUT_MS["commands.list"]);
    expect(COMMANDS_TIMEOUT_MS).toBeGreaterThan(OP_TIMEOUT_MS["models.list"]);
  });
});

describe("getComposerCommands (FB-101)", () => {
  const body = { sessionId: "s1", commands: [], skills: [] };
  it("asks the session route for a roster session", async () => {
    const calls = stubFetch(200, body);
    await getComposerCommands("tok", "s 1", true, "prj_1").catch(() => {});
    expect(calls[0]).toContain("/api/v1/sessions/s%201/commands");
  });

  it("asks the project's list for a session the roster lacks, with the provider", async () => {
    const calls = stubFetch(200, body);
    await getComposerCommands("tok", "s1", false, "prj 1", "other").catch(() => {});
    expect(calls[0]).toContain("/api/v1/projects/prj%201/commands?provider=other");
  });

  it("keeps the session route when the project is unknown", async () => {
    const calls = stubFetch(200, body);
    await getComposerCommands("tok", "s1", false, undefined).catch(() => {});
    expect(calls[0]).toContain("/api/v1/sessions/s1/commands");
  });
});
