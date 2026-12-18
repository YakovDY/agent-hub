/**
 * Listening sockets of the core without `lsof` (FB-82 X10, R46). macOS keeps `lsof` (it names
 * every listener of the pid, which a connect probe cannot). Linux reads `/proc` (the pid's
 * sockets in `/proc/<pid>/fd`, matched by inode to the LISTEN rows of `/proc/net/tcp{,6}`);
 * Windows reads `netstat -ano`, whose columns are the same in every language (only the state
 * word is translated, so a listener is a row whose foreign port is 0). When neither can be read,
 * `connectProbe` asks the two ports the hub is known to use on every non-loopback address; that
 * is a partial proof and is reported as one.
 */
import { readdir, readFile, readlink } from "node:fs/promises";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";

export interface Listener {
  addr: string;
  port: number;
  loopback: boolean;
}

export type ListenerRead = { ok: true; listeners: Listener[] } | { ok: false; why: string };

/** 127.0.0.0/8, `::1`, `localhost` and the IPv4-mapped forms of 127.x, bracketed or not. */
export function isLoopbackAddr(addr: string): boolean {
  const bare = addr.replace(/^\[|\]$/g, "").toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(bare)?.[1] ?? bare;
  return mapped.startsWith("127.") || bare === "::1" || bare === "localhost";
}

function listener(addr: string, port: number): Listener {
  return { addr, port, loopback: isLoopbackAddr(addr) };
}

// ---- Windows: netstat -ano ------------------------------------------------------------------

/**
 * Rows of `netstat -ano` for `pid`. Sample (from knowledge, not recorded on a PC):
 *
 *   TCP    0.0.0.0:47800          0.0.0.0:0              LISTENING       4321
 *   TCP    [::1]:47801            [::]:0                 LISTENING       4321
 *   TCP    127.0.0.1:50321        127.0.0.1:47800        ESTABLISHED     4321
 *   UDP    0.0.0.0:123            *:*                                    1234
 *
 * The state word is localised (`LISTENING`, `ПРОСЛУХУВАННЯ`), so a row is a listener when its
 * foreign address ends in `:0`.
 */
export function parseNetstat(text: string, pid: number): ListenerRead {
  const listeners: Listener[] = [];
  let rows = 0;
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 4 || parts[0]?.toUpperCase() !== "TCP") continue;
    const local = /^(.+):(\d{1,5})$/.exec(parts[1] ?? "");
    const foreign = /^(.+):(\d{1,5}|\*)$/.exec(parts[2] ?? "");
    if (!local?.[1] || !local[2] || !foreign) {
      return { ok: false, why: "a netstat row has no addr:port" };
    }
    rows += 1;
    if (foreign[2] !== "0" || Number(parts[parts.length - 1]) !== pid) continue;
    listeners.push(listener(local[1], Number(local[2])));
  }
  if (rows === 0) return { ok: false, why: "netstat printed no TCP rows" };
  return { ok: true, listeners };
}

// ---- Linux: /proc ---------------------------------------------------------------------------

/** `0100007F` -> `127.0.0.1` (the kernel prints the address as a host-order word). */
function hexIpv4(hex: string): string {
  const bytes = hex.match(/../g) ?? [];
  return bytes
    .reverse()
    .map((byte) => Number.parseInt(byte, 16))
    .join(".");
}

/** Four host-order words: `00000000000000000000000001000000` -> `::1`. */
function hexIpv6(hex: string): string {
  const bytes: number[] = [];
  for (let word = 0; word < 4; word += 1) {
    const pairs = (hex.slice(word * 8, word * 8 + 8).match(/../g) ?? []).reverse();
    for (const pair of pairs) bytes.push(Number.parseInt(pair, 16));
  }
  if (bytes.every((byte) => byte === 0)) return "[::]";
  if (bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1) return "[::1]";
  if (bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return `[::ffff:${bytes.slice(12).join(".")}]`;
  }
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2)
    groups.push((((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0)).toString(16));
  return `[${groups.join(":")}]`;
}

/**
 * LISTEN rows (state `0A`) of `/proc/net/tcp` or `tcp6`, with their socket inode. Sample (a real
 * kernel format):
 *
 *   sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
 *    0: 0100007F:B8D8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 41234 1 ...
 */
export function parseProcNetTcp(
  text: string,
  v6: boolean,
): { listeners: Array<Listener & { inode: string }>; bad: boolean } {
  const out: Array<Listener & { inode: string }> = [];
  let bad = false;
  for (const line of text.split("\n").slice(1)) {
    if (line.trim().length === 0) continue;
    const parts = line.trim().split(/\s+/);
    if (parts.length < 10) {
      bad = true;
      continue;
    }
    const match = /^([0-9A-Fa-f]+):([0-9A-Fa-f]{4})$/.exec(parts[1] ?? "");
    const wanted = v6 ? 32 : 8;
    if (!match?.[1] || !match[2] || match[1].length !== wanted) {
      bad = true;
      continue;
    }
    if (parts[3] !== "0A") continue;
    const addr = v6 ? hexIpv6(match[1]) : hexIpv4(match[1]);
    out.push({ ...listener(addr, Number.parseInt(match[2], 16)), inode: parts[9] ?? "" });
  }
  return { listeners: out, bad };
}

