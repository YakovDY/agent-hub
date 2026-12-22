/**
 * Answering a request whose body is still arriving. A connection closed with bytes unread is
 * reset, and a reset takes the answer from a client (or a proxy on the way) that has not read
 * it yet: it then sees a broken upload instead of the refusal. So the whole answer goes out
 * first, the rest of the body is thrown away within limits, and only then the connection ends.
 */
import type { IncomingMessage } from "node:http";

/** More than the buffers of a fast line hold when the answer goes out. */
export const LINGER_BYTES = 32 * 1024 * 1024;
export const LINGER_MS = 5000;

export interface LingerOptions {
  bytes?: number;
  ms?: number;
  timers?: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };
}

/** Throws the rest of a body away; settles at its end, when the client leaves or at a limit. */
export function discardBody(request: IncomingMessage, options: LingerOptions = {}): Promise<void> {
  const {
    bytes = LINGER_BYTES,
    ms = LINGER_MS,
    timers = { setTimeout, clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout) },
  } = options;
  return new Promise((resolve) => {
    if (request.destroyed || request.readableEnded) {
      resolve();
      return;
    }
    let left = bytes;
    const stop = () => {
      timers.clearTimeout(timer);
      request.off("readable", read).off("end", stop).off("close", stop);
      resolve();
    };
    // `readable`, not `data`: a handler that stopped in the middle may still listen that way.
    const read = () => {
      for (let piece = request.read(); piece !== null; piece = request.read()) {
        left -= piece.length;
        if (left < 0) {
          stop();
          return;
        }
      }
    };
    const timer = timers.setTimeout(stop, ms);
    request.on("error", () => {});
    request.on("readable", read).once("end", stop).once("close", stop);
  });
}
