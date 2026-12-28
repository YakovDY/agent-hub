import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReadyFrame } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BASE_API,
  type CoreProcess,
  freeOffset,
  startCore,
  stopCore,
  waitForMeta,
} from "../../core/test/support/core-process.ts";
import { DeviceClient, fetchHttp, newCommandId } from "../../core/test/support/device-client.ts";
import { pairCommand } from "../src/commands/pair.ts";
import { CODE_PATTERN, runCli } from "./support.ts";

function pairingCodesLogged(home: string): number {
  const dir = join(home, "logs");
  if (!existsSync(dir)) return 0;
  return readdirSync(dir)
    .flatMap((name) => readFileSync(join(dir, name), "utf8").split("\n"))
    .filter((line) => line.includes('"pairing_code_created"')).length;
}

describe("agent-hub pair", { timeout: 60_000 }, () => {
  let root: string;
  let home: string;
  let offset: number;
  let core: CoreProcess | null = null;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "ah-"));
    home = join(root, "h");
    offset = await freeOffset();
  });
  afterEach(async () => {
    if (core && core.child.exitCode === null && core.child.signalCode === null) {
      core.child.kill("SIGKILL");
      await core.exit;
    }
    core = null;
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("without a TTY exits 2 and prints no code (and asks the core for none)", async () => {
    core = startCore(home, offset);
    await waitForMeta(BASE_API + offset, core);
    const result = await runCli(["pair"], { home, tty: false });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(`${result.stdout}${result.stderr}`.match(CODE_PATTERN)).toBeNull();
    expect(result.stderr).toContain("TTY");
    expect(pairingCodesLogged(home)).toBe(0);

    const outs: string[] = [];
    expect(
      await pairCommand({ out: (t) => outs.push(t), err: (t) => outs.push(t), isTty: false }),
    ).toBe(2);
    expect(outs.join("").match(CODE_PATTERN)).toBeNull();
  });

  it("exits 1 when the core is not running", async () => {
    const result = await runCli(["pair"], { home, tty: true });
    expect(result.status).toBe(1);
    expect(result.stdout.match(CODE_PATTERN)).toBeNull();
  });

  it("prints a code, its URL and a QR under a pseudo-TTY; a WebCrypto client pairs, signs in, is revoked", async () => {
    const apiPort = BASE_API + offset;
    core = startCore(home, offset);
    await waitForMeta(apiPort, core);

    const result = await runCli(["pair"], { home, tty: true });
    expect(result.status, result.stderr + result.stdout).toBe(0);
    const code = result.stdout.match(CODE_PATTERN)?.[0] ?? "";
    expect(code).not.toBe("");
    expect(result.stdout).toContain(`http://localhost:${apiPort}/pair#code=${code}`);
    expect(result.stdout).toMatch(/[▀▄█]/); // terminal QR (half blocks)

    const http = fetchHttp(`http://127.0.0.1:${apiPort}`);
    const mac = await DeviceClient.create(http);
    await mac.pair(code, "Mac sidebar");
    await mac.signIn();

    const ws = new WebSocket(`ws://127.0.0.1:${apiPort}/api/v1/events`);
    const closed = new Promise<number>((resolve) =>
      ws.addEventListener("close", (e) => resolve(e.code)),
    );
    const ready = new Promise<unknown>((resolve) =>
      ws.addEventListener("message", (event) => {
        const frame = JSON.parse(String(event.data));
        if (frame.op === "ready") resolve(frame);
      }),
    );
    await new Promise((resolve) => ws.addEventListener("open", resolve));
    ws.send(JSON.stringify({ op: "auth", token: mac.token }));
    expect(ReadyFrame.parse(await ready).op).toBe("ready");

    const devices = await mac.listDevices();
    expect(devices.find((d) => d.current)?.deviceId).toBe(mac.deviceId);

    // Another device, paired with a code the Mac asks for, revokes the Mac.
    const created = await mac.command("devices.createPairingCode", { commandId: newCommandId() });
    const phone = await DeviceClient.create(http);
    await phone.pair((created.body as { result: { code: string } }).result.code, "Phone");
    await phone.signIn();
    const revoke = await phone.command("devices.revoke", {
      commandId: newCommandId(),
      deviceId: mac.deviceId,
    });
    expect(revoke.status).toBe(200);
    expect(await closed).toBe(4403);
    const challenge = await mac.challengeRaw();
    expect(challenge.status).toBe(401);
    expect((challenge.body as { error: { code: string } }).error.code).toBe("device_unknown");

    expect(await stopCore(core)).toBe(0);
  });

  it("pair --remote prints the tunnel link (/pair or /m/pair); without remoteOrigin it is refused; mismatched redemptions look like wrong codes", async () => {
    const apiPort = BASE_API + offset;
    // No remoteOrigin: refused with a clear message, exit 1.
    core = startCore(home, offset);
    await waitForMeta(apiPort, core);
    const refused = await runCli(["pair", "--remote"], { home, tty: true });
    expect(refused.status).toBe(1);
    expect(refused.stdout.match(CODE_PATTERN)).toBeNull();
    expect(refused.stderr + refused.stdout).toContain("set-origin");
    expect(await stopCore(core)).toBe(0);

    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, "config.json"),
      '{"remoteOrigin":"https://desk.e2e-tailnet.ts.net"}\n',
    );
    core = startCore(home, offset);
    const meta = await waitForMeta(apiPort, core);
    expect(meta.remoteOrigin).toBe("https://desk.e2e-tailnet.ts.net");

    const desktop = await runCli(["pair", "--remote"], { home, tty: true });
    expect(desktop.status, desktop.stderr + desktop.stdout).toBe(0);
    const remoteCode = desktop.stdout.match(CODE_PATTERN)?.[0] ?? "";
    expect(desktop.stdout).toContain(`https://desk.e2e-tailnet.ts.net/pair#code=${remoteCode}`);

    const phone = await runCli(["pair", "--remote", "--phone"], { home, tty: true });
    const phoneCode = phone.stdout.match(CODE_PATTERN)?.[0] ?? "";
    expect(phone.stdout).toContain(`https://desk.e2e-tailnet.ts.net/m/pair#code=${phoneCode}`);

    const local = await runCli(["pair"], { home, tty: true });
    expect(local.stdout).toContain(`http://localhost:${apiPort}/pair#code=`);

    // A remote code on localhost is exactly a wrong code.
    const http = fetchHttp(`http://127.0.0.1:${apiPort}`);
    const client = await DeviceClient.create(http);
    const mismatch = await client.pairRaw(remoteCode);
    expect(mismatch.status).toBe(401);
    expect((mismatch.body as { error: { code: string } }).error.code).toBe("pairing_code_invalid");

    expect((await runCli(["pair", "--phone"], { home, tty: true })).status).toBe(2);
    expect(await stopCore(core)).toBe(0);
  });
});
