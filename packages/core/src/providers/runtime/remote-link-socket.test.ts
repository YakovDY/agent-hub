/**
 * FB-83: the link itself over real HTTP and WebSockets on loopback, for what a fake cannot show:
 * a peer that freezes without closing, and a snapshot that races the socket's events. The link's
 * timers run 50 times faster.
 */
import type { Socket } from "node:net";
import {
  CORE_LINK_FEATURE,
  type MachineLinkStatus,
  type Session,
  type Snapshot,
} from "@agent-hub/contract";
import { RemoteLink } from "@agent-hub/provider-remote-core/link";
import fastifyWebsocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { sleep, until } from "./test-support.ts";

const CORE = "core_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const EPOCH = "ep_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const FASTER = 50;

interface Client {
  send(data: string): void;
}

function session(sessionId: string, title: string): Session {
  const at = new Date().toISOString();
  return {
    sessionId,
    provider: "claude",
    projectId: "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    title,
    cwd: "/w",
    relativeCwd: "",
    origin: "cli",
    holder: "none",
    state: "idle",
    stateSince: at,
    waitingFor: null,
    activity: { kind: "idle", since: at, tool: null },
    live: true,
    pid: 1,
    backgroundId: null,
    backgroundState: null,
    startedAt: at,
    lastActivityAt: at,
    endReason: null,
    steer: { message: false, interrupt: false, continue: false, stop: false, reason: null },
    warning: null,
    attentionCount: 0,
    artifactCount: 0,
    subagentCounts: { running: 0, silent: 0, flagged: 0 },
    alert: null,
    alertAt: null,
  };
}

/** A hub with one session whose title counts the events, a log to replay, and a freeze. */
class Hub {
  readonly app: FastifyInstance = Fastify({ forceCloseConnections: true });
  readonly clients = new Set<Client>();
  readonly net = new Set<Socket>();
  frozen = false;
  seq = 0;
  snapshots = 0;
  /** Runs after the snapshot was taken and before it is sent. */
  whileSnapshot: () => Promise<void> = async () => {};
  private readonly log: unknown[] = [];
  private readonly sessions = new Map<string, Session>();

  event(): void {
    this.seq += 1;
    const added = session(`s${this.seq}`, String(this.seq));
    this.sessions.set(added.sessionId, added);
    const at = new Date().toISOString();
    const frame = { epoch: EPOCH, seq: this.seq, type: "session.added", at };
    this.log.push({ ...frame, data: { session: added } });
    for (const client of this.clients) client.send(JSON.stringify(this.log.at(-1)));
  }

  resync(): void {
    const frame = { op: "resync", epoch: EPOCH, seq: this.seq, reason: "of a newer hub" };
    for (const client of this.clients) client.send(JSON.stringify(frame));
  }

  freeze(on: boolean): void {
    this.frozen = on;
    for (const socket of this.net) on ? socket.pause() : socket.resume();
  }

