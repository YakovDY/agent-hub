import { createServer, type IncomingMessage, request } from "node:http";
import { afterEach, expect, it } from "vitest";
import { discardBody, type LingerOptions } from "./linger.ts";

const MB = 1024 * 1024;
let server: ReturnType<typeof createServer> | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

/** A server that refuses after the first piece; the client goes on until `sends` of `size` bytes. */
async function refused(size: number, options: LingerOptions, sends = size) {
  let taken = 0;
  let incoming: IncomingMessage | undefined;
  const made = createServer(async (request, response) => {
    incoming = request;
    for await (const piece of request.iterator({ destroyOnReturn: false })) {
      taken += piece.length;
      break;
    }
    response.writeHead(413, { "content-length": 2, connection: "close" }).write("no");
    await discardBody(request, options);
    response.end();
  });
  server = made;
  await new Promise<void>((resolve) => made.listen(0, "127.0.0.1", resolve));
  const { port } = made.address() as { port: number };
  const client = request({ host: "127.0.0.1", port, method: "POST", agent: false });
  client.setHeader("content-length", size);
  const closed = new Promise<void>((resolve) => client.once("close", () => resolve()));
  client.on("error", () => {});
  const answer = new Promise<string>((resolve) => {
    client.once("response", (response) => {
      response.on("error", () => {});
      response.once("data", (piece) => resolve(`${response.statusCode} ${piece}`));
      response.resume();
    });
  });
  let sent = 0;
  const more = () => {
    while (sent < sends && !client.destroyed) {
      sent += MB;
      if (!client.write(Buffer.alloc(MB))) {
        client.once("drain", more);
        return;
      }
    }
  };
  more();
  return { client, answer, closed, sent: () => sent, taken: () => taken, request: () => incoming };
}

it("lets a client that is still sending read the whole refusal", async () => {
  const { client, answer, closed } = await refused(1024 * MB, { bytes: 1024 * MB });
  expect(await answer).toBe("413 no");
  client.destroy();
  await closed;
});

it("takes no more than the limit from a client that does not stop", async () => {
  const { answer, closed, sent } = await refused(1024 * MB, { bytes: 8 * MB });
  expect(await answer).toBe("413 no");
  await closed;
  expect(sent()).toBeLessThan(64 * MB);
});

it("waits no longer than the limit for a client that stalls", async () => {
  const { answer, closed, client } = await refused(4 * MB, { ms: 50 }, MB);
  expect(await answer).toBe("413 no");
  await closed;
  expect(client.destroyed).toBe(true);
});
