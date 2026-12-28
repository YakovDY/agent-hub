/**
 * FB-116: one HTTP request carried to the next computer. Both bodies are streams with their
 * backpressure; nothing is kept.
 */
import {
  type ClientRequest,
  request as httpRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { Transform } from "node:stream";
import { isRedirect, redirected, timedOut, tooLarge, unreachable } from "./errors.ts";

export interface Target {
  /** The computer's origin from its record here, never from a request. */
  origin: string;
  /** Path and query there. */
  path: string;
}

export interface Timeouts {
  connectTimeoutMs: number;
  answerTimeoutMs: number;
}

/** A request to the next computer, not yet ended. */
export function openRequest(
  target: Target,
  method: string,
  headers: OutgoingHttpHeaders,
): ClientRequest {
  const url = new URL(target.origin);
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return send({
    hostname: url.hostname.replace(/^\[|\]$/g, ""),
    port: url.port,
    path: target.path,
    method,
    headers,
    // A connection of its own: a kept one may be dead, and a body cannot be sent twice.
    agent: false,
  });
}

/** Fails a body without a declared length once it passes `limit`. */
function capped(limit: number, over: () => void): Transform {
  let total = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      total += chunk.length;
      if (total <= limit) return done(null, chunk);
      over();
      done();
    },
  });
}

/**
 * Sends the caller's request and resolves with the computer's answer, whatever its status but a
 * redirect. `up` is the request opened for it; destroying it ends both directions.
 */
export function carry(
  up: ClientRequest,
  body: IncomingMessage,
  limits: Timeouts & { maxBodyBytes: number },
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | null = null;
    let settled = false;
    const wait = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => fail(timedOut()), ms);
    };
    const settle = () => {
      settled = true;
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const fail = (error: Error) => {
      if (settled) return;
      settle();
      body.unpipe();
      up.destroy();
      reject(error);
    };

    wait(limits.connectTimeoutMs);
    let connected = false;
    let sent = false;
    // Only once both are true does the other side owe an answer.
    const expect = () => {
      if (connected && sent && !settled) wait(limits.answerTimeoutMs);
    };
    up.once("socket", (socket) => {
      socket.once("protocol" in socket ? "secureConnect" : "connect", () => {
        connected = true;
        // While the body goes, the caller's own request time bounds it.
        if (!settled && timer) clearTimeout(timer);
        expect();
      });
    });
    up.once("finish", () => {
      sent = true;
      expect();
    });
    up.on("error", () => fail(unreachable()));
    up.once("close", () => fail(unreachable()));
    up.once("upgrade", (_response, socket) => {
      socket.destroy();
      fail(unreachable());
    });
    up.once("response", (answer) => {
      if (isRedirect(answer.statusCode ?? 0)) return fail(redirected());
      settle();
      resolve(answer);
    });

    if (body.headers["content-length"] !== undefined) body.pipe(up);
    else if (body.headers["transfer-encoding"] === undefined) up.end();
    else body.pipe(capped(limits.maxBodyBytes, () => fail(tooLarge()))).pipe(up);
  });
}
