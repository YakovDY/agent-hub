/**
 * The continue guard's socket check (AD-42): is a session host listening at
 * `<hostsDir>/<sessionId>.sock`? The core must not import the session host, so this mirrors
 * the host's own probe: `lstat`, then one `connect` destroyed at once (no `hello`, so nothing
 * reaches the agent). An accepted connection is a live host, even one that then refuses us
 * with `error busy` because the core already holds its one connection.
 *
 * FB-82 X8: the check itself lives in `@agent-hub/platform/ipc`. On win32 (pipes) only a peer
 * that proved the host token is `live`; a pipe that answers nothing is `stale`.
 */
import { ipc as defaultIpc, type Ipc } from "@agent-hub/platform/ipc";

export type SocketProbe = "live" | "absent" | "stale";

/** Gives up on a connect that neither succeeds nor fails within this (POSIX: counts as live). */
export const PROBE_TIMEOUT_MS = 1_000;

export function probeHostSocket(
  address: string,
  timeoutMs = PROBE_TIMEOUT_MS,
  ipc: Ipc = defaultIpc,
  token = "",
): Promise<SocketProbe> {
  return ipc.probe(address, token, timeoutMs);
}
