/**
 * FB-49 P5: the listing ports on the gateway: session reads go to the session's provider,
 * project reads to Claude, and an absent Claude keeps the old empty answers.
 */
import { ErrorCodes, type ProjectModels, type SessionCommands } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/errors.ts";
import type { GatewayTarget } from "./gateway.ts";
import { gatewayCommandsPort, gatewayModelsPort, type ReadGateway } from "./gateway-reads.ts";

const COMMANDS: SessionCommands = {
  source: "listing",
  fetchedAt: "2026-12-16T10:00:00.000Z",
  commands: [],
};
const MODELS: ProjectModels = { source: "cache", fetchedAt: null, models: [], defaultEffort: null };

function fake(failWith?: ApiError) {
  const calls: Array<[GatewayTarget, string, unknown]> = [];
  const gateway: ReadGateway = {
    call: (async (target: GatewayTarget, op: string, args: unknown) => {
      calls.push([target, op, args]);
      if (failWith) throw failWith;
      return op === "models.list" ? MODELS : COMMANDS;
    }) as ReadGateway["call"],
  };
  return { gateway, calls };
}

describe("gateway-backed listing ports", () => {
  it("reads a session's commands through its own provider", async () => {
    const { gateway, calls } = fake();
    const port = gatewayCommandsPort({
      gateway,
      connected: () => true,
      defaultProvider: () => "claude",
    });
    await expect(port.get("s1")).resolves.toEqual(COMMANDS);
    expect(calls).toEqual([[{ sessionId: "s1" }, "commands.list", { sessionId: "s1" }]]);
  });

  it("answers null for a session the gateway does not know", async () => {
    const { gateway } = fake(new ApiError(404, ErrorCodes.sessionNotFound, "Unknown session."));
    const port = gatewayCommandsPort({
      gateway,
      connected: () => true,
      defaultProvider: () => "claude",
    });
    await expect(port.get("nope")).resolves.toBeNull();
  });

  it("lets a capability refusal reach the client as 422 unsupported", async () => {
    const { gateway } = fake(
      new ApiError(422, ErrorCodes.unsupported, "x", { reason: "capability_absent" }),
    );
    const port = gatewayCommandsPort({
      gateway,
      connected: () => true,
      defaultProvider: () => "claude",
    });
    await expect(port.get("s1")).rejects.toMatchObject({ statusCode: 422 });
  });

  it("reads project commands and models from the claude provider", async () => {
    const { gateway, calls } = fake();
    const options = { gateway, connected: () => true, defaultProvider: () => "claude" };
    await expect(gatewayCommandsPort(options).getByCwd("/p")).resolves.toEqual(COMMANDS);
    await expect(gatewayModelsPort(options).get("/p")).resolves.toEqual(MODELS);
    expect(calls).toEqual([
      [{ provider: "claude" }, "commands.list", { projectRoot: "/p" }],
      [{ provider: "claude" }, "models.list", { projectRoot: "/p" }],
    ]);
  });

  it("FB-95: tells the plugin the core's own record of trust, and nothing otherwise", async () => {
    const { gateway, calls } = fake();
    const commands = gatewayCommandsPort({
      gateway,
      connected: () => true,
      defaultProvider: () => "claude",
    });
    const models = gatewayModelsPort({
      gateway,
      connected: () => true,
      defaultProvider: () => "claude",
    });
    await commands.getByCwd("/p", { trusted: true });
    await commands.getByCwd("/p", { trusted: false });
    await models.get("/p", { trusted: true });
    await models.get("/p");
    expect(calls.map(([, op, args]) => [op, args])).toEqual([
      ["commands.list", { projectRoot: "/p", trusted: true }],
      ["commands.list", { projectRoot: "/p" }],
      ["models.list", { projectRoot: "/p", trusted: true }],
      ["models.list", { projectRoot: "/p" }],
    ]);
  });

  it("answers empty lists, without a call, while Claude is not connected", async () => {
    const { gateway, calls } = fake();
    const options = { gateway, connected: () => false, defaultProvider: () => "claude" };
    await expect(gatewayCommandsPort(options).getByCwd("/p")).resolves.toEqual({
      source: "none",
      fetchedAt: null,
      commands: [],
    });
    await expect(gatewayModelsPort(options).get("/p")).resolves.toEqual({
      source: "none",
      fetchedAt: null,
      models: [],
      defaultEffort: null,
    });
    expect(calls).toEqual([]);
  });

  it("reads a named provider's project lists, never Claude's in its place (P14)", async () => {
    const { gateway, calls } = fake();
    const options = {
      gateway,
      connected: (provider: string) => provider === "ref",
      defaultProvider: () => "claude",
    };
    await gatewayCommandsPort(options).getByCwd("/p", { provider: "ref", refresh: true });
    await gatewayModelsPort(options).get("/p", { provider: "ref" });
    expect(calls).toEqual([
      [{ provider: "ref" }, "commands.list", { projectRoot: "/p", refresh: true }],
      [{ provider: "ref" }, "models.list", { projectRoot: "/p" }],
    ]);
  });

  it("answers the empty lists for a named provider that is not connected (P14)", async () => {
    const { gateway, calls } = fake();
    const options = {
      gateway,
      connected: (provider: string) => provider === "claude",
      defaultProvider: () => "claude",
    };
    await expect(
      gatewayCommandsPort(options).getByCwd("/p", { provider: "ghost" }),
    ).resolves.toMatchObject({ source: "none", commands: [] });
    await expect(
      gatewayModelsPort(options).get("/p", { provider: "ghost" }),
    ).resolves.toMatchObject({ source: "none", models: [] });
    expect(calls).toEqual([]);
  });

  it("lets a named provider without the capability answer 422 unsupported (P14)", async () => {
    const { gateway } = fake(
      new ApiError(422, ErrorCodes.unsupported, "x", { reason: "capability_absent" }),
    );
    const options = { gateway, connected: () => true, defaultProvider: () => "claude" };
    await expect(
      gatewayCommandsPort(options).getByCwd("/p", { provider: "ref" }),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it("FB-83 R7: names the agent, and the session as that provider's own", async () => {
    const calls: unknown[] = [];
    const gateway: ReadGateway = {
      call: (async (target: unknown, op: string, args: unknown) => {
        calls.push([target, op, args]);
        return op === "models.list" ? MODELS : COMMANDS;
      }) as ReadGateway["call"],
    };
    const options = { gateway, connected: () => true };
    const of = { provider: "pc", agent: "codex", sessionId: "pc:a" };
    await gatewayModelsPort(options).get("C:\\shop", of);
    await gatewayCommandsPort(options).getByCwd("C:\\shop", of);
    const target = { provider: "pc", sessionId: "pc:a" };
    const projectRoot = "C:\\shop";
    expect(calls).toEqual([
      [target, "models.list", { projectRoot, agent: "codex", sessionId: "pc:a" }],
      [target, "commands.list", { projectRoot, agent: "codex", forSessionId: "pc:a" }],
    ]);
  });
});
