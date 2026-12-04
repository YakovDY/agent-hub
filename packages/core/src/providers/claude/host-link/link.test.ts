/**
 * The host link's heartbeat after a sleep: a tick far later than its interval resets the
 * silence baseline and pings instead of dropping the host; an on-time tick after a full peer
 * timeout of silence does drop it (`link_lost {hostAlive}`).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger } from "../../log.ts";
import type { HostSignal } from "../../providers/claude/signals.ts";
import { HostLinks } from "./link.ts";

const SESSION = "0b5f6c2e-1111-4111-8111-111111111111";
const T = "2026-12-01T10:00:00.000Z";

let dir = "";
let server: Server | null = null;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** A host that answers hello with ready, records the core's frames and never pongs. */
function fakeHost(path: string): Promise<{ frames: string[]; sockets: Socket[] }> {
  const frames: string[] = [];
  const sockets: Socket[] = [];
  server = createServer((socket) => {
    sockets.push(socket);
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      for (const line of String(chunk).split("\n").filter(Boolean)) {
        frames.push(line);
        if (JSON.parse(line).t === "hello") {
          socket.write(
            `${JSON.stringify({
              t: "ready",
              v: 1,
              hostVersion: "fake",
              sessionId: SESSION,
              pid: process.pid,
              claudePid: null,
              projectRoot: "/p",
              cwd: "/p",
              origin: "launch",
              startedAt: T,
              state: "idle",
              waitingFor: null,
              permissionMode: null,
              model: null,
              pending: [],
              lastTurn: null,
            })}\n`,
          );
        }
      }
    });
  });
  return new Promise((resolve) => server?.listen(path, () => resolve({ frames, sockets })));
}

describe("host link heartbeat", () => {
  it("survives a late tick after sleep and drops only after a peer timeout while timers ran", async () => {
    dir = mkdtempSync("/tmp/ah-lk-");
    const path = join(dir, "h.sock");
    const host = await fakeHost(path);
    const signals: HostSignal[] = [];
    const links = new HostLinks({
      token: "tok",
      coreEpoch: "ep",
      commandTimeoutMs: 1000,
      log: createLogger({ dir: null, stderr: () => {} }),
      onSignal: (signal) => signals.push(signal),
      // The interval never fires on its own here: the test drives `heartbeat` with simulated times.
      timings: { pingMs: 60_000, peerTimeoutMs: 300, aliveRecheckMs: 10 },
    });
    const link = await links.connect(SESSION, path, process.pid);
    const woke = Date.now() + 10 * 60_000;
    link.heartbeat(woke);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(link.closed).toBe(false);
    expect(host.frames.some((line) => JSON.parse(line).t === "ping")).toBe(true);

    link.heartbeat(woke + 1000);
    for (let i = 0; i < 50 && !signals.some((s) => s.frame.t === "link_lost"); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(link.closed).toBe(true);
    expect(signals.at(-1)?.frame).toEqual({ t: "link_lost", hostAlive: true });
    links.closeAll();
  });
});
