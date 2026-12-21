// FB-98 rehearsal, inside the container: a small hub client run with the installed bundle's node.
//   node driver.mjs pair | get <path> | command <name> '<json>' | admin <METHOD> <path>
// Prints one JSON line {status, body}. The device (key and id) lives in ~/rehearsal-device.json.
import { webcrypto } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const { subtle } = webcrypto;
const home = homedir();
const root = process.env.AGENT_HUB_INSTALL_ROOT ?? join(home, ".local/share/agent-hub");
const state = process.env.AGENT_HUB_HOME ?? join(home, ".agent-hub");
const base = `http://127.0.0.1:${process.env.AH_API_PORT ?? 47800}`;
const deviceFile = join(home, "rehearsal-device.json");
const { authChallengeMessage } = await import(
  pathToFileURL(join(root, "current/node_modules/@agent-hub/contract/dist/index.js")).href
);

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function commandId() {
  let time = Date.now();
  let head = "";
  for (let i = 0; i < 10; i += 1) {
    head = CROCKFORD[time % 32] + head;
    time = Math.floor(time / 32);
  }
  const tail = [...webcrypto.getRandomValues(new Uint8Array(16))].map((b) => CROCKFORD[b % 32]);
  return `cmd_${head}${tail.join("")}`;
}

const out = (status, body) => console.log(JSON.stringify({ status, body }));

function admin(method, path) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: join(state, "admin.sock"), method, path }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () =>
        resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

async function http(method, path, body, token) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(base + path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed = text;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { status: res.status, body: parsed };
}

const importKey = (jwk, usage) =>
  subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, true, usage);

const tokenFile = join(home, "rehearsal-token");

/** A token is kept in a file: the sign-in is rate limited, and the rehearsal polls. */
async function token(fresh) {
  if (!fresh && existsSync(tokenFile)) return readFileSync(tokenFile, "utf8");
  const value = await signIn();
  writeFileSync(tokenFile, value, { mode: 0o600 });
  return value;
}

async function authed(method, path, body) {
  const first = await http(method, path, body, await token(false));
  return first.status === 401 ? http(method, path, body, await token(true)) : first;
}

async function signIn() {
  const device = JSON.parse(readFileSync(deviceFile, "utf8"));
  const key = await importKey(device.privateJwk, ["sign"]);
  const challenge = await http("POST", "/api/v1/auth/challenge", { deviceId: device.deviceId });
  const nonce = challenge.body.nonce;
  const signature = await subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(authChallengeMessage(device.deviceId, nonce)),
  );
  const answer = await http("POST", "/api/v1/auth/token", {
    deviceId: device.deviceId,
    nonce,
    signature: Buffer.from(signature).toString("base64url"),
  });
  if (answer.status !== 200) throw new Error(`sign-in answered ${answer.status}`);
  return answer.body.token;
}

const [, , cmd, ...args] = process.argv;
if (cmd === "pair") {
  const code = (await admin("POST", "/admin/v1/pairing-codes")).body.code;
  const pair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const answer = await http("POST", "/api/v1/pair", {
    code,
    name: "rehearsal",
    publicKey: await subtle.exportKey("jwk", pair.publicKey),
  });
  if (answer.status !== 200) {
    out(answer.status, answer.body);
    process.exit(1);
  }
  rmSync(tokenFile, { force: true });
  writeFileSync(
    deviceFile,
    JSON.stringify({
      deviceId: answer.body.device.deviceId,
      privateJwk: await subtle.exportKey("jwk", pair.privateKey),
    }),
    { mode: 0o600 },
  );
  out(200, { deviceId: answer.body.device.deviceId });
} else if (cmd === "get") {
  out(...Object.values(await authed("GET", args[0])));
} else if (cmd === "command") {
  const id = commandId();
  const body = { commandId: id, ...JSON.parse(args[1] ?? "{}") };
  out(...Object.values(await authed("POST", `/api/v1/commands/${args[0]}`, body)));
} else if (cmd === "admin") {
  out(...Object.values(await admin(args[0], args[1])));
} else {
  console.error(
    "usage: driver.mjs pair | get <path> | command <name> <json> | admin <method> <path>",
  );
  process.exit(2);
}
if (!existsSync(deviceFile) && cmd !== "admin") process.exit(1);
