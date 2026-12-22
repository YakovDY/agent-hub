/** Acceptance criterion 4 (FB-82 X2): the POSIX and Node shims behave the same against the same cores. */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const POSIX = fileURLToPath(new URL("../agent-hub-hook", import.meta.url));
const NODE = fileURLToPath(new URL("../agent-hub-hook.mjs", import.meta.url));
const TOKEN = "Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0Z2FycGx5";
const PAYLOAD = JSON.stringify({
  hook_event_name: "PreToolUse",
  cwd: "/w/a",
  x: "y".repeat(50_000),
});

interface Outcome {
  code: number | null;
  stdout: string;
  stderr: string;
  got: Array<{ method: string; url: string; headers: Record<string, unknown>; body: string }>;
}

function run(
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<Pick<Outcome, "code" | "stdout" | "stderr">> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => {
      stdout += String(c);
    });
    child.stderr.on("data", (c) => {
      stderr += String(c);
    });
    child.stdin.on("error", reject);
    child.stdin.end(PAYLOAD);
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe("POSIX shim and Node shim parity", { timeout: 30_000 }, () => {
  let dir: string;
  let home: string;
  const servers: Server[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-parity-"));
    home = join(dir, "home");
    mkdirSync(home);
  });
  afterEach(async () => {
    for (const server of servers.splice(0)) await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  });

  async function core(status: number, body: string) {
    const got: Outcome["got"] = [];
    const server = createServer((req, res) => {
      let text = "";
      req.on("data", (c) => {
        text += String(c);
      });
      req.on("end", () => {
        const h: IncomingHttpHeaders = req.headers;
        got.push({
          method: req.method ?? "",
          url: req.url ?? "",
          headers: {
            authorization: h.authorization,
            "content-type": h["content-type"],
            "x-agent-hub-pid": h["x-agent-hub-pid"],
          },
          body: text,
        });
        res.writeHead(status, body ? { "content-type": "text/plain" } : {});
        res.end(body);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    return { port: (server.address() as AddressInfo).port, got };
  }

  async function closedPort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    await new Promise((r) => server.close(r));
    return port;
  }

  async function both(
    setup: { status: number; body: string } | "closed" | "no-token" | "no-url",
  ): Promise<[Outcome, Outcome]> {
    const outcomes: Outcome[] = [];
    for (const [cmd, file] of [
      ["sh", POSIX],
      [process.execPath, NODE],
    ] as const) {
      const c = typeof setup === "object" ? await core(setup.status, setup.body) : null;
      const port = c ? c.port : await closedPort();
      if (setup !== "no-token") {
        writeFileSync(join(home, "hook.token"), `Authorization: Bearer ${TOKEN}\n`);
      } else rmSync(join(home, "hook.token"), { force: true });
      if (setup !== "no-url") {
        writeFileSync(join(home, "hook.url"), `http://127.0.0.1:${port}/hook/v1\n`);
      } else rmSync(join(home, "hook.url"), { force: true });
      const result = await run(cmd, [file, "PermissionRequest", "3", home]);
      outcomes.push({ ...result, got: c?.got ?? [] });
    }
    return outcomes as [Outcome, Outcome];
  }

  it("goes to the hub itself whatever proxy the environment or .curlrc names", async () => {
    const proxy = await core(200, '{"decision":"allow"}');
    const address = `http://127.0.0.1:${proxy.port}`;
    writeFileSync(join(home, ".curlrc"), `proxy = ${address}\n`);
    const env = {
      ...process.env,
      HOME: home,
      CURL_HOME: home,
      http_proxy: address,
      HTTP_PROXY: address,
      all_proxy: address,
      ALL_PROXY: address,
      NODE_USE_ENV_PROXY: "1",
      no_proxy: "",
      NO_PROXY: "",
    };
    writeFileSync(join(home, "hook.token"), `Authorization: Bearer ${TOKEN}\n`);
    for (const [cmd, file] of [
      ["sh", POSIX],
      [process.execPath, NODE],
    ] as const) {
      const hub = await core(204, "");
      writeFileSync(join(home, "hook.url"), `http://127.0.0.1:${hub.port}/hook/v1\n`);
      const result = await run(cmd, [file, "PermissionRequest", "3", home], env);
      expect(result).toEqual({ code: 0, stdout: "", stderr: "" });
      expect(hub.got).toHaveLength(1);
    }
    expect(proxy.got).toEqual([]);
  });

  it("both reach a hub on its socket, in a state dir with spaces", async () => {
    const spaced = join(dir, "state dir");
    mkdirSync(spaced);
    writeFileSync(join(spaced, "hook.token"), `Authorization: Bearer ${TOKEN}\n`);
    writeFileSync(join(spaced, "hook.url"), "unix:hook.sock\n");
    const got: string[] = [];
    const server = createServer((req, res) => {
      got.push(`${req.url} ${req.headers.authorization}`);
      req.resume();
      req.on("end", () => res.end('{"ok":1}'));
    });
    await new Promise<void>((r) => server.listen(join(spaced, "hook.sock"), r));
    servers.push(server);
    for (const [cmd, file] of [
      ["sh", POSIX],
      [process.execPath, NODE],
    ] as const) {
      const result = await run(cmd, [file, "Stop", "3", spaced]);
      expect(result).toEqual({ code: 0, stdout: '{"ok":1}', stderr: "" });
    }
    expect(got).toEqual(Array(2).fill(`/hook/v1/Stop Bearer ${TOKEN}`));
  });

  it("send nothing to a port when the hub is a socket one and is down, or unknown", async () => {
    const foreign = await core(200, '{"decision":"allow"}');
    writeFileSync(join(home, "hook.token"), `Authorization: Bearer ${TOKEN}\n`);
    // A stopped core leaves its `hook.url`; a killed one its socket file too.
    for (const line of [
      "unix:hook.sock",
      `http://localhost:${foreign.port}/hook/v1`,
      "later:form",
    ]) {
      writeFileSync(join(home, "hook.url"), `${line}\n`);
      for (const stale of [false, true]) {
        if (stale) writeFileSync(join(home, "hook.sock"), "");
        for (const [cmd, file] of [
          ["sh", POSIX],
          [process.execPath, NODE],
        ] as const) {
          const result = await run(cmd, [file, "PermissionRequest", "3", home]);
          expect(result).toEqual({ code: 0, stdout: "", stderr: "" });
        }
        rmSync(join(home, "hook.sock"), { force: true });
      }
    }
    expect(foreign.got).toEqual([]);
  });

  const rows: Array<[string, Parameters<typeof both>[0]]> = [
    ["204 posted", { status: 204, body: "" }],
    ["200 with a JSON body", { status: 200, body: '{"decision":"allow"}' }],
    ["401 with a body", { status: 401, body: "nope" }],
    ["500 with a body", { status: 500, body: '{"decision":"block"}' }],
    ["closed port", "closed"],
    ["no hook.token", "no-token"],
    ["no hook.url", "no-url"],
  ];
  for (const [name, setup] of rows) {
    it(name, async () => {
      const [posix, node] = await both(setup);
      expect(node).toEqual(posix);
      expect(posix.code).toBe(0);
      expect(posix.stderr).toBe("");
      for (const request of posix.got) {
        expect(request.headers["x-agent-hub-pid"]).toBe(String(process.pid));
        expect(request.body).toBe(PAYLOAD);
      }
    });
  }
});
