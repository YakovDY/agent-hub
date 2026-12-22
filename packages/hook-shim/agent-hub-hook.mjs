#!/usr/bin/env node
// Node twin of the POSIX `agent-hub-hook` (same contract, for hosts without `sh`/`curl`):
//   node agent-hub-hook.mjs <Event> [maxTimeSec=3] [home=<home>/.agent-hub]
// Always exits 0, never writes stderr, prints the core's body only on a status < 400, drains
// stdin on every path. Standalone: `node:*` built-ins only (it is copied into <stateDir>/bin/).
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { homedir } from "node:os";
import { join } from "node:path";

process.on("uncaughtException", () => process.exit(0));
process.stderr.on("error", () => {});
process.stdout.on("error", () => process.exit(0));

function readAll(stream) {
  return new Promise((resolve) => {
    const chunks = [];
    stream.on("data", (chunk) => chunks.push(chunk));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", () => resolve(Buffer.concat(chunks)));
  });
}

function userHome() {
  const env = process.platform === "win32" ? process.env.USERPROFILE : process.env.HOME;
  return env || homedir();
}

function readLines(path) {
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .map((line) => line.replace(/\r$/, ""));
  } catch {
    return null;
  }
}

const [ev, mtArg = "3", homeArg] = process.argv.slice(2);
const body = await readAll(process.stdin);
const home = homeArg || join(userHome(), ".agent-hub");
const maxTime = Number(mtArg);
const tokenLines = readLines(join(home, "hook.token"));
const urlLines = readLines(join(home, "hook.url"));
const url = urlLines?.[0]?.trim();
if (!ev || !tokenLines || !url || !(maxTime > 0) || !Number.isFinite(maxTime)) process.exit(0);

const headers = {};
for (const line of tokenLines) {
  const at = line.indexOf(":");
  if (at <= 0) continue;
  headers[line.slice(0, at).trim()] = line.slice(at + 1).trim();
}
headers["content-type"] = "application/json";
headers["x-agent-hub-pid"] = String(process.ppid);
headers["content-length"] = String(body.length);

const done = () => process.exit(0);
let request;
try {
  const target = new URL(`${url}/${ev}`);
  const transport = target.protocol === "https:" ? https : http;
  request = transport.request(target, {
    // An agent of its own: the default one may follow the proxy variables of the environment.
    agent: new transport.Agent(),
    method: "POST",
    headers,
  });
} catch {
  process.exit(0);
}
// Capped at 2^31-1 ms: above it Node fires at once and warns on stderr.
const total = setTimeout(
  () => {
    request.destroy();
    done();
  },
  Math.min(maxTime * 1000, 2_147_483_647),
);
request.on("socket", (socket) => {
  if (!socket.connecting) return;
  const connect = setTimeout(() => {
    request.destroy();
    done();
  }, 1000);
  socket.once("connect", () => clearTimeout(connect));
});
request.on("error", done);
request.on("response", (response) => {
  if ((response.statusCode ?? 500) >= 400) {
    response.resume();
    response.on("end", done);
    response.on("error", done);
    return;
  }
  const parts = [];
  response.on("data", (chunk) => parts.push(chunk));
  response.on("error", done);
  response.on("aborted", done);
  response.on("end", () => {
    clearTimeout(total);
    const out = Buffer.concat(parts);
    if (out.length === 0) done();
    else process.stdout.write(out, done);
  });
});
request.end(body);
