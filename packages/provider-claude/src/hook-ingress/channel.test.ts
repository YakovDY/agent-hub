/** The hook channel with the real scripts: the socket, the proof, and what a new start replaces. */
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLogger } from "@agent-hub/core/internal/log";
import { afterEach, beforeEach, expect, it } from "vitest";
import { posixOnly } from "../../../../test-support/platform.ts";
import { HOOKS_OFF } from "../setup/hook-form.ts";
import {
  HOOK_SOCKET_NAME,
  type HookChannel,
  refreshInstalledShims,
  retireExposedToken,
  startHookChannel,
} from "./channel.ts";

const gated = posixOnly("Unix sockets and the sh script");
const SHIMS = fileURLToPath(new URL("../../../hook-shim/", import.meta.url));
const TOKEN = "Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0Z2FycGx5";
const PAYLOAD = JSON.stringify({ hook_event_name: "Stop", session_id: "s-1", cwd: "/w" });

function run(command: string, args: string[]) {
  return new Promise<{ code: number | null; stdout: string }>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout }));
    child.stdin.on("error", () => {});
    child.stdin.end(PAYLOAD);
  });
}

/** The status of a hook with the right token over TCP. */
function postTcp(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: "/hook/v1/Stop",
        agent: false,
        headers: { authorization: `Bearer ${TOKEN}` },
      },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    request.on("error", reject);
    request.end(PAYLOAD);
  });
}

gated.describe("hook channel", { timeout: 20_000 }, () => {
  let home: string;
  let seen: string[];
  const open: HookChannel[] = [];

  beforeEach(() => {
    home = join(mkdtempSync(join(tmpdir(), "ah-ch-")), "state dir");
    mkdirSync(home, { mode: 0o700 });
    writeFileSync(join(home, "hook.token"), `Authorization: Bearer ${TOKEN}\n`, { mode: 0o600 });
    seen = [];
  });
  afterEach(async () => {
    for (const channel of open.splice(0)) await channel.close();
    rmSync(join(home, ".."), { recursive: true, force: true });
  });

  async function start(port = 0, socket = true): Promise<HookChannel> {
    const channel = await startHookChannel({
      port,
      socketPath: socket ? join(home, HOOK_SOCKET_NAME) : null,
      token: TOKEN,
      log: createLogger({ dir: null }),
      onHook: (signal) => {
        seen.push(signal.kind === "hook" ? signal.event : signal.kind);
        return true;
      },
    });
    open.push(channel);
    writeFileSync(join(home, "hook.url"), `${channel.address}\n`);
    return channel;
  }

  const sh = () => run("sh", [join(SHIMS, "agent-hub-hook"), "Stop", "3", home]);
  const node = () => run(process.execPath, [join(SHIMS, "agent-hub-hook.mjs"), "Stop", "3", home]);

  it("takes hooks on a 0600 socket and nothing on the TCP port", async () => {
    const channel = await start();
    expect(statSync(join(home, HOOK_SOCKET_NAME)).mode & 0o777).toBe(0o600);
    expect(await sh()).toEqual({ code: 0, stdout: "" });
    expect(await node()).toEqual({ code: 0, stdout: "" });
    await expect.poll(() => seen).toEqual(["Stop", "Stop"]);
    expect(await postTcp(channel.port)).toBe(404);
    await channel.close();
    open.length = 0;
    expect(existsSync(join(home, HOOK_SOCKET_NAME))).toBe(false);
  });

  it("writes an address that a script of an older version cannot use", async () => {
    for (const socket of [true, false]) {
      const channel = await start(0, socket);
      // curl's exit 3: not a URL, so nothing was looked up or connected to.
      expect((await run("curl", ["-q", "-s", `${channel.address}/Stop`])).code).toBe(3);
      await channel.close();
      open.length = 0;
    }
    expect((await run("curl", ["-q", "-s", `${HOOKS_OFF}/Stop`])).code).toBe(3);
  });

  it("proves itself to the Node script on a TCP channel", async () => {
    const channel = await start(0, false);
    expect(channel.address).toBe(`proof http://127.0.0.1:${channel.port}/hook/v1`);
    expect(await node()).toEqual({ code: 0, stdout: "" });
    await expect.poll(() => seen).toEqual(["Stop"]);
  });

  it("replaces the socket a killed core left, never one that answers", async () => {
    writeFileSync(join(home, HOOK_SOCKET_NAME), "");
    await start();
    await expect(start()).rejects.toMatchObject({ code: "EADDRINUSE" });
    await sh();
    await expect.poll(() => seen).toEqual(["Stop"]);
  });

  it("runs without hooks when the socket cannot be made, and the scripts stay silent", async () => {
    // Longer than any system takes, and a folder in the socket's place.
    const long = join(home, "x".repeat(120));
    mkdirSync(long);
    const short = home;
    mkdirSync(join(short, HOOK_SOCKET_NAME));
    for (const dir of [long, short]) {
      home = dir;
      writeFileSync(join(home, "hook.token"), `Authorization: Bearer ${TOKEN}\n`);
      const channel = await start();
      expect(channel).toMatchObject({ address: HOOKS_OFF, problem: expect.any(String) });
      expect(await sh()).toEqual({ code: 0, stdout: "" });
      expect(await node()).toEqual({ code: 0, stdout: "" });
      expect(await postTcp(channel.port)).toBe(404);
    }
    expect(seen).toEqual([]);
  });

  it("refuses a taken TCP port and leaves the socket alone", async () => {
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    await expect(start((other.address() as AddressInfo).port)).rejects.toMatchObject({
      code: "EADDRINUSE",
    });
    expect(existsSync(join(home, HOOK_SOCKET_NAME))).toBe(false);
    await new Promise((resolve) => other.close(resolve));
  });

  it("renews a token that an older core's address exposed, once", () => {
    const paths = { hookUrl: join(home, "hook.url"), hookToken: join(home, "hook.token") };
    for (const line of ["unix:hook.sock", "proof http://127.0.0.1:47801/hook/v1"]) {
      writeFileSync(paths.hookUrl, `${line}\n`);
      expect(retireExposedToken(paths)).toBe(false);
    }
    rmSync(paths.hookUrl);
    expect(retireExposedToken(paths)).toBe(false);
    expect(existsSync(paths.hookToken)).toBe(true);
    writeFileSync(paths.hookUrl, "http://127.0.0.1:47801/hook/v1\n");
    expect(retireExposedToken(paths)).toBe(true);
    expect(existsSync(paths.hookToken)).toBe(false);
  });

  it("replaces only an installed script that differs, and keeps it executable", () => {
    expect(refreshInstalledShims(home)).toEqual([]);
    mkdirSync(join(home, "bin"));
    const installed = join(home, "bin", "agent-hub-hook");
    writeFileSync(installed, "#!/bin/sh\n# an older one\n");
    chmodSync(installed, 0o755);
    expect(refreshInstalledShims(home)).toEqual(["agent-hub-hook"]);
    expect(readFileSync(installed)).toEqual(readFileSync(join(SHIMS, "agent-hub-hook")));
    expect(statSync(installed).mode & 0o777).toBe(0o755);
    expect(existsSync(join(home, "bin", "agent-hub-hook.mjs"))).toBe(false);
    expect(refreshInstalledShims(home)).toEqual([]);
  });
});
