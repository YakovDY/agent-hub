/** The continue guard's host socket probe (E02 story 4): absent, stale and live sockets. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { probeHostSocket } from "./probe.ts";

const dirs: string[] = [];
const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync("/tmp/ah-p-");
  dirs.push(dir);
  return dir;
}

function listen(path: string, onConnection: Parameters<typeof createServer>[0]): Promise<Server> {
  const server = createServer(onConnection);
  servers.push(server);
  return new Promise((resolve) => server.listen(path, () => resolve(server)));
}

describe("probeHostSocket", () => {
  it("is absent when no file is there", async () => {
    expect(await probeHostSocket(join(tempDir(), "x.sock"))).toBe("absent");
  });

  it("is stale for a file nothing listens on", async () => {
    const path = join(tempDir(), "x.sock");
    writeFileSync(path, "");
    expect(await probeHostSocket(path)).toBe("stale");
  });

  it("is live when a host accepts, even one that refuses us as busy, and sends no frame", async () => {
    const path = join(tempDir(), "x.sock");
    const received: string[] = [];
    await listen(path, (socket) => {
      socket.on("data", (chunk) => received.push(String(chunk)));
      socket.on("error", () => {});
      socket.end(`${JSON.stringify({ t: "error", code: "busy" })}\n`);
    });
    expect(await probeHostSocket(path)).toBe("live");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(received).toEqual([]);
  });
});
