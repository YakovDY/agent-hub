/** FB-105: the terminal's proxy takes HTTPS only; the hub's own addresses never go through it. */
import { createServer, request } from "node:http";
import { describe, expect, it } from "vitest";
import { proxyEnv, useTerminalProxy } from "../src/install/proxy.ts";

describe("the terminal's proxy", () => {
  it("is named by HTTPS_PROXY only, and always leaves out this computer", () => {
    expect(proxyEnv({ HTTP_PROXY: "http://p:1" })).toBeNull();
    expect(proxyEnv({ HTTPS_PROXY: "http://p:1", NO_PROXY: "corp.example" })).toMatchObject({
      https_proxy: "http://p:1",
      no_proxy: "corp.example,localhost,127.0.0.1,::1",
    });
  });

  it("does not take a local request", async () => {
    const server = createServer((_, response) => response.end("own"));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const restore = useTerminalProxy({ HTTPS_PROXY: "http://127.0.0.1:1" });
    try {
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("own");
      const status = await new Promise((done, fail) =>
        request({ host: "127.0.0.1", port }, (response) => {
          response.resume();
          done(response.statusCode);
        })
          .on("error", fail)
          .end(),
      );
      expect(status).toBe(200);
    } finally {
      restore?.();
      server.closeAllConnections();
      server.close();
    }
  });
});
