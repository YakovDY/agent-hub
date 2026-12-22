/**
 * FB-83: the real link plugin in its worker, added by the runtime by its package name, against a
 * loopback hub with real HTTP and a real WebSocket (no network beyond 127.0.0.1).
 */
import { CORE_LINK_FEATURE, type ProviderInfo } from "@agent-hub/contract";
import fastifyWebsocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { REMOTE_PACKAGE } from "../../config-defaults.ts";
import { ProviderRuntime } from "./runtime.ts";
import { type Line, recordingLog, until } from "./test-support.ts";

const CORE = "core_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const EPOCH = "ep_01ARZ3NDEKTSV4RRFFQ69G5FAV";

async function fakeHub(): Promise<FastifyInstance> {
  const app = Fastify({ forceCloseConnections: true });
  await app.register(fastifyWebsocket);
  const at = () => new Date().toISOString();
  app.get("/api/meta", async () => ({
    apiVersion: 1,
    minClientVersion: "0.1.0",
    coreVersion: "0.3.0",
    epoch: EPOCH,
    features: [CORE_LINK_FEATURE],
    os: "linux",
  }));
  app.post("/api/v1/auth/challenge", async () => ({ nonce: "n".repeat(43) }));
  app.post("/api/v1/auth/token", async () => ({ token: "t" }));
  app.get("/api/v1/snapshot", async () => ({
    epoch: EPOCH,
    seq: 1,
    generatedAt: at(),
    core: { version: "0.3.0", startedAt: at(), reconciledAt: at(), coreId: CORE },
    health: {
      agentsPoll: "ok",
      swttch: "absent",
      history: "ok",
      lastPollAt: null,
      lastHookAt: null,
    },
    projects: [],
    sessions: [],
    attention: [],
    subagents: [],
  }));
  app.get("/api/v1/events", { websocket: true }, (socket) => {
    socket.on("message", (data) => {
      if (JSON.parse(String(data)).op === "auth") {
        socket.send(JSON.stringify({ op: "ready", epoch: EPOCH, seq: 1, replayed: 0 }));
      }
    });
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  return app;
}

describe("the link plugin in the runtime", { timeout: 30_000 }, () => {
  let hub: FastifyInstance | null = null;
  let runtime: ProviderRuntime | null = null;
  afterEach(async () => {
    await runtime?.stop();
    await hub?.close();
    runtime = null;
    hub = null;
  });

  it("goes online, stores only the core id, and offline when the hub is gone", async () => {
    hub = await fakeHub();
    const address = hub.server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ]);
    const lines: Line[] = [];
    const updates: ProviderInfo[] = [];
    const stored: string[] = [];
    runtime = new ProviderRuntime({
      specifiers: [],
      providerOptions: {},
      log: recordingLog(lines),
      coreVersion: "0.2.8",
      projects: () => [],
      storage: {
        load: () => new Map(),
        put: (provider, name) => stored.push(`${provider}/${name}`),
        delete: () => {},
      },
      onSession: () => {},
      onOff: () => {},
      onProviderUpdated: (info) => updates.push(info),
    });
    runtime.startWorkers();
    runtime.addInstance({
      specifier: REMOTE_PACKAGE,
      instance: "pc",
      label: "PC",
      options: {
        origin: `http://127.0.0.1:${port}`,
        deviceId: "dev_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        privateKeyJwk: await crypto.subtle.exportKey("jwk", key.privateKey),
        coreId: CORE,
      },
    });
    const link = () => runtime?.info().find((item) => item.id === "pc")?.machine;
    await until("online", () => link()?.link === "online", 20_000);
    expect(link()).toMatchObject({ label: "PC", version: "0.3.0", os: "linux" });
    await runtime.reconnectInstance("pc");
    await hub.close();
    await until("lost", () => link()?.link === "connecting");
    runtime.flushAllStorage();
    expect(stored).toContain("pc/coreId");
    expect(lines.filter((line) => line.level === "error")).toEqual([]);
  });
});
