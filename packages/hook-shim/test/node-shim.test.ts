/**
 * The Node shim (`agent-hub-hook.mjs`, FB-82 X2) keeps the POSIX shim's contract: always exit
 * 0, silent stderr, stdout only the core's body on a status < 400, stdin drained, the token
 * never in argv. Temp homes only; the core is a stub HTTP server or a closed port.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SHIM = fileURLToPath(new URL("../agent-hub-hook.mjs", import.meta.url));
const TOKEN = "Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0Z2FycGx5";
const PAYLOAD = JSON.stringify({
  hook_event_name: "PreToolUse",
  session_id: "11111111-1111-4111-8111-111111111111",
  cwd: "/w/a",
  tool_input: { command: "x".repeat(200_000) },
});

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
  ms: number;
}

function runShim(args: string[], stdin = PAYLOAD) {
  return new Promise<Run>((resolve, reject) => {
    const started = Date.now();
    const child = spawn(process.execPath, [SHIM, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    // A shim that did not drain stdin would make this write fail with EPIPE.
    child.stdin.on("error", reject);
    child.stdin.end(stdin);
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr, ms: Date.now() - started }));
  });
}

interface Received {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

async function stub(status: number, body: string, delayMs = 0) {
  const got: Received[] = [];
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", (chunk) => {
      text += String(chunk);
    });
    request.on("end", () => {
      got.push({
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body: text,
      });
      setTimeout(() => {
        response.writeHead(status, body ? { "content-type": "text/plain" } : {});
        response.end(body);
      }, delayMs);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port, got };
}

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function expectSilent(run: Run): void {
  expect(run.code).toBe(0);
  expect(run.stdout).toBe("");
  expect(run.stderr).toBe("");
}

describe("agent-hub-hook.mjs (Node shim)", { timeout: 20_000 }, () => {
  let dir: string;
  let home: string;
  const servers: Server[] = [];

  function writeHome(port: number | null, token = true, eol = "\n"): void {
    if (token) {
      writeFileSync(join(home, "hook.token"), `Authorization: Bearer ${TOKEN}${eol}`, {
        mode: 0o600,
      });
    }
    if (port !== null) {
      writeFileSync(join(home, "hook.url"), `http://127.0.0.1:${port}/hook/v1${eol}`);
    }
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-nshim-"));
    home = join(dir, "home");
    mkdirSync(home);
  });

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("drains stdin and exits 0 silently without hook.token", async () => {
    writeHome(1, false);
    expectSilent(await runShim(["PreToolUse", "3", home]));
  });

  it("drains stdin and exits 0 silently without hook.url", async () => {
    writeHome(null);
    expectSilent(await runShim(["PreToolUse", "3", home]));
  });

  it("drains stdin and exits 0 silently when the home does not exist", async () => {
    expectSilent(await runShim(["PreToolUse", "3", join(dir, "missing-home")]));
  });

  it("exits 0 silently within 1.5 s when the core is down (closed port)", async () => {
    writeHome(await closedPort());
    const run = await runShim(["PreToolUse", "3", home]);
    expectSilent(run);
    expect(run.ms).toBeLessThan(1500);
  });

  it("prints nothing when the core answers 401 or 500 with a body", async () => {
    for (const [status, body] of [
      [401, "unauthorized: this must never reach stdout"],
      [500, '{"decision":"block"}'],
    ] as const) {
      const core = await stub(status, body);
      servers.push(core.server);
      writeHome(core.port);
      expectSilent(await runShim(["PreToolUse", "3", home]));
      expect(core.got).toHaveLength(1);
    }
  });

  it("posts the payload byte-exact with the token header and the parent PID; 204 is silent", async () => {
    const core = await stub(204, "");
    servers.push(core.server);
    writeHome(core.port);
    expectSilent(await runShim(["PermissionRequest", "3", home]));
    expect(core.got).toHaveLength(1);
    const [request] = core.got;
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe("/hook/v1/PermissionRequest");
    expect(request?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request?.headers["content-type"]).toBe("application/json");
    expect(request?.headers["x-agent-hub-pid"]).toBe(String(process.pid));
    expect(request?.body).toBe(PAYLOAD);
  });

  it("prints a 200 body verbatim", async () => {
    const decision = '{"hookSpecificOutput":{"decision":{"behavior":"allow"}}}';
    const core = await stub(200, decision);
    servers.push(core.server);
    writeHome(core.port);
    const run = await runShim(["PermissionRequest", "3", home]);
    expect(run.code).toBe(0);
    expect(run.stdout).toBe(decision);
    expect(run.stderr).toBe("");
  });

  it("works with CRLF in hook.url and hook.token", async () => {
    const core = await stub(204, "");
    servers.push(core.server);
    writeHome(core.port, true, "\r\n");
    expectSilent(await runShim(["PreToolUse", "3", home]));
    expect(core.got[0]?.url).toBe("/hook/v1/PreToolUse");
    expect(core.got[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("gives up silently at maxTimeSec when the core is slow", async () => {
    const core = await stub(200, '{"late":true}', 4000);
    servers.push(core.server);
    writeHome(core.port);
    const run = await runShim(["PermissionRequest", "1", home]);
    expectSilent(run);
    expect(run.ms).toBeGreaterThanOrEqual(900);
    expect(run.ms).toBeLessThan(2500);
  });

  it("waits for a held answer within maxTimeSec and prints it", async () => {
    const core = await stub(200, '{"held":true}', 2000);
    servers.push(core.server);
    writeHome(core.port);
    const run = await runShim(["PermissionRequest", "5", home]);
    expect(run.code).toBe(0);
    expect(run.stdout).toBe('{"held":true}');
    expect(run.ms).toBeGreaterThanOrEqual(1900);
  });

  it("exits 0 silently without a request on a bad maxTimeSec", async () => {
    const core = await stub(204, "");
    servers.push(core.server);
    writeHome(core.port);
    for (const bad of ["abc", "0", "-3"]) {
      expectSilent(await runShim(["PreToolUse", bad, home]));
    }
    expect(core.got).toHaveLength(0);
  });

  /** A hub of the `proof` form; `prove` answers the hello, or leaves it unproven. */
  async function proving(prove: (port: number, nonce: string) => string | null) {
    const got: Array<{ url: string; authorization: string | undefined; body: string }> = [];
    let connections = 0;
    const server = createServer((request, response) => {
      let text = "";
      request.on("data", (chunk) => {
        text += String(chunk);
      });
      request.on("end", () => {
        got.push({
          url: request.url ?? "",
          authorization: request.headers.authorization,
          body: text,
        });
        if (request.url !== "/hook/v1/hello") return void response.end('{"decision":"allow"}');
        const proof = prove(
          request.socket.localPort as number,
          String(request.headers["x-agent-hub-nonce"]),
        );
        response.writeHead(204, proof === null ? {} : { "x-agent-hub-proof": proof });
        response.end();
      });
    });
    server.on("connection", () => {
      connections += 1;
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    const { port } = server.address() as AddressInfo;
    writeHome(null);
    writeFileSync(join(home, "hook.url"), `proof http://127.0.0.1:${port}/hook/v1\n`);
    return { got, connections: () => connections };
  }

  const proofWith = (token: string) => (port: number, nonce: string) =>
    createHmac("sha256", token)
      .update(`agent-hub-hook/1\0server\0${port}\0${nonce}`)
      .digest("base64url");

  it("sends the hook down the connection on which the hub proved itself", async () => {
    const hub = await proving(proofWith(TOKEN));
    const run = await runShim(["PermissionRequest", "3", home]);
    expect(run.stdout).toBe('{"decision":"allow"}');
    expect(hub.got.map((r) => r.url)).toEqual(["/hook/v1/hello", "/hook/v1/PermissionRequest"]);
    expect(hub.got[0]?.authorization).toBeUndefined();
    expect(hub.got[1]?.body).toBe(PAYLOAD);
    expect(hub.connections()).toBe(1);
  });

  it("sends neither token nor payload to a peer that does not prove itself", async () => {
    for (const prove of [
      () => null,
      () => "",
      proofWith("some-other-token"),
      // A proof for another port: passed on from somewhere else.
      (port: number, nonce: string) => proofWith(TOKEN)(port + 1, nonce),
    ]) {
      const peer = await proving(prove);
      expectSilent(await runShim(["PermissionRequest", "3", home]));
      expect(peer.got).toEqual([{ url: "/hook/v1/hello", authorization: undefined, body: "" }]);
    }
  });

  it("does not wait for a peer that takes the connection and says nothing", async () => {
    const server = createServer(() => {});
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    writeHome(null);
    const { port } = server.address() as AddressInfo;
    writeFileSync(join(home, "hook.url"), `proof http://127.0.0.1:${port}/hook/v1\n`);
    const run = await runShim(["PermissionRequest", "86400", home]);
    expectSilent(run);
    expect(run.ms).toBeLessThan(6000);
  });

  it("takes no proof made with an empty or cut token", async () => {
    for (const cut of ["", "short"]) {
      const peer = await proving(proofWith(cut));
      writeFileSync(join(home, "hook.token"), cut === "" ? "" : `Authorization: Bearer ${cut}\n`);
      expectSilent(await runShim(["PermissionRequest", "3", home]));
      expect(peer.got).toEqual([]);
    }
  });

  it.skipIf(process.platform === "win32")(
    "keeps the token out of the running child's real command line",
    async () => {
      const core = await stub(200, '{"held":true}', 1500);
      servers.push(core.server);
      writeHome(core.port);
      const child = spawn(process.execPath, [SHIM, "PermissionRequest", "5", home], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      const exited = new Promise((resolve) => child.on("close", resolve));
      child.stdin.end(PAYLOAD);
      await new Promise((resolve) => setTimeout(resolve, 600));
      const args = execFileSync("ps", ["-o", "args=", "-p", String(child.pid)], {
        encoding: "utf8",
      });
      await exited;
      expect(args).toContain("PermissionRequest");
      expect(args).not.toContain(TOKEN);
      expect(core.got[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    },
  );
});
