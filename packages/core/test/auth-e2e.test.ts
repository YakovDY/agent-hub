import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "node:sqlite";
import {
  AdminPairingCode,
  AuthChallengeResponse,
  AuthTokenResponse,
  DevicesCreatePairingCodeAccepted,
  ErrorEnvelope,
  ReadyFrame,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  adminRequest,
  BASE_API,
  type CoreProcess,
  freeOffset,
  startCore,
  stopCore,
  waitForMeta,
} from "./support/core-process.ts";
import { DeviceClient, fetchHttp, type HttpResult, newCommandId } from "./support/device-client.ts";

function expectError(result: HttpResult, status: number, code: string): void {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  expect(ErrorEnvelope.parse(result.body).error.code).toBe(code);
}

/** Every file under `dir`, recursively. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** No secret appears in the bytes of any file under `home`. */
function expectNoSecretIn(home: string, secrets: string[]): string[] {
  const files = filesUnder(home);
  for (const file of files) {
    const bytes = readFileSync(file);
    for (const secret of secrets) {
      expect(bytes.includes(Buffer.from(secret)), `${secret} in ${file}`).toBe(false);
    }
  }
  return files;
}

/** Signs in step by step so the test can keep the nonce and token strings. */
async function signInKeeping(client: DeviceClient, secrets: string[]): Promise<string> {
  const deviceId = client.deviceId ?? "";
  const challenge = AuthChallengeResponse.parse((await client.challengeRaw()).body);
  const response = await client.tokenRaw({
    deviceId,
    nonce: challenge.nonce,
    signature: await client.sign(deviceId, challenge.nonce),
  });
  const { token } = AuthTokenResponse.parse(response.body);
  client.token = token;
  secrets.push(challenge.nonce, token);
  return token;
}

