/**
 * FB-116 (AD-127, AD-128): `GET /api/v1/links` and the road `ANY /api/v1/via/:coreId/*`. The
 * gateway only carries. It knows its caller by the token in `x-agent-hub-gate`; `authorization`
 * is the far computer's and is never read here. Only a computer this core is linked to is
 * reached, at the address of its record. Logs carry ids, codes and times only.
 */
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import {
  CloseCodes,
  ErrorCodes,
  GATEWAY_ROAD,
  GATEWAY_TOKEN_HEADER,
  type LinkedComputers,
} from "@agent-hub/contract";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import type { Machines } from "../../domain/machines.ts";
import { ROAD_ROUTE } from "../access.ts";
import type { RegisteredSocket } from "../auth/state.ts";
import { ApiError } from "../errors.ts";
import { requireAllowedOrigin } from "../host-guard.ts";
import { admitToken, requireToken } from "../request-auth.ts";
import type { ApiContext } from "../server.ts";
import { refusalOf } from "../upload-routes.ts";
import { busy, refusedRoad, tooLarge, unknownComputer } from "./errors.ts";
import { answerHeaders, requestHeaders } from "./headers.ts";
import { carry, openRequest } from "./http.ts";
import { type Road, roadOf } from "./road.ts";
import { bridge, type Dialled, dial } from "./socket.ts";

export interface GatewayPort {
  ownCoreId: string | null;
  links: Machines["links"];
  onUnlinked: Machines["onUnlinked"];
}

export type GatewayTimings = { -readonly [K in keyof typeof GATEWAY_ROAD.limits]: number };

type Kind = "requests" | "sockets";

/** One thing being carried, as long as it is open. */
interface Relay {
  deviceId: string;
  coreId: string;
  startedAt: number;
  /** Set once the gateway itself ended it. */
  closed: { code: number; reason: string } | null;
  /** Gone from the books; once only. */
  release(): void;
  /** Ends the carrying: the gateway's own decision. */
  cut: (code: number, reason: string) => void;
}

/** A socket between its dial and the caller's upgrade. */
interface Waiting {
  relay: Relay;
  dialled: Dialled;
  timer: NodeJS.Timeout;
}

const UPGRADE_WAIT_MS = 5000;

