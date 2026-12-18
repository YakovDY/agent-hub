// A fake hub: the HTTP surface the guard uses (pair, challenge/token, snapshot, commands), with
// real signature checks, scriptable failures and a record of every command it received.
import { webcrypto } from "node:crypto";
import { createServer } from "node:http";
import { sessionRow } from "./rows.mjs";

const { subtle } = webcrypto;

export async function startFakeHub({ now = () => Date.now(), code = "K7QM2XRT" } = {}) {
  const devices = new Map();
  const nonces = new Map();
  const tokens = new Map(); // token -> {deviceId, expiresAt, expired}
  const hub = {
    sessions: new Map(),
    raw: new Map(),
    calls: [],
    signIns: 0,
    tokenTtlMs: 12 * 3_600_000,
    down: false,
    /** `(name, body) => undefined | {status, code}`: a scripted refusal for one command. */
    refuse: null,
    /** `(name, body) => void` after an accepted command. */
    onAccepted: null,
    /** Sets fields on a session; the row is rebuilt as a full contract `Session`. */
    setSession(sessionId, fields) {
      const raw = { ...(hub.raw.get(sessionId) ?? {}), ...fields };
      // A new state drops the fields derived from the old one unless the caller sets them.
      if (fields.state !== undefined || fields.live !== undefined) {
        for (const key of ["steer", "holder", "pid", "waitingFor", "activity"])
          if (!(key in fields)) delete raw[key];
      }
      hub.raw.set(sessionId, raw);
      hub.sessions.set(sessionId, sessionRow(sessionId, raw, now()));
    },
    expireTokens() {
      for (const t of tokens.values()) t.expired = true;
    },
    forgetTokens() {
      tokens.clear();
    },
    forgetDevices() {
      devices.clear();
    },
    wakes: () =>
      hub.calls.filter(
        (c) => c.name !== "pair" && String(c.body.text ?? "").includes("automatic wake-up"),
      ),
  };

  const send = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const err = (res, status, c) => send(res, status, { error: { code: c, message: c } });

  const server = createServer(async (req, res) => {
    if (hub.down) return req.socket.destroy();
    if (hub.badBody) {
      // 200 with a body that stops in the middle: a connection cut off.
      res.writeHead(200, { "content-type": "application/json" });
      return res.end('{"sessions": [');
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const path = req.url ?? "";
    try {
      if (path === "/api/v1/pair") {
        if (String(body.code).replace(/-/g, "").toUpperCase() !== code)
          return err(res, 401, "pairing_code_invalid");
        const id = `dev_${String(devices.size + 1).padStart(26, "0")}`;
        devices.set(
          id,
          await subtle.importKey(
            "jwk",
            body.publicKey,
            { name: "ECDSA", namedCurve: "P-256" },
            false,
            ["verify"],
          ),
        );
        return send(res, 200, { device: { deviceId: id } });
      }
      if (path === "/api/v1/auth/challenge") {
        if (!devices.has(body.deviceId)) return err(res, 401, "device_unknown");
        const nonce = Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString(
          "base64url",
        );
        nonces.set(nonce, body.deviceId);
        return send(res, 200, { nonce, expiresAt: new Date(now() + 60_000).toISOString() });
      }
      if (path === "/api/v1/auth/token") {
        const key = devices.get(body.deviceId);
        if (!key) return err(res, 401, "device_unknown");
        if (nonces.get(body.nonce) !== body.deviceId) return err(res, 401, "nonce_invalid");
        nonces.delete(body.nonce);
        const ok = await subtle.verify(
          { name: "ECDSA", hash: "SHA-256" },
          key,
          Buffer.from(body.signature, "base64url"),
          new TextEncoder().encode(`agent-hub/v1/auth\n${body.deviceId}\n${body.nonce}`),
        );
        if (!ok) return err(res, 401, "signature_invalid");
        hub.signIns += 1;
        const token = `tok_${hub.signIns}_${Math.random().toString(36).slice(2)}`;
        const expiresAt = now() + hub.tokenTtlMs;
        tokens.set(token, { deviceId: body.deviceId, expiresAt, expired: false });
        return send(res, 200, {
          token,
          expiresAt: new Date(expiresAt).toISOString(),
          device: { deviceId: body.deviceId },
        });
      }
      const bearer = /^Bearer (\S+)$/.exec(String(req.headers.authorization ?? ""))?.[1];
      const known = bearer ? tokens.get(bearer) : undefined;
      if (!known) return err(res, 401, "unauthenticated");
      if (known.expired || now() >= known.expiresAt) return err(res, 401, "token_expired");
      if (path === "/api/v1/snapshot")
        return send(res, 200, { sessions: [...hub.sessions.values()] });
      const name = /^\/api\/v1\/commands\/(.+)$/.exec(path)?.[1];
      if (name) {
        hub.calls.push({ name, body, at: now() });
        const scripted = hub.refuse?.(name, body);
        if (scripted) {
          return send(res, scripted.status, {
            commandId: body.commandId,
            status: "rejected",
            error: { code: scripted.code, message: scripted.code },
          });
        }
        const session = hub.sessions.get(body.sessionId);
        const reject = (status, c) =>
          send(res, status, {
            commandId: body.commandId,
            status: "rejected",
            error: { code: c, message: c },
          });
        if (!session) return reject(404, "session_not_found");
        const live = session.live && session.state !== "asleep" && session.state !== "ended";
        if (name === "sessions.sendMessage") {
          if (!live) return reject(409, "session_not_live");
        } else if (name === "sessions.continue") {
          if (live) return reject(409, "session_live");
          hub.setSession(body.sessionId, {
            state: "working",
            live: true,
            lastActivityAt: new Date(now()).toISOString(),
          });
        }
        hub.onAccepted?.(name, body);
        return send(res, 200, { commandId: body.commandId, status: "accepted", result: {} });
      }
      return err(res, 404, "not_found");
    } catch (error) {
      return err(res, 500, String(error?.message ?? error));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  hub.port = server.address().port;
  hub.baseUrl = `http://127.0.0.1:${hub.port}`;
  hub.code = code;
  hub.devices = devices;
  hub.close = () => new Promise((resolve) => server.close(resolve)).then(() => {});
  return hub;
}
