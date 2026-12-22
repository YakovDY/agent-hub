/**
 * TCP addresses a process listens on, for tests and e2e helpers (FB-82 X11).
 *
 * macOS asks `lsof`; Linux reads `/proc`: the socket inodes under `/proc/<pid>/fd`, matched against
 * the LISTEN rows of `/proc/net/tcp` and `/proc/net/tcp6`. Both give `host:port` for IPv4
 * (`127.0.0.1:4000`) and `[::1]:4000` for IPv6 loopback, sorted. Windows is not covered here.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { networkInterfaces } from "node:os";

const LISTEN = "0A";

function socketInodes(pid: number): Set<string> {
  const inodes = new Set<string>();
  for (const fd of readdirSync(`/proc/${pid}/fd`)) {
    try {
      const target = readlinkSync(`/proc/${pid}/fd/${fd}`);
      const match = /^socket:\[(\d+)\]$/.exec(target);
      if (match?.[1]) inodes.add(match[1]);
    } catch {
      // The descriptor closed while we looked.
    }
  }
  return inodes;
}

/** `0100007F:0FA0` (little-endian hex address, port) to `127.0.0.1:4000`; IPv6 rows keep `[hex]`. */
function procAddress(raw: string): string {
  const [host = "", port = "0"] = raw.split(":");
  const portNumber = Number.parseInt(port, 16);
  if (host.length === 8) {
    const bytes = host.match(/../g)?.map((b) => Number.parseInt(b, 16)) ?? [];
    return `${bytes.reverse().join(".")}:${portNumber}`;
  }
  if (host === "00000000000000000000000001000000") return `[::1]:${portNumber}`;
  return `[${host}]:${portNumber}`;
}

function linuxListening(pid: number): string[] {
  const inodes = socketInodes(pid);
  const found: string[] = [];
  for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    for (const line of readFileSync(table, "utf8").split("\n").slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols[3] === LISTEN && cols[9] !== undefined && inodes.has(cols[9])) {
        found.push(procAddress(cols[1] ?? ""));
      }
    }
  }
  return found.sort();
}

function macListening(pid: number): string[] {
  const out = execFileSync("/usr/sbin/lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN"], {
    encoding: "utf8",
  });
  return out
    .split("\n")
    .slice(1)
    .filter(Boolean)
    .map((line) => line.split(/\s+/).at(-2) ?? "")
    .sort();
}

export function listeningAddresses(pid: number): string[] {
  if (process.platform === "linux") return linuxListening(pid);
  if (process.platform === "darwin") return macListening(pid);
  throw new Error(`listeningAddresses: not implemented on ${process.platform}`);
}

/** `[::1]:<port>`, where the core also listens when this machine has IPv6; else nothing. */
export function ipv6Loopback(port: number): string[] {
  const has = Object.values(networkInterfaces())
    .flat()
    .some((entry) => entry?.address === "::1");
  return has ? [`[::1]:${port}`] : [];
}
