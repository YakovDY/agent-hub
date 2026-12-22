/**
 * FB-106: an interface of one's own, as far as it needs no browser: the client library against a
 * real core with the reference plugin and its fake agent. NO real `claude` runs, so this file may
 * run beside anything. The example page itself is checked by `npm run interface:smoke`.
 */
import {
  ApiError,
  commandIdOf,
  createHub,
  type Hub,
  isUnsettled,
  memoryStore,
  newCommandId,
} from "@agent-hub/client";
import { AdminPairingCode } from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { startFakeAgent, until } from "./support/fake-agent.ts";
import { adminRequest, HubClient } from "./support/hub-client.ts";
import { e2eDir } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const SESSION = "reference:s1";

describe.skipIf(!ENABLED)("an interface built on the client library", { timeout: 60_000 }, () => {
  let agent: Awaited<ReturnType<typeof startFakeAgent>>;
  let core: DevCore;
  let hub: Hub;
  let root: string;
  /** While true, the answers to messages are dropped after the core got them. */
  let loseAnswers = false;

  const pairingCode = async () =>
    AdminPairingCode.parse(
      (await adminRequest(core.adminSock, "POST", "/admin/v1/pairing-codes")).body,
    ).code;
  const session = () => hub.roster.state.sessions.find((s) => s.sessionId === SESSION);

  beforeAll(async () => {
    agent = await startFakeAgent();
    core = await startDevCore(agent.config);
    root = e2eDir("interface-library");
    const admin = await HubClient.pair(core.baseUrl, core.adminSock);
    expect((await admin.command("projects.register", { path: root })).status).toBe(200);
    hub = createHub({
      baseUrl: core.baseUrl,
      store: memoryStore(),
      fetch: async (input, init) => {
        const answer = await fetch(input, init);
        if (loseAnswers && String(input).endsWith("sessions.sendMessage")) {
          await answer.arrayBuffer();
          throw new TypeError("the answer was lost");
        }
        return answer;
      },
    });
    hub.start();
  }, 60_000);

  afterAll(async () => {
    hub?.stop();
    await core?.dispose();
    agent?.stop();
  });

  it("pairs with a code and reads the live data", async () => {
    await until("unpaired", () => hub.auth.state.status === "unpaired");
    await hub.auth.pair(await pairingCode(), "Duty board");
    await until("live", () => hub.roster.state.connection === "live");
    expect(hub.compatibility).not.toBe("client_too_old");
    await agent.emit({ ev: "session", id: "s1", cwd: root, status: "idle", title: "Fix the cart" });
    await until("the session", () => session()?.title === "Fix the cart");
    expect(session()?.steer.message).toBe(true);
  });

  it("follows a conversation and sends a message", async () => {
    await agent.line("s1", "assistant", "What shall I do?");
    const conversation = hub.conversation(SESSION);
    conversation.start();
    await until("the first line", () => conversation.state.items.length === 1);
    await until("live items", () => conversation.state.stream.status === "active");
    await hub.command("sessions.sendMessage", { sessionId: SESSION, text: "Run the tests" });
    await until("the message", () =>
      conversation.state.items.some((item) => item.text === "Run the tests"),
    );
    conversation.stop();
  });

  it("answers a permission request once", async () => {
    await agent.emit({
      ev: "ask",
      key: "k1",
      id: "s1",
      type: "permission",
      tool: "shell",
      input: "npm test",
    });
    const request = await until("the request", () => hub.roster.state.attention[0]);
    const { detail } = await hub.request("GET /api/v1/attention/:attentionId", {
      params: { attentionId: request.id },
    });
    expect(detail?.inputText).toContain("npm test");
    await hub.command("attention.answer", { attentionId: request.id, behavior: "allow" });
    await until("resolved", () => hub.roster.state.attention.length === 0);
    const again = await hub
      .command("attention.answer", { attentionId: request.id, behavior: "deny" })
      .catch((error: unknown) => error);
    expect(again).toBeInstanceOf(ApiError);
    expect((again as ApiError).code).toBe("already_resolved");
    expect(isUnsettled(again)).toBe(false);
    expect((await agent.inbox("answer")).map((a) => a.behavior)).toEqual(["allow"]);
  });

  it("asks what became of a message whose answer was lost, and sends it once", async () => {
    await agent.emit({ ev: "session", id: "s1", status: "idle" });
    const before = (await agent.inbox("message")).length;
    const commandId = newCommandId();
    loseAnswers = true;
    const failure = await hub
      .command("sessions.sendMessage", { sessionId: SESSION, text: "Only once" }, { commandId })
      .catch((error: unknown) => error);
    loseAnswers = false;
    expect(isUnsettled(failure)).toBe(true);
    expect(commandIdOf(failure)).toBe(commandId);
    expect(await hub.outcome(commandId)).toMatchObject({ state: "done", httpStatus: 200 });
    expect((await agent.inbox("message")).length).toBe(before + 1);
    expect(await hub.outcome(newCommandId())).toEqual({ state: "never" });
  });

  it("keeps its data over a restart of the core and reads it again", async () => {
    const { home, offset } = core;
    await core.stop();
    await until("not live", () => hub.roster.state.connection !== "live");
    expect(session()).toBeDefined();
    core = await startDevCore({}, { reuse: { home, offset } });
    await until("live again", () => hub.roster.state.connection === "live", 45_000);
    await agent.emit({ ev: "session", id: "s1", status: "busy" });
    await until("the new state", () => session()?.state === "working", 30_000);
  });

  it("goes back to pairing when the device is revoked", async () => {
    const state = hub.auth.state;
    if (state.status !== "ready") throw new Error(`not signed in: ${state.status}`);
    const admin = await HubClient.pair(core.baseUrl, core.adminSock);
    const revoked = await admin.command("devices.revoke", { deviceId: state.device.deviceId });
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    await until("unpaired", () => hub.auth.state.status === "unpaired");
    expect(hub.roster.state.sessions).toEqual([]);
  });
});