describe("auth end to end (spawned core)", { timeout: 60_000 }, () => {
  let root: string;
  let home: string;
  let offset: number;
  const cores: CoreProcess[] = [];

  beforeEach(async () => {
    // Short path: a macOS Unix socket path is at most 103 bytes.
    root = mkdtempSync(join(tmpdir(), "ah-"));
    home = join(root, "h");
    offset = await freeOffset();
  });
  afterEach(async () => {
    for (const core of cores.splice(0)) {
      if (core.child.exitCode === null && core.child.signalCode === null) {
        core.child.kill("SIGKILL");
        await core.exit;
      }
    }
    rmSync(root, { recursive: true, force: true });
  });

  function launch(): CoreProcess {
    const core = startCore(home, offset);
    cores.push(core);
    return core;
  }

  it("pairs over the admin socket, signs in, refuses strangers, revokes, forgets tokens on restart and keeps no secret", async () => {
    const apiPort = BASE_API + offset;
    const base = `http://127.0.0.1:${apiPort}`;
    const http = fetchHttp(base);
    const sock = join(home, "admin.sock");
    const secrets: string[] = [];

    let core = launch();
    await waitForMeta(apiPort, core);
    expect(statSync(sock).isSocket()).toBe(true);
    expect(statSync(sock).mode & 0o777).toBe(0o600);

    // First device: code from the admin socket.
    const adminCode = await adminRequest(sock, "POST", "/admin/v1/pairing-codes");
    expect(adminCode.status).toBe(200);
    const first = AdminPairingCode.parse(adminCode.body);
    expect(first.url).toBe(`http://localhost:${apiPort}/pair#code=${first.code}`);
    secrets.push(first.code, first.code.replace("-", ""));
    const mac = await DeviceClient.create(http);
    await mac.pair(first.code, "Mac sidebar");
    await signInKeeping(mac, secrets);
    expect((await mac.listDevices()).map((d) => [d.name, d.current])).toEqual([
      ["Mac sidebar", true],
    ]);

    // Its event socket.
    const ws = new WebSocket(`ws://127.0.0.1:${apiPort}/api/v1/events`);
    const frames: unknown[] = [];
    const closed = new Promise<number>((resolve) =>
      ws.addEventListener("close", (e) => resolve(e.code)),
    );
    const ready = new Promise<unknown>((resolve) =>
      ws.addEventListener("message", (event) => {
        const frame = JSON.parse(String(event.data));
        frames.push(frame);
        if (frame.op === "ready") resolve(frame);
      }),
    );
    await new Promise((resolve) => ws.addEventListener("open", resolve));
    ws.send(JSON.stringify({ op: "auth", token: mac.token }));
    expect(ReadyFrame.parse(await ready).op).toBe("ready");

    // Second device: code from the first device's command.
    const created = await mac.command("devices.createPairingCode", { commandId: newCommandId() });
    const second = DevicesCreatePairingCodeAccepted.parse(created.body).result;
    secrets.push(second.code, second.code.replace("-", ""));
    const phone = await DeviceClient.create(http);
    await phone.pair(second.code, "Phone");
    await signInKeeping(phone, secrets);

    // Strangers on loopback: no header, forged bearer.
    expectError(await http({ method: "GET", url: "/api/v1/devices" }), 401, "unauthenticated");
    expectError(
      await http({ method: "GET", url: "/api/v1/devices", token: "forged" }),
      401,
      "unauthenticated",
    );

    // The phone revokes the Mac: socket 4403, token refused, challenge device_unknown.
    const macToken = mac.token ?? "";
    const revoke = await phone.command("devices.revoke", {
      commandId: newCommandId(),
      deviceId: mac.deviceId,
    });
    expect(revoke.status).toBe(200);
    expect(await closed).toBe(4403);
    expectError(await mac.listDevicesRaw(macToken), 401, "unauthenticated");
    expectError(await mac.challengeRaw(), 401, "device_unknown");

    // While the core runs, the WAL holds the latest writes: scan it too.
    const liveFiles = expectNoSecretIn(home, secrets);
    expect(liveFiles.some((file) => file.endsWith("hub.db-wal"))).toBe(true);

    // Restart: every token is gone; the device signs in again without pairing.
    const phoneToken = phone.token ?? "";
    expect(await stopCore(core)).toBe(0);
    expect(() => statSync(sock)).toThrow();
    core = launch();
    await waitForMeta(apiPort, core);
    expectError(await phone.listDevicesRaw(phoneToken), 401, "unauthenticated");
    await signInKeeping(phone, secrets);
    expect((await phone.listDevices()).map((d) => [d.name, d.current])).toEqual([["Phone", true]]);

    // A killed core leaves a stale socket file; the next start replaces it.
    await stopCore(core, "SIGKILL");
    expect(statSync(sock).isSocket()).toBe(true);
    core = launch();
    await waitForMeta(apiPort, core);
    expect((await adminRequest(sock, "GET", "/admin/v1/status")).status).toBe(200);
    expect(await stopCore(core)).toBe(0);

    // No code, nonce or token anywhere in the home: hub.db (+ WAL), backups, logs.
    expect(secrets.length).toBeGreaterThanOrEqual(10);
    const files = expectNoSecretIn(home, secrets);
    expect(files.some((file) => file.endsWith("hub.db"))).toBe(true);
    expect(files.some((file) => file.startsWith(join(home, "logs")))).toBe(true);
    const db = new Database(join(home, "hub.db"), { readOnly: true });
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      const dump = JSON.stringify(
        tables.map(({ name }) => db.prepare(`SELECT * FROM "${name}"`).all()),
      );
      for (const secret of secrets) expect(dump).not.toContain(secret);
      const devices = db.prepare("SELECT * FROM devices").all() as Array<Record<string, unknown>>;
      expect(devices).toHaveLength(1);
      expect(Object.keys(JSON.parse(String(devices[0]?.public_key_jwk))).sort()).toEqual([
        "crv",
        "kty",
        "x",
        "y",
      ]);
    } finally {
      db.close();
    }
  });
});
