/**
 * The API on `[::1]` too, on the same port as on `127.0.0.1`: the hub's address is
 * `http://localhost:<port>`, and `localhost` also stands for `::1`, so while the core runs
 * nobody else can answer there. The connections are handed to the API's own HTTP server: one set
 * of routes, hooks and upgrades. A host that cannot give the address does not stop the hub.
 */
import type { Server } from "node:http";
import { createServer } from "node:net";

export interface Loopback6 {
  /** `taken`: another program listens there. `unavailable`: IPv6 is off, or the OS refused. */
  state: "on" | "taken" | "unavailable";
  /** The listen error's code, when there is no listener. */
  code?: string;
  /** Stops accepting; the connections belong to the API server and close with it. */
  close(): void;
}

export function listenLoopback6(api: Server, port: number): Promise<Loopback6> {
  // The socket options an HTTP server sets on its own connections.
  const server = createServer({ allowHalfOpen: true, noDelay: true }, (socket) => {
    api.emit("connection", socket);
  });
  return new Promise((resolve) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      resolve({
        state: error.code === "EADDRINUSE" ? "taken" : "unavailable",
        code: error.code ?? "unknown",
        close: () => {},
      });
    });
    server.listen({ port, host: "::1", ipv6Only: true }, () => {
      server.on("error", () => {});
      resolve({ state: "on", close: () => void server.close() });
    });
  });
}
