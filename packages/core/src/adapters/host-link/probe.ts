/**
 * The continue guard's socket check (AD-42): is a session host listening at
 * `<hostsDir>/<sessionId>.sock`? The core must not import the session host, so this mirrors
 * its `probeSocket`: `lstat`, then one `connect` destroyed at once (no `hello`, so nothing
 * reaches the agent). An accepted connection is a live host, even one that then refuses us
 * with `error busy` because the core already holds its one connection.
 */
import { lstatSync } from "node:fs";
import { connect } from "node:net";

export type SocketProbe = "live" | "absent" | "stale";

/** Gives up on a connect that neither succeeds nor fails within this (counts as live). */
export const PROBE_TIMEOUT_MS = 1_000;

export function probeHostSocket(path: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<SocketProbe> {
  try {
    lstatSync(path);
  } catch {
    return Promise.resolve("absent");
  }
  return new Promise((resolve) => {
    const socket = connect({ path });
    let settled = false;
    const done = (result: SocketProbe) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    // A connect that hangs means something holds the path: never treat it as free.
    const timer = setTimeout(() => done("live"), timeoutMs);
    socket.once("connect", () => done("live"));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      done(error.code === "ENOENT" ? "absent" : "stale");
    });
  });
}
