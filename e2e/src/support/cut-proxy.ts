/**
 * FB-83 R5: a TCP proxy between two cores on loopback, to lose what a tunnel can lose: the
 * answer after the request arrived, the request itself, or the whole connection for a while.
 * It rewrites the `Host` and `Origin` port, or the other core's host guard would refuse it.
 */
import { createConnection, createServer, type Server, type Socket } from "node:net";

/**
 * What happens to the next request holding `match`. `answer`: it arrives, its answer is lost.
 * `request`: it never arrives. `hold`: it arrives, its answer never comes and the connection
 * stays. `away`: the proxy then refuses every connection until `restore()`.
 */
export interface Cut {
  match: string;
  lose: "answer" | "request" | "hold";
  away?: boolean;
}

export interface CutProxy {
  origin: string;
  cut(next: Cut): void;
  /** How many cuts happened. */
  cuts(): number;
  restore(): void;
  close(): Promise<void>;
}

export async function startCutProxy(targetPort: number): Promise<CutProxy> {
  const sockets = new Set<Socket>();
  let armed: Cut | null = null;
  let away = false;
  let done = 0;
  let port = 0;
  const dropAll = () => {
    for (const socket of sockets) socket.destroy();
  };
  const server: Server = createServer((client) => {
    if (away) {
      client.destroy();
      return;
    }
    const target = createConnection({ port: targetPort, host: "127.0.0.1" });
    let losing: Cut | null = null;
    for (const socket of [client, target]) {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => {
        sockets.delete(socket);
        client.destroy();
        target.destroy();
      });
    }
    const cutNow = (cut: Cut) => {
      done += 1;
      away = cut.away === true;
      client.destroy();
      target.destroy();
      if (away) dropAll();
    };
    client.on("data", (chunk: Buffer) => {
      // Latin-1 keeps every byte; socket frames from a client are masked and hold no name.
      const text = chunk
        .toString("latin1")
        .replaceAll(`127.0.0.1:${port}`, `127.0.0.1:${targetPort}`);
      if (armed !== null && text.includes(armed.match)) {
        const cut = armed;
        armed = null;
        if (cut.lose === "request") {
          cutNow(cut);
          return;
        }
        losing = cut;
      }
      target.write(Buffer.from(text, "latin1"));
    });
    target.on("data", (chunk: Buffer) => {
      if (losing === null) client.write(chunk);
      else if (losing.lose === "answer") cutNow(losing);
      // `hold`: kept from the client for good.
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as { port: number }).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    cut: (next) => {
      armed = next;
    },
    cuts: () => done,
    restore: () => {
      away = false;
    },
    async close() {
      dropAll();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
