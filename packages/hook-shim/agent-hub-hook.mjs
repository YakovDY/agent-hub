#!/usr/bin/env node
// Node twin of the POSIX `agent-hub-hook` (same contract, for hosts without `sh`/`curl`):
//   node agent-hub-hook.mjs <Event> [maxTimeSec=3] [home=<home>/.agent-hub]
// Always exits 0, never writes stderr, prints the core's body only on a status < 400, drains
// stdin on every path. Nothing of the hook leaves this process before the peer is known to be the
// hub: a socket in the user's state dir (`unix:`), or a proof that it holds the hook token
// (`proof`, win32). A bare address is an older hub's. Standalone: `node:*` built-ins only (it is copied into <stateDir>/bin/).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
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

// The one place the request can go, and whether the peer must prove itself first.
const found = /^(proof )?(http:\/\/127\.0\.0\.1:(\d+)\/hook\/v1)$/.exec(url);
if (url !== "unix:hook.sock" && !found) process.exit(0);
const needsProof = found?.[1] !== undefined;
const route = found
  ? { host: "127.0.0.1", port: Number(found[3]) }
  : { socketPath: join(home, "hook.sock") };
// An agent of its own: the default one may follow the proxy variables of the environment. One
// connection, kept, so that the hook goes down the same one that proved itself.
const agent = new http.Agent({ keepAlive: needsProof, maxSockets: 1 });

// Capped at 2^31-1 ms: above it Node fires at once and warns on stderr.
const total = setTimeout(done, Math.min(maxTime * 1000, 2_147_483_647));

/** A request whose connection must be there within 1 s. */
function open(options, onResponse) {
  const request = http.request({ ...route, agent, ...options });
  request.on("socket", (socket) => {
    if (!socket.connecting) return;
    const connect = setTimeout(done, 1000);
    socket.once("connect", () => clearTimeout(connect));
  });
  request.on("error", done);
  request.on("response", onResponse);
  return request;
}

function send() {
  const request = open({ method: "POST", path: `/hook/v1/${ev}`, headers }, (response) => {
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
  // A new connection here would be to a peer that proved nothing.
  if (needsProof && !request.reusedSocket) process.exit(0);
  request.end(body);
}

function proveThenSend() {
  const token = headers.Authorization?.replace(/^Bearer /, "") ?? "";
  // Without a whole token anybody could compute the proof.
  if (token.length < 32) process.exit(0);
  // A port held by a program that never answers: a permission hook would wait for hours.
  const hello = setTimeout(done, 3000);
  const nonce = randomBytes(32).toString("base64url");
  const expected = Buffer.from(
    createHmac("sha256", token)
      .update(`agent-hub-hook/1\0server\0${route.port}\0${nonce}`)
      .digest("base64url"),
  );
  const options = { path: "/hook/v1/hello", headers: { "x-agent-hub-nonce": nonce } };
  open(options, (response) => {
    const given = Buffer.from(String(response.headers["x-agent-hub-proof"] ?? ""));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) done();
    clearTimeout(hello);
    response.resume();
    response.on("error", done);
    // The agent takes the connection back after `end`.
    response.on("end", () => setImmediate(send));
  }).end();
}

try {
  if (needsProof) proveThenSend();
  else send();
} catch {
  process.exit(0);
}
