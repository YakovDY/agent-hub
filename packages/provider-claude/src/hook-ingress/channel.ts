/**
 * Where the hook scripts reach the hub, and what keeps a script from sending a hook to anybody
 * else.
 *
 * POSIX: a Unix socket `hook.sock` (0600) in the state dir (0700), which only the user can
 * create or open. The TCP hook port stays bound, as the single-instance guard and so that its
 * number stays ours; it reads nothing and answers 404.
 *
 * win32 (no `sh`, the Node script): the TCP port, where the script first asks the hub to prove
 * that it knows the hook token (`GET /hook/v1/hello`) and sends nothing else before that.
 *
 * `hook.url` says which of the two this core is. Neither line is an address that a script of an
 * older version can use, so that script stays silent; a `hook.url` with a bare
 * `http://127.0.0.1:…` address was written by an older core, which the newer script still reaches.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fileGuard } from "@agent-hub/platform/fs";
import { ipc } from "@agent-hub/platform/ipc";
import {
  boundPort,
  buildHookIngress,
  type HookIngressOptions,
  startHookIngress,
} from "./ingress.ts";

export const HOOK_SOCKET_NAME = "hook.sock";

export interface HookChannel {
  /** The bound TCP hook port. */
  port: number;
  /** The line of `hook.url`. */
  address: string;
  close(): Promise<void>;
}

export interface HookChannelOptions extends HookIngressOptions {
  port: number;
  /** The Unix socket the hooks arrive on; null on win32. */
  socketPath: string | null;
}

function listenTcp(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ port, host: "127.0.0.1" }, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

/** Binds the hook channel. A port or a socket that another core holds rejects `EADDRINUSE`. */
export async function startHookChannel(options: HookChannelOptions): Promise<HookChannel> {
  const { socketPath } = options;
  if (socketPath === null) {
    const app = await startHookIngress(options);
    const port = boundPort(app);
    return {
      port,
      address: `proof http://127.0.0.1:${port}/hook/v1`,
      close: () => app.close(),
    };
  }
  const guard = createServer((_request, response) => {
    response.writeHead(404, { connection: "close" }).end();
  });
  await listenTcp(guard, options.port);
  const app = buildHookIngress(options);
  try {
    if ((await ipc.probe(socketPath, "", 1000)) === "live") {
      throw Object.assign(new Error("EADDRINUSE"), { code: "EADDRINUSE" });
    }
    // What a killed core left.
    ipc.removeStale(socketPath);
    await app.listen({ path: socketPath });
    fileGuard.secureFileSync(socketPath);
  } catch (error) {
    await app.close();
    await closeServer(guard);
    throw error;
  }
  const address = guard.address();
  return {
    port: typeof address === "object" && address !== null ? address.port : 0,
    address: `unix:${HOOK_SOCKET_NAME}`,
    close: async () => {
      await app.close();
      await closeServer(guard);
    },
  };
}

/**
 * A `hook.url` with a bare TCP address is an older core's: its scripts sent the token to whoever
 * held that port, so this start takes a new one (every script reads the file at each hook, so
 * sessions that are running go on).
 */
export function retireExposedToken(paths: { hookUrl: string; hookToken: string }): boolean {
  let line: string;
  try {
    line = readFileSync(paths.hookUrl, "utf8");
  } catch {
    return false;
  }
  if (!line.startsWith("http://")) return false;
  rmSync(paths.hookToken, { force: true });
  return true;
}

/** `packages/hook-shim`, from `src/hook-ingress` and from `dist/hook-ingress` alike. */
const SHIM_SOURCES = fileURLToPath(new URL("../../../hook-shim/", import.meta.url));

/**
 * The installed hook script (`<stateDir>/bin/`, what `settings.json` runs) is this version's. An
 * update that changes no settings does not run `install`, so the core replaces the copy itself,
 * atomically; it only replaces what `install` put there. Returns the names it replaced.
 */
export function refreshInstalledShims(stateDir: string, sources: string = SHIM_SOURCES): string[] {
  const replaced: string[] = [];
  for (const name of ["agent-hub-hook", "agent-hub-hook.mjs"]) {
    const target = join(stateDir, "bin", name);
    try {
      if (!lstatSync(target).isFile()) continue;
    } catch {
      continue;
    }
    const wanted = readFileSync(join(sources, name));
    if (wanted.equals(readFileSync(target))) continue;
    const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      writeFileSync(tmp, wanted, { mode: 0o755 });
      chmodSync(tmp, 0o755);
      renameSync(tmp, target);
    } finally {
      rmSync(tmp, { force: true });
    }
    replaced.push(name);
  }
  return replaced;
}
