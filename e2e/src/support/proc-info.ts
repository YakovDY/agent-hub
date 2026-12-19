/**
 * What the e2e files ask the OS about a running process (FB-82 X11): its working directory, its
 * environment, and which processes sit in a directory. macOS asks `lsof` and `ps eww`; Linux reads
 * `/proc/<pid>/cwd`, `/proc/<pid>/environ` and the `/proc/*` links. Windows comes with its half.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";

/** The process's working directory, or null when it cannot be read. */
export function processCwd(pid: number): string | null {
  if (process.platform === "linux") {
    try {
      return readlinkSync(`/proc/${pid}/cwd`);
    } catch {
      return null;
    }
  }
  try {
    const out = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], {
      encoding: "utf8",
    });
    return (
      out
        .split("\n")
        .find((line) => line.startsWith("n"))
        ?.slice(1) ?? null
    );
  } catch {
    return null;
  }
}

/**
 * The names of the environment variables the process runs with, as `NAME=value` lines (macOS:
 * the `ps eww` command line, which holds the environment after the arguments).
 */
export function processEnvText(pid: number): string {
  if (process.platform === "linux") {
    return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").join("\n");
  }
  return execFileSync("ps", ["eww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });
}

/** Pids of processes whose working directory is `dir`, other than this one. */
export function pidsWithCwd(dir: string): number[] {
  if (process.platform === "linux") {
    const pids: number[] = [];
    for (const name of readdirSync("/proc")) {
      if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
      try {
        if (readlinkSync(`/proc/${name}/cwd`) === dir) pids.push(Number(name));
      } catch {
        // gone, or not ours
      }
    }
    return pids;
  }
  const listed = spawnSync("lsof", ["-d", "cwd", "-Fpn"], { encoding: "utf8" }).stdout ?? "";
  const pids: number[] = [];
  let current = 0;
  for (const line of listed.split("\n")) {
    if (line.startsWith("p")) current = Number(line.slice(1));
    else if (line.startsWith("n") && line.slice(1) === dir && current !== process.pid) {
      pids.push(current);
    }
  }
  return pids;
}
