/**
 * The plugin's files in its private folder (`welcome.dataDir`, FB-94). Claude's is the hub's home
 * itself (`agentHub.dataDir`), so these are the names installed hook shims, running session hosts
 * and an older release look for.
 */
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function dataPaths(dataDir: string) {
  return {
    home: dataDir,
    hookUrl: join(dataDir, "hook.url"),
    hookToken: join(dataDir, "hook.token"),
    hostToken: join(dataDir, "host.token"),
    /** Session-host sockets; the core makes the folder. */
    hosts: join(dataDir, "hosts"),
    logs: join(dataDir, "logs"),
  };
}

/** `hook.url`, written atomically on every start (the shim reads it per hook). */
export function writeHookUrl(path: string, address: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${address}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}
