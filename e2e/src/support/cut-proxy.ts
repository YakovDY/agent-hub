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
  /** For `answer` and `request`: this many bytes of it still pass before the connection ends. */
  after?: number;
}

export interface CutProxy {
  origin: string;
  cut(next: Cut): void;
  /** How many cuts happened. */
  cuts(): number;
  /** Slows every connection down to this many bytes per second each way; 0: full speed. */
  throttle(bytesPerSecond: number): void;
  /** FB-116: every connection ends now and new ones are refused until `restore()`. */
  drop(): void;
  restore(): void;
  close(): Promise<void>;
}

export async function startCutProxy(targetPort: number): Promise<CutProxy> {
  const sockets = new Set<Socket>();
  let armed: Cut | null = null;
  let away = false;
  let done = 0;
  let port = 0;
  let speed = 0;
  /** Passes a piece on and holds the sender back while the receiver is behind. */
  const forward = (from: Socket, to: Socket, piece: Buffer) => {
    const room = to.write(piece);
    const wait = speed === 0 ? 0 : (piece.length / speed) * 1000;
    if (room && wait === 0) return;
    from.pause();
    const go = () => setTimeout(() => from.resume(), wait);
    if (room) go();
    else to.once("drain", go);
  };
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
    /** Bytes that still pass before a cut in the middle; of the side being lost. */
    let left = 0;
    const counted = (piece: Buffer, from: Socket, to: Socket, cut: Cut) => {
      if (piece.length < left) {
        left -= piece.length;
        forward(from, to, piece);
        return;
      }
      to.write(piece.subarray(0, left), () => cutNow(cut));
      left = 0;
      from.pause();
    };
    for (const socket of [client, target]) {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => {
        sockets.delete(socket);
        // What the other core sent before it closed still goes out.
        if (socket === target) client.destroySoon();
        else target.destroy();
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
        losing = cut;
        left = cut.after ?? 0;
        if (cut.lose === "request" && cut.after === undefined) {
          cutNow(cut);
          return;
        }
      }
      const piece = Buffer.from(text, "latin1");
      if (losing?.lose === "request") counted(piece, client, target, losing);
      else forward(client, target, piece);
    });
    target.on("data", (chunk: Buffer) => {
      if (losing === null || losing.lose === "request") forward(target, client, chunk);
      else if (losing.lose === "answer") {
        if (losing.after === undefined) cutNow(losing);
        else counted(chunk, target, client, losing);
      }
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
    throttle: (bytesPerSecond) => {
      speed = bytesPerSecond;
    },
    drop: () => {
      away = true;
      dropAll();
    },
    restore: () => {
      away = false;
    },
    async close() {
      dropAll();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