  async listen(): Promise<string> {
    const { app } = this;
    app.server.on("connection", (socket: Socket) => {
      this.net.add(socket);
      socket.on("close", () => this.net.delete(socket));
      if (this.frozen) setImmediate(() => socket.pause());
    });
    await app.register(fastifyWebsocket);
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
    app.get("/api/v1/snapshot", async () => {
      this.snapshots += 1;
      const at = new Date().toISOString();
      const snapshot: Snapshot = {
        epoch: EPOCH,
        seq: this.seq,
        generatedAt: at,
        core: { version: "0.3.0", startedAt: at, reconciledAt: at, coreId: CORE },
        health: {
          agentsPoll: "ok",
          swttch: "absent",
          history: "ok",
          lastPollAt: null,
          lastHookAt: null,
        },
        projects: [],
        sessions: [...this.sessions.values()],
        attention: [],
        subagents: [],
      };
      const body = JSON.stringify(snapshot);
      await this.whileSnapshot();
      return JSON.parse(body);
    });
    app.get("/api/v1/events", { websocket: true }, (socket) => {
      socket.on("close", () => this.clients.delete(socket));
      socket.on("message", (data) => {
        const frame = JSON.parse(String(data));
        if (frame.op === "ping") socket.send(JSON.stringify({ op: "pong" }));
        if (frame.op !== "auth") return;
        socket.send(JSON.stringify({ op: "ready", epoch: EPOCH, seq: this.seq, replayed: 0 }));
        for (const event of this.log.slice(frame.resume?.seq ?? 0)) {
          socket.send(JSON.stringify(event));
        }
        this.clients.add(socket);
      });
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  }
}

describe("RemoteLink over real sockets", { timeout: 30_000 }, () => {
  let hub: Hub | null = null;
  let link: RemoteLink | null = null;
  const armed = new Set<unknown>();
  afterEach(async () => {
    link?.stop();
    hub?.freeze(false);
    await hub?.app.close();
    link = null;
    hub = null;
    armed.clear();
  });

  async function connect(): Promise<{ hub: Hub; link: RemoteLink; states: MachineLinkStatus[] }> {
    hub ??= new Hub();
    const origin = await hub.listen();
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ]);
    link = new RemoteLink({
      record: {
        origin,
        deviceId: "dev_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        privateKeyJwk: await crypto.subtle.exportKey("jwk", key.privateKey),
        coreId: CORE,
      },
      clientVersion: "0.2.8",
      timers: {
        setTimeout: (fn, ms) => {
          const handle = setTimeout(() => {
            armed.delete(handle);
            fn();
          }, ms / FASTER);
          armed.add(handle);
          return handle;
        },
        clearTimeout: (handle) => {
          armed.delete(handle);
          clearTimeout(handle as NodeJS.Timeout);
        },
      },
    });
    const states: MachineLinkStatus[] = [];
    link.onStatus((status) => states.push(status));
    link.start();
    return { hub, link, states };
  }

  it("notices a peer that freezes without closing, and comes back after the thaw", async () => {
    const made = await connect();
    await until("online", () => made.link.status.link === "online");
    made.hub.event();
    await until("event", () => made.link.state?.seq === 1);
    made.hub.freeze(true);
    await until("offline", () => made.link.status.link === "offline");
    expect(made.states.map((status) => status.link)).toEqual(["online", "connecting", "offline"]);
    made.hub.event();
    made.hub.freeze(false);
    made.link.wake();
    await until("online again", () => made.link.status.link === "online");
    await until("caught up", () => made.link.state?.seq === 2);
    expect(made.link.state?.sessions.size).toBe(2);
    // The socket given up during the freeze is gone too.
    await until("one socket", () => made.hub.clients.size === 1);
    made.link.stop();
    await until("no socket", () => made.hub.clients.size === 0);
    expect(armed.size).toBe(0);
  });

  it("loses nothing and applies nothing twice around the first snapshot and a resync", async () => {
    hub = new Hub();
    hub.event();
    // Events between the snapshot's making and its arrival, first without a socket, then with one.
    hub.whileSnapshot = async () => {
      hub?.event();
      await sleep(20);
      hub?.event();
    };
    const made = await connect();
    const applied: string[] = [];
    made.link.onChange((change) => {
      if (change.kind === "snapshot") applied.push("snapshot");
      else applied.push((change.data as { session: Session }).session.sessionId);
    });
    await until("caught up", () => made.link.state?.seq === 3);
    expect(applied).toEqual(["snapshot", "s2", "s3"]);
    made.hub.resync();
    made.hub.event();
    // Another `resync` while the snapshot is read: it is read once more.
    made.hub.resync();
    await until(
      "resynced",
      () => made.hub.snapshots === 3 && made.link.state?.seq === made.hub.seq,
    );
    await sleep(50);
    expect(made.link.state?.seq).toBe(made.hub.seq);
    expect([...(made.link.state?.sessions.keys() ?? [])].sort()).toEqual(
      Array.from({ length: made.hub.seq }, (_, n) => `s${n + 1}`).sort(),
    );
    const ids = applied.slice(applied.lastIndexOf("snapshot") + 1);
    expect(new Set(ids).size).toBe(ids.length);
    expect(made.states.map((status) => status.link)).toEqual(["online"]);
  });
});
