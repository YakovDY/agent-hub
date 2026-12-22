import { createServer, request, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { lingerClose } from "./linger.ts";

const MB = 1024 * 1024;

/** Sends `size` bytes while it reads the answer, as a browser does. */
function send(port: number, size: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const made = request({
      host: "127.0.0.1",
      port,
      method: "POST",
      agent: false,
      headers: { "content-length": size },
    });
    let answered = false;
    made.on("response", (response) => {
      answered = true;
      response.resume();
      response.on("end", () => {
        resolve(response.statusCode ?? 0);
        made.destroy();
      });
    });
    made.on("error", (error) => {
      if (!answered) reject(error);
    });
    const piece = Buffer.alloc(MB, 7);
    let sent = 0;
    const more = () => {
      while (sent < size && !made.destroyed) {
        sent += piece.length;
        if (!made.write(piece)) {
          made.once("drain", more);
          return;
        }
      }
      made.end();
    };
    more();
  });
}

describe("lingering close", () => {
  let server: Server | null = null;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
  });

  it("lets a client that is still sending read the refusal, every time", async () => {
    server = createServer((incoming, response) => {
      // Read the head of the body, then refuse: what the upload route does for a wrong type.
      incoming.once("readable", () => {
        incoming.read();
        lingerClose(incoming, 500);
        response.writeHead(413, { connection: "close", "content-length": 0 });
        response.end();
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    for (let i = 0; i < 20; i += 1) expect(await send(port, 20 * MB)).toBe(413);
  }, 30_000);
});