export interface ProcIo {
  readText(path: string): Promise<string>;
  readDir(path: string): Promise<string[]>;
  readLink(path: string): Promise<string>;
}

export const realProcIo: ProcIo = {
  readText: (path) => readFile(path, "utf8"),
  readDir: (path) => readdir(path),
  readLink: (path) => readlink(path),
};

/** The LISTEN sockets the pid owns: its `socket:[inode]` fds against the kernel's tables. */
export async function readProcListeners(
  pid: number,
  io: ProcIo = realProcIo,
): Promise<ListenerRead> {
  try {
    const inodes = new Set<string>();
    for (const fd of await io.readDir(`/proc/${pid}/fd`)) {
      try {
        const target = await io.readLink(`/proc/${pid}/fd/${fd}`);
        const inode = /^socket:\[(\d+)\]$/.exec(target)?.[1];
        if (inode !== undefined) inodes.add(inode);
      } catch (error) {
        // An fd that closed meanwhile is fine; anything else (EACCES) means the list is partial.
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ESRCH") throw error;
      }
    }
    const listeners: Listener[] = [];
    let tables = 0;
    for (const [file, v6] of [
      ["/proc/net/tcp", false],
      ["/proc/net/tcp6", true],
    ] as const) {
      let text: string;
      try {
        text = await io.readText(file);
      } catch (error) {
        // No IPv6 stack: tcp6 is absent. tcp is required.
        if (v6 && (error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      tables += 1;
      const parsed = parseProcNetTcp(text, v6);
      if (parsed.bad) return { ok: false, why: `${file} has an unknown row format` };
      for (const row of parsed.listeners) {
        if (inodes.has(row.inode))
          listeners.push({ addr: row.addr, port: row.port, loopback: row.loopback });
      }
    }
    if (tables === 0) return { ok: false, why: "/proc/net/tcp is missing" };
    return { ok: true, listeners };
  } catch (error) {
    return {
      ok: false,
      why: `/proc cannot be read (${String((error as NodeJS.ErrnoException).code ?? "error")})`,
    };
  }
}

// ---- the fallback: connect to the known ports -----------------------------------------------

export type ConnectResult = "open" | "closed" | "unknown";

export interface ConnectIo {
  /** Non-loopback addresses of this machine (link-local IPv6 left out: it needs a zone). */
  addresses(): string[];
  connect(host: string, port: number): Promise<ConnectResult>;
}

export const realConnectIo: ConnectIo = {
  addresses() {
    const out: string[] = [];
    for (const list of Object.values(networkInterfaces())) {
      for (const info of list ?? []) {
        if (info.internal || info.address.toLowerCase().startsWith("fe80:")) continue;
        out.push(info.address);
      }
    }
    return out;
  },
  connect(host, port) {
    return new Promise((done) => {
      const socket = connect({ host, port, timeout: 1500 });
      socket.once("connect", () => {
        socket.destroy();
        done("open");
      });
      socket.once("timeout", () => {
        socket.destroy();
        done("unknown");
      });
      socket.once("error", (error: NodeJS.ErrnoException) => {
        socket.destroy();
        done(error.code === "ECONNREFUSED" ? "closed" : "unknown");
      });
    });
  },
};

export interface ProbeOutcome {
  /** `addr:port` of every answer on a non-loopback address. */
  open: string[];
  /** Addresses probed; zero means the machine has none besides loopback. */
  probed: number;
  /** Probes that were refused (the port is closed there). */
  refused: number;
  /** Probes that neither connected nor were refused (a firewall may drop them). */
  unknown: number;
}

export async function connectProbe(
  ports: readonly number[],
  io: ConnectIo = realConnectIo,
): Promise<ProbeOutcome> {
  const addresses = io.addresses();
  const out: ProbeOutcome = { open: [], probed: addresses.length, refused: 0, unknown: 0 };
  const tasks: Promise<void>[] = [];
  for (const address of addresses) {
    for (const port of new Set(ports)) {
      if (port <= 0) continue;
      tasks.push(
        io.connect(address, port).then((result) => {
          if (result === "open")
            out.open.push(address.includes(":") ? `[${address}]:${port}` : `${address}:${port}`);
          else if (result === "unknown") out.unknown += 1;
          else out.refused += 1;
        }),
      );
    }
  }
  await Promise.all(tasks);
  out.open.sort();
  return out;
}
