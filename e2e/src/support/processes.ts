/** Process checks for held hooks (E03): the shim and its curl of one dev core, by command line. */
import { spawnSync } from "node:child_process";

function pgrep(pattern: string): number[] {
  const result = spawnSync("pgrep", ["-f", pattern], { encoding: "utf8" });
  return result.stdout
    .split("\n")
    .filter((line) => /^\d+$/.test(line))
    .map(Number)
    .filter((pid) => pid !== process.pid);
}

/** PIDs of shims (`sh agent-hub-hook PermissionRequest … <home>`) running against this home. */
export function heldShims(home: string): number[] {
  return pgrep(`agent-hub-hook PermissionRequest .*${home}`);
}

/** PIDs of the held hooks' `curl` for the dev core's hook port. */
export function heldCurls(home: string): number[] {
  return pgrep(`curl .*--unix-socket ${home}/hook\\.sock .*/hook/v1/PermissionRequest`);
}

/** Every `agent-hub-hook` process of this home (any event). */
export function anyShims(home: string): number[] {
  return pgrep(`agent-hub-hook .*${home}`);
}

export function killAll(pids: number[], signal: NodeJS.Signals = "SIGKILL"): void {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
      // gone
    }
  }
}
