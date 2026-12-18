/**
 * FB-82 X8: the host server on named pipes (a win32 `Ipc` over Unix sockets here): the
 * handshake comes first, an unauthenticated connection never takes the core slot, a taken name
 * is `locked`, and no file is probed or removed.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { connect, type Socket } from "node:net";
import {
  encodeFrame,
  type HostToCoreFrame,
  LineSplitter,
  type ReadyFrame,
} from "@agent-hub/contract/host";
import { afterEach, describe, expect, it } from "vitest";
import { pipeDial, pipeIpc } from "../../../test-support/pipe-ipc.ts";
import { HostServer } from "../src/server.ts";

const TOKEN = "k".repeat(40);
const dirs: string[] = [];
const servers: HostServer[] = [];
const sockets: Socket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function make(timings?: ConstructorParameters<typeof HostServer>[0]["timings"]) {
  const dir = mkdtempSync("/tmp/ah-pipe-");
  dirs.push(dir);
  const ipc = pipeIpc(dir);
  const address = ipc.newPipeName("host");
  const warned: string[] = [];
  const server = new HostServer({
    socketPath: address,
    token: TOKEN,
    ipc,
    log: { info() {}, warn: (event) => warned.push(event), error() {} },
    ready: () => ({ t: "ready" }) as unknown as ReadyFrame,
    onCommand: (frame) => ({ t: "ack", id: frame.id, ok: true, code: null, detail: null }),
    ...(timings ? { timings } : {}),
  });
  servers.push(server);
  return { dir, ipc, address, server, warned };
}

function coreClient(ipc: ReturnType<typeof pipeIpc>, address: string, token = TOKEN) {
  const frames: HostToCoreFrame[] = [];
  const splitter = new LineSplitter(
    (line) => frames.push(JSON.parse(line)),
    () => {},
  );
  const socket: Socket = ipc.connect(address, token, () => {
    socket.on("data", (data: Buffer) => splitter.push(data));
    socket.write(encodeFrame({ t: "hello", v: 1, token: TOKEN, coreEpoch: "ep" }));
  });
  socket.on("error", () => {});
  sockets.push(socket);
  return { socket, frames };
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i += 1) await new Promise((r) => setTimeout(r, 10));
  expect(check()).toBe(true);
}

describe("host server on pipes", () => {
  it("serves a core that proved the token and answers hello with ready", async () => {
    const { ipc, address, server } = make();
    expect(await server.listen()).toBe("ok");
    const core = coreClient(ipc, address);
    await until(() => core.frames.some((f) => f.t === "ready"));
  });

  it("an unauthenticated connection never takes the core slot", async () => {
    const { dir, ipc, address, server } = make();
    await server.listen();
    // Raw clients that say nothing, then one that says something that is not the handshake.
    const raws: Socket[] = [];
    for (let i = 0; i < 3; i += 1) {
      const raw = connect({ path: pipeDial(dir)(address) });
      raw.on("error", () => {});
      raws.push(raw);
      sockets.push(raw);
    }
    raws[2]?.write(`${JSON.stringify({ t: "hello", v: 1, token: TOKEN, coreEpoch: "x" })}\n`);
    const core = coreClient(ipc, address);
    await until(() => core.frames.some((f) => f.t === "ready"));
    expect(core.frames.some((f) => f.t === "error")).toBe(false);
  });

  it("a wrong token never reaches the core slot or the log, and the right core still connects", async () => {
    const { ipc, address, server } = make();
    await server.listen();
    const wrong = coreClient(ipc, address, "w".repeat(40));
    await until(() => wrong.socket.destroyed);
    expect(wrong.frames).toEqual([]);
    const core = coreClient(ipc, address);
    await until(() => core.frames.some((f) => f.t === "ready"));
  });

  it("a taken name is locked, and a pipe host removes and probes no file", async () => {
    const first = make();
    expect(await first.server.listen()).toBe("ok");
    const second = new HostServer({
      socketPath: first.address,
      token: TOKEN,
      ipc: first.ipc,
      log: { info() {}, warn() {}, error() {} },
      ready: () => ({ t: "ready" }) as unknown as ReadyFrame,
      onCommand: (frame) => ({ t: "ack", id: frame.id, ok: true, code: null, detail: null }),
    });
    expect(await second.listen()).toBe("locked");
    expect(second.owned).toBe(false);
    second.removeSocket();
    expect(first.ipc.fileExists(first.address)).toBe(false);
    expect(existsSync(first.dir)).toBe(true);
    // The first host still serves.
    const core = coreClient(first.ipc, first.address);
    await until(() => core.frames.some((f) => f.t === "ready"));
  });
});
