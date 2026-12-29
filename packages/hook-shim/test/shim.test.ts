/**
 * The shim is always silent (criterion 1, AD-27): `sh agent-hub-hook <Event> <maxTimeSec>
 * <home>` with a payload on stdin exits 0 with empty stdout and stderr whatever the core does,
 * and the token never reaches any `argv`. Temp homes only; the core is a stub HTTP server or a
 * closed port.
 */
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";

const gated = posixOnly("tests the POSIX sh + curl shim; win32 uses the Node shim");

const SHIM = fileURLToPath(new URL("../agent-hub-hook", import.meta.url));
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

function runShim(home: string, options: { env?: NodeJS.ProcessEnv; event?: string } = {}) {
  return new Promise<Run>((resolve, reject) => {
    const started = Date.now();
    const child = spawn("sh", [SHIM, options.event ?? "PreToolUse", "3", home], {
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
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
    child.stdin.end(PAYLOAD);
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

async function stub(
  status: number,
  body: string,
): Promise<{ server: Server; port: number; got: Received[] }> {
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
      response.writeHead(status, body ? { "content-type": "text/plain" } : {});
      response.end(body);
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

gated.describe("agent-hub-hook shim", { timeout: 15_000 }, () => {
  let dir: string;
  let home: string;
  const servers: Server[] = [];

  function writeHome(port: number | null, token = true): void {
    if (token) {
      writeFileSync(join(home, "hook.token"), `Authorization: Bearer ${TOKEN}\n`, { mode: 0o600 });
    }
    if (port !== null) writeFileSync(join(home, "hook.url"), `http://127.0.0.1:${port}/hook/v1\n`);
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-shim-"));
    home = join(dir, "home");
    mkdirSync(home);
  });

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await new Promise((resolve) => server.close(resolve));
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("drains stdin and exits 0 silently without hook.token", async () => {
    writeHome(1, false);
    expectSilent(await runShim(home));
  });

  it("drains stdin and exits 0 silently without hook.url", async () => {
    writeHome(null);
    expectSilent(await runShim(home));
  });

  it("drains stdin and exits 0 silently when the home does not exist", async () => {
    expectSilent(await runShim(join(dir, "missing-home")));
  });

  it("exits 0 silently within 1.5 s when the core is down (closed port)", async () => {
    writeHome(await closedPort());
    const run = await runShim(home);
    expectSilent(run);
    expect(run.ms).toBeLessThan(1500);
  });

  it("prints nothing when the core answers 401 with a body", async () => {
    const core = await stub(401, "unauthorized: this must never reach stdout");
    servers.push(core.server);
    writeHome(core.port);
    expectSilent(await runShim(home));
    expect(core.got).toHaveLength(1);
  });

  it("prints nothing when the core answers 500 with a body", async () => {
    const core = await stub(500, '{"decision":"block"}');
    servers.push(core.server);
    writeHome(core.port);
    expectSilent(await runShim(home));
  });

  it("posts the payload with the header-file token and the parent PID; 204 → silent", async () => {
    const core = await stub(204, "");
    servers.push(core.server);
    writeHome(core.port);
    expectSilent(await runShim(home, { event: "PermissionRequest" }));
    expect(core.got).toHaveLength(1);
    const [request] = core.got;
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe("/hook/v1/PermissionRequest");
    expect(request?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request?.headers["content-type"]).toBe("application/json");
    // `sh` is spawned by this process, so the shim's $PPID is our PID.
    expect(request?.headers["x-agent-hub-pid"]).toBe(String(process.pid));
    expect(request?.body).toBe(PAYLOAD);
  });

  // macOS has no /proc, and its sh becomes the hook itself.
  it.runIf(process.platform === "linux")(
    "names the process behind the shell that Claude Code starts the hook with (FB-131)",
    async () => {
      const core = await stub(204, "");
      servers.push(core.server);
      writeHome(core.port);
      // The second command keeps the shell between this process and the shim, as dash does.
      const child = spawn("sh", ["-c", 'sh "$0" Stop 3 "$1"; exit $?', SHIM, home], {
        stdio: ["pipe", "ignore", "ignore"],
      });
      child.stdin.end(PAYLOAD);
      expect(await new Promise((resolve) => child.on("close", resolve))).toBe(0);
      expect(core.got[0]?.headers["x-agent-hub-pid"]).toBe(String(process.pid));
    },
  );

  it("never puts the token in curl's argv (fake curl first on PATH)", async () => {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const argvFile = join(dir, "curl-argv");
    const fakeCurl = join(bin, "curl");
    writeFileSync(
      fakeCurl,
      `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> '${argvFile}'; done\ncat >/dev/null\necho fake-output-must-not-matter >&2\nexit 7\n`,
    );
    chmodSync(fakeCurl, 0o755);
    writeHome(1);
    const run = await runShim(home, { env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` } });
    expectSilent(run);
    const argv = readFileSync(argvFile, "utf8");
    expect(argv).toContain(`@${home}/hook.token`);
    expect(argv).toContain("--fail");
    expect(argv).toContain("x-agent-hub-pid:");
    expect(argv).not.toContain(TOKEN);
  });
});
