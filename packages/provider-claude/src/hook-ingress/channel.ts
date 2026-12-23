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
import { lstatSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fileGuard } from "@agent-hub/platform/fs";
import { ipc } from "@agent-hub/platform/ipc";
import { HOOKS_OFF } from "../setup/hook-form.ts";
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
  /** Set when the hub runs without hooks: why the socket could not be made (an error code). */
  problem?: string;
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

/**
 * Binds the hook channel. A port or a socket that another core holds rejects `EADDRINUSE`. Any
 * other failure of the socket (a path too long for the system, a file system without sockets)
 * does not stop the hub: it runs without hooks, `address` is `HOOKS_OFF`, and `problem` says why. The
 * open TCP port is no way out: nothing there proves to the `sh` script who listens.
 */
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
  const bound = guard.address();
  const port = typeof bound === "object" && bound !== null ? bound.port : 0;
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
    const code = (error as NodeJS.ErrnoException).code ?? "unknown";
    if (code === "EADDRINUSE") {
      await closeServer(guard);
      throw error;
    }
    return { port, address: HOOKS_OFF, problem: code, close: () => closeServer(guard) };
  }
  return {
    port,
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
export const SHIM_SOURCES = fileURLToPath(new URL("../../../hook-shim/", import.meta.url));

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
    // One rename of a synced file, tried again on Windows while a hook or a scanner holds it: a
    // hook that starts meanwhile reads the old script or the new one, never a part.
    fileGuard.writeAtomic(target, wanted, 0o755);
    replaced.push(name);
  }
  return replaced;
}
