/**
 * Where the admin app listens (FB-82 X8). POSIX: the Unix socket `admin.sock`, mode 0600, by
 * Fastify's own listen, exactly as before (no token, no `admin.endpoint`). win32: a named pipe
 * with a random name and a fresh token per start, behind the mutual handshake of
 * `@agent-hub/platform/ipc`; only an authenticated socket reaches the admin app (every route,
 * `shutdown` included), and the pipe's name and token go to `admin.endpoint` beside
 * `admin.sock`'s path, written after the pipe listens.
 */
import { randomBytes } from "node:crypto";
import { lstatSync, rmSync } from "node:fs";
import type { Server, Socket } from "node:net";
import { fileGuard } from "@agent-hub/platform/fs";
import { ipc as defaultIpc, type Ipc } from "@agent-hub/platform/ipc";
import type { FastifyInstance } from "fastify";

export interface AdminListener {
  /** Removes the socket file (POSIX) or the endpoint file while it names our pipe (win32). Never throws. */
  removeFile(): void;
  /** Stops listening, ends what is left and closes the admin app. */
  close(): Promise<void>;
}

export interface AdminListenOptions {
  ipc?: Ipc;
  /** Refused pre-handshake connections (reasons only). */
  onRefused?: (reason: string) => void;
}

export async function listenAdmin(
  admin: FastifyInstance,
  adminSock: string,
  options: AdminListenOptions = {},
): Promise<AdminListener> {
  const ipc = options.ipc ?? defaultIpc;
  if (!ipc.pipes) {
    // The lock check and the exclusive hook port already passed, so a file left at the path is
    // stale: unlink it, listen, then restrict the socket to the user.
    try {
      if (lstatSync(adminSock).isSocket()) rmSync(adminSock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await admin.listen({ path: adminSock });
    fileGuard.secureFileSync(adminSock);
    return {
      removeFile: () => ipc.cleanup(adminSock),
      close: () => admin.close(),
    };
  }

  const address = ipc.newPipeName("admin");
  const token = randomBytes(32).toString("hex");
  await admin.ready();
  const open = new Set<Socket>();
  const guarded: Server = ipc.createServer({
    address,
    token,
    onConnection: (socket) => {
      open.add(socket);
      socket.once("close", () => open.delete(socket));
      admin.server.emit("connection", socket);
    },
    ...(options.onRefused ? { onRefused: options.onRefused } : {}),
  });
  const closeGuarded = (): Promise<void> => {
    for (const socket of open) socket.destroy();
    return new Promise((resolve) => guarded.close(() => resolve()));
  };
  try {
    await ipc.listen(guarded, address);
    ipc.publish(adminSock, { address, token });
  } catch (error) {
    await closeGuarded().catch(() => undefined);
    throw error;
  }
  return {
    removeFile: () => ipc.unpublish(adminSock, address),
    close: async () => {
      await closeGuarded();
      await admin.close();
    },
  };
}
