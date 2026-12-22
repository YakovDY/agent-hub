/**
 * FB-83 R6: a refusal sent while the body is still arriving. Node closes such a connection at
 * once, and closing with unread bytes sends a reset: a client that is still writing (a browser,
 * another hub behind `tailscale serve`) then often loses the answer and reads "the transfer
 * broke" instead of "the file is too large". So the write side is closed first, what still
 * comes is thrown away, and the connection ends a moment later (nginx's "lingering close").
 */
import type { IncomingMessage } from "node:http";

export const LINGER_MS = 2000;

/** Call before the answer is written. */
export function lingerClose(request: IncomingMessage, ms = LINGER_MS): void {
  // What Node's server calls after the last byte of an answer with `connection: close`.
  const socket = request.socket as IncomingMessage["socket"] & { destroySoon?: () => void };
  socket.destroySoon = () => {
    socket.end();
    const timer = setTimeout(() => socket.destroy(), ms);
    timer.unref();
    socket.once("close", () => clearTimeout(timer));
    const drain = () => {
      while (request.read() !== null) {
        // thrown away
      }
    };
    request.on("error", () => {});
    request.on("readable", drain);
    drain();
  };
}