export function registerGateway(app: FastifyInstance, ctx: ApiContext): void {
  const port = ctx.gateway;
  if (!port) return;
  const { auth, log } = ctx;
  const limits: GatewayTimings = { ...GATEWAY_ROAD.limits, ...ctx.gatewayLimits };
  const open = new Map<string, Record<Kind, number>>();
  const relays = new Set<Relay>();
  const waiting = new WeakMap<FastifyRequest, Waiting>();

  app.get("/api/v1/links", { onRequest: requireToken(ctx) }, async (): Promise<LinkedComputers> => {
    return { items: port.links().map(({ coreId, label, link }) => ({ coreId, label, link })) };
  });

  const stopWatching = port.onUnlinked((coreId) => {
    for (const relay of [...relays]) {
      if (relay.coreId === coreId) relay.cut(1001, "computer unlinked");
    }
  });
  app.addHook("onClose", async () => stopWatching());

  const tokensOf = (request: FastifyRequest): string[] =>
    String(request.headers[GATEWAY_TOKEN_HEADER] ?? "")
      .split(",")
      .map((token) => token.trim())
      .filter((token) => token !== "");

  /** Who is asking; refusals say they are the gateway's. Returns when the token ends. */
  const admit = (request: FastifyRequest): number => {
    try {
      const [token] = tokensOf(request);
      if (token === undefined) {
        throw new ApiError(401, ErrorCodes.unauthenticated, "A gateway token is required.");
      }
      return admitToken(ctx, request, token);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const details = { ...error.details, at: "gateway", coreId: port.ownCoreId };
      throw new ApiError(error.statusCode, error.code, error.message, details);
    }
  };

  /** Where this request goes, and what of the gate header goes with it. */
  const plan = (request: FastifyRequest) => {
    const road: Road | null = roadOf(request.raw.url ?? "", port.ownCoreId);
    if (!road) throw refusedRoad();
    const [coreId = ""] = road.steps;
    const machine = port.links().find((item) => item.coreId === coreId);
    if (!machine) throw unknownComputer();
    const rest = road.steps.length > 1 ? tokensOf(request).slice(1) : [];
    return {
      coreId,
      origin: machine.origin,
      host: new URL(machine.origin).host,
      path: `${road.path}${road.query}`,
      gate: rest.length > 0 ? rest.join(", ") : null,
    };
  };

  /**
   * Checks the caller once more and books the carrying, in one synchronous step, so a
   * revocation or a removal either refuses it here or finds it.
   */
  const book = (request: FastifyRequest, coreId: string, kind: Kind) => {
    const expiresAt = admit(request);
    const deviceId = request.deviceId ?? "";
    const counts = open.get(deviceId) ?? { requests: 0, sockets: 0 };
    const max = kind === "requests" ? limits.maxOpenRequests : limits.maxOpenSockets;
    if (counts[kind] >= max) throw busy();
    counts[kind] += 1;
    open.set(deviceId, counts);
    let released = false;
    const relay: Relay = {
      deviceId,
      coreId,
      startedAt: auth.now(),
      closed: null,
      cut: () => {},
      release() {
        if (released) return;
        released = true;
        counts[kind] -= 1;
        if (counts.requests + counts.sockets === 0) open.delete(deviceId);
        relays.delete(relay);
        auth.relays.remove(registered);
      },
    };
    const registered: RegisteredSocket = {
      deviceId,
      host: request.effectiveHost,
      close: (code, reason) => relay.cut(code, reason),
    };
    relays.add(relay);
    auth.relays.add(registered);
    return { relay, expiresAt };
  };

  const note = (event: string, relay: Relay, code?: number | string) =>
    log.info(event, {
      deviceId: relay.deviceId,
      coreId: relay.coreId,
      ...(code === undefined ? {} : { code }),
      ms: auth.now() - relay.startedAt,
    });

  /** Plain HTTP: the answer is the far computer's, as a stream. */
  const relayRequest = async (request: FastifyRequest, reply: FastifyReply) => {
    const to = plan(request);
    if (Number(request.headers["content-length"] ?? 0) > limits.maxBodyBytes) throw tooLarge();
    const { relay } = book(request, to.coreId, "requests");
    let up: ReturnType<typeof openRequest>;
    try {
      const headers = requestHeaders(request.headers, { host: to.host, gate: to.gate });
      up = openRequest(to, request.method, headers);
    } catch {
      // Node refused to write the address or a header.
      relay.release();
      throw refusedRoad();
    }
    relay.cut = (code, reason) => {
      note("gateway_request_cut", relay, code);
      relay.closed = { code, reason };
      relay.release();
      up.destroy();
      reply.raw.destroy();
    };
    // The caller left, or the answer is through.
    reply.raw.once("close", () => {
      relay.release();
      up.destroy();
    });
    let answer: IncomingMessage;
    try {
      answer = await carry(up, request.raw, limits);
    } catch (error) {
      relay.release();
      if (relay.closed) return reply.hijack();
      if (error instanceof ApiError) note("gateway_failed", relay, error.code);
      throw error;
    }
    // It answered before it had the whole body: the rest is read and thrown away.
    if (!request.raw.complete) {
      request.raw.unpipe();
      request.raw.resume();
    }
    answer.on("error", () => {});
    return reply
      .code(answer.statusCode ?? 502)
      .headers(answerHeaders(answer.headers))
      .send(answer);
  };

  /** Before the upgrade, so that a refusal of either hub is still an ordinary HTTP answer. */
  const relaySocket = async (request: FastifyRequest, reply: FastifyReply) => {
    const to = plan(request);
    const { relay, expiresAt } = book(request, to.coreId, "sockets");
    const gone = new AbortController();
    relay.cut = (code, reason) => {
      relay.closed = { code, reason };
      gone.abort();
    };
    const raw = request.raw.socket;
    raw.once("close", () => {
      relay.release();
      gone.abort();
    });
    try {
      const headers = requestHeaders(request.headers, {
        host: to.host,
        gate: to.gate,
        socket: true,
      });
      const url = `${to.origin.replace(/^http/, "ws")}${to.path}`;
      const result = await dial(url, headers, limits, gone.signal);
      if ("refusal" in result) {
        const { refusal } = result;
        relay.release();
        refusal.on("error", () => {});
        return reply
          .code(refusal.statusCode ?? 502)
          .headers(answerHeaders(refusal.headers))
          .send(refusal);
      }
      const { dialled } = result;
      // The upgrade may still be refused by the server itself: the far socket is not left open.
      const timer = setTimeout(() => {
        relay.release();
        dialled.socket.terminate();
      }, UPGRADE_WAIT_MS);
      timer.unref();
      const expiry = setTimeout(
        () => relay.cut(CloseCodes.unauthenticated, "token expired"),
        Math.max(0, expiresAt - auth.now()),
      );
      expiry.unref();
      raw.once("close", () => clearTimeout(expiry));
      relay.cut = (code, reason) => {
        relay.closed = { code, reason };
        clearTimeout(timer);
        relay.release();
        dialled.socket.terminate();
      };
      waiting.set(request, { relay, dialled, timer });
    } catch (error) {
      relay.release();
      if (error instanceof ApiError && !relay.closed) note("gateway_failed", relay, error.code);
      throw error;
    }
  };

  const serveSocket = (caller: WebSocket, request: FastifyRequest) => {
    const pending = waiting.get(request);
    if (!pending) return caller.terminate();
    const { relay, dialled, timer } = pending;
    clearTimeout(timer);
    if (relay.closed) {
      return caller.close(relay.closed.code, `gateway: ${relay.closed.reason}`);
    }
    note("gateway_socket_open", relay);
    const carried = bridge(caller, dialled, limits, (code) => {
      relay.release();
      note("gateway_socket_closed", relay, code);
    });
    relay.cut = (code, reason) => carried.shut(code, `gateway: ${reason}`);
  };

  app.register(async (scope) => {
    // The bodies are the far computer's: nothing here parses or buffers them.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", (_request, payload, done) => done(null, payload));
    // A refusal of the gateway leaves the body unread: it goes out before the connection ends.
    scope.addHook("onSend", async (request, reply, payload) => {
      const { raw } = request;
      if (typeof payload !== "string" || reply.statusCode < 400) return payload;
      if (raw.complete || raw.destroyed) return payload;
      reply.header("connection", "close").header("content-length", Buffer.byteLength(payload));
      return Readable.from(refusalOf(raw, payload), { objectMode: false });
    });
    // Before anything of the body is read; booked again, and checked again, when it is carried.
    scope.addHook("onRequest", async (request) => void admit(request));

    scope.route({
      method: ["POST", "PUT", "PATCH", "DELETE"],
      url: ROAD_ROUTE,
      handler: relayRequest,
    });
    scope.route({
      method: "GET",
      url: ROAD_ROUTE,
      preValidation: [
        requireAllowedOrigin(),
        async (request, reply) => {
          if (request.ws) return relaySocket(request, reply);
        },
      ],
      handler: relayRequest,
      wsHandler: (socket, request) => serveSocket(socket as unknown as WebSocket, request),
    });
  });
}
