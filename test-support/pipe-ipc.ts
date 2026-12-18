/**
 * A win32 `Ipc` for tests on any OS (FB-82 X8). On a real win32 it uses real named pipes. Elsewhere
 * `dial` maps a pipe name to a short Unix socket path in `dir`, so the whole handshake, the
 * `admin.endpoint` file and every win32 branch run over Unix sockets.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createIpc, type Ipc, type IpcDeps } from "../packages/platform/src/ipc.ts";

/** Where `pipeIpc(dir)` dials a pipe name: a short Unix socket path in `dir` (win32: the name). */
export function pipeDial(dir: string): (address: string) => string {
  if (process.platform === "win32") return (address) => address;
  return (address) =>
    join(dir, `${createHash("sha256").update(address).digest("hex").slice(0, 12)}.sock`);
}

export function pipeIpc(dir: string, deps: Omit<IpcDeps, "platform" | "dial"> = {}): Ipc {
  if (process.platform === "win32") return createIpc({ platform: "win32", ...deps });
  // A Unix temp path is no Windows path: the access-list tool is a stub that accepts everything.
  const acl = {
    userSid: () => "S-1-5-21-1-2-3-1001",
    apply: () => ({ ok: true }) as const,
    inspect: () => ({ ok: true, protectedDacl: true }) as const,
  };
  return createIpc({
    platform: "win32",
    dial: pipeDial(dir),
    acl,
    ...deps,
  });
}
