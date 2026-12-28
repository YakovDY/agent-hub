/**
 * FB-116: a WebSocket carried to the next computer. Two sockets, frames passed as they come, with
 * a bound on a frame's size and on what waits to be read; a close is told to the other side with
 * the same code and reason.
 */
import type { IncomingMessage, OutgoingHttpHeaders } from "node:http";
import { CloseCodes } from "@agent-hub/contract";
import { WebSocket } from "ws";
import { isRedirect, redirected, timedOut, unreachable } from "./errors.ts";

export interface SocketLimits {
  connectTimeoutMs: number;
  maxFrameBytes: number;
  maxBufferedBytes: number;
}

/** How long a side may take to answer a close before it is cut. */
const CLOSE_WAIT_MS = 1000;

type Frame = [data: Buffer, binary: boolean];

export interface Dialled {
  socket: WebSocket;
  /** Frames that came before the caller's side was there. */
  early: Frame[];
  close: { code: number; reason: Buffer } | null;
}

/** The far socket, or its refusal (an ordinary HTTP answer) to hand back. */
export type Dial = { dialled: Dialled } | { refusal: IncomingMessage };

export function dial(
  url: string,
  headers: OutgoingHttpHeaders,
  limits: SocketLimits,
  abort: AbortSignal,
): Promise<Dial> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, {
      headers,
      maxPayload: limits.maxFrameBytes,
      perMessageDeflate: false,
      followRedirects: false,
    });
    const dialled: Dialled = { socket, early: [], close: null };
    let waiting = 0;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.terminate();
      reject(error);
    };
    const timer = setTimeout(() => fail(timedOut()), limits.connectTimeoutMs);
    abort.addEventListener("abort", () => {
      fail(unreachable());
      socket.terminate();
    });
    // Kept for the whole life of the socket: an unhandled `error` would end the core.
    socket.on("error", () => fail(unreachable()));
    socket.on("message", (data: Buffer, binary: boolean) => {
      if (socket.listenerCount("message") > 1) return;
      waiting += data.length;
      if (waiting > limits.maxBufferedBytes) socket.terminate();
      else dialled.early.push([data, binary]);
    });
    socket.on("close", (code: number, reason: Buffer) => {
      dialled.close = { code, reason };
    });
    socket.once("open", () => {
      settled = true;
      clearTimeout(timer);
      resolve({ dialled });
    });
    socket.once("unexpected-response", (_request: unknown, response: IncomingMessage) => {
      if (isRedirect(response.statusCode ?? 0)) return fail(redirected());
      settled = true;
      clearTimeout(timer);
      resolve({ refusal: response });
    });
  });
}

/** Closes one side as the other was closed. */
function passClose(to: WebSocket, code: number, reason: Buffer | string): void {
  if (to.readyState === WebSocket.CLOSED || to.readyState === WebSocket.CLOSING) return;
  // 1005: closed without a code. 1006 and the other reserved ones can only be imitated by a cut.
  if (code === 1005) to.close();
  else if (code === 1004 || code === 1006 || code === 1015) to.terminate();
  else to.close(code, reason);
  setTimeout(() => to.terminate(), CLOSE_WAIT_MS).unref();
}

export interface Bridge {
  /** Closes both sides for a reason of the gateway's own. */
  shut(code: number, reason: string): void;
}

/** Joins the two; `ended` runs once, with the code the carrying ended with. */
export function bridge(
  caller: WebSocket,
  far: Dialled,
  limits: SocketLimits,
  ended: (code: number) => void,
): Bridge {
  let over = false;
  const end = (code: number): boolean => {
    if (over) return false;
    over = true;
    ended(code);
    return true;
  };
  const shut = (code: number, reason: string) => {
    if (!end(code)) return;
    passClose(caller, code, reason);
    passClose(far.socket, code, reason);
  };
  const pass = (to: WebSocket, data: Buffer, binary: boolean) => {
    if (over || to.readyState !== WebSocket.OPEN) return;
    if (to.bufferedAmount > limits.maxBufferedBytes) {
      shut(CloseCodes.slowConsumer, "gateway: slow consumer");
    } else to.send(data, { binary });
  };
  const tie = (from: WebSocket, to: WebSocket) => {
    from.on("message", (data: Buffer, binary: boolean) => pass(to, data, binary));
    from.on("close", (code: number, reason: Buffer) => {
      if (end(code)) passClose(to, code, reason);
    });
    from.on("error", (error: Error & { code?: string }) => {
      if (error.code === "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH") {
        shut(1009, "gateway: frame too large");
      }
    });
  };
  tie(caller, far.socket);
  tie(far.socket, caller);
  // What arrived while the caller's side was being set up, in order, then a close that came too.
  for (const [data, binary] of far.early.splice(0)) pass(caller, data, binary);
  if (far.close && end(far.close.code)) passClose(caller, far.close.code, far.close.reason);
  return { shut };
}
