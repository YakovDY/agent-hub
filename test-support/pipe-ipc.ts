/**
 * A win32 `Ipc` for tests on any OS (FB-82 X8). On a real win32 it uses real named pipes. Elsewhere
 * `dial` maps a pipe name to a short Unix socket path in `dir`, so the whole handshake, the
 * `admin.endpoint` file and every win32 branch run over Unix sockets.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createIpc, type Ipc, type IpcDeps } from "../packages/platform/src/ipc.ts";

export function pipeIpc(dir: string, deps: Omit<IpcDeps, "platform" | "dial"> = {}): Ipc {
  if (process.platform === "win32") return createIpc({ platform: "win32", ...deps });
  return createIpc({
    platform: "win32",
    dial: (address) =>
      join(dir, `${createHash("sha256").update(address).digest("hex").slice(0, 12)}.sock`),
    ...deps,
  });
}
