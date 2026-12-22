import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { listenLoopback6 } from "./loopback6.ts";

const hasIpv6 = Object.values(networkInterfaces())
  .flat()
  .some((entry) => entry?.address === "::1");

function get(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const sent = request({ host: "::1", port, path: "/", agent: false }, (response) => {
      let body = "";
      response.on("data", (chunk) => {
        body += String(chunk);
      });
      response.on("end", () => resolve(body));
    });
    sent.on("error", reject);
    sent.end();
  });
}

describe.skipIf(!hasIpv6)("the API on [::1]", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  async function api(): Promise<{ server: Server; port: number }> {
    const server = createServer((incoming, response) =>
      response.end(`api ${incoming.socket.remoteAddress}`),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    return { server, port: (server.address() as AddressInfo).port };
  }

  it("answers with the API's own server, and stops", async () => {
    const { server, port } = await api();
    const six = await listenLoopback6(server, port);
    expect(six.state).toBe("on");
    expect(await get(port)).toBe("api ::1");
    six.close();
    await expect(get(port)).rejects.toMatchObject({ code: "ECONNREFUSED" });
  });

  it("says that another program has the address", async () => {
    const { server, port } = await api();
    const other = createServer();
    await new Promise<void>((resolve) => other.listen({ port, host: "::1" }, resolve));
    servers.push(other);
    expect(await listenLoopback6(server, port)).toMatchObject({ state: "taken" });
  });
});
