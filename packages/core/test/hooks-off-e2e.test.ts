/**
 * FB-107: a hub that knows it gets no hooks says so in the snapshot (the `hooks-off` notice of
 * the Claude plugin), and takes the notice back by itself once the hook script is there again.
 */
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AdminPairingCode, Snapshot } from "@agent-hub/contract";
import { afterEach, beforeEach, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
import {
  adminRequest,
  BASE_API,
  type CoreProcess,
  freeOffset,
  startCore,
  waitForMeta,
} from "./support/core-process.ts";
import { DeviceClient, fetchHttp } from "./support/device-client.ts";

const gated = posixOnly("sh claude stub, POSIX modes");
const SHIM = fileURLToPath(new URL("../../hook-shim/agent-hub-hook", import.meta.url));

gated.describe("hooks-off in a spawned core", { timeout: 60_000 }, () => {
  let root: string;
  let home: string;
  let core: CoreProcess | null = null;

  beforeEach(() => {
    // Short path: a macOS Unix socket path is at most 103 bytes.
    root = mkdtempSync(join(tmpdir(), "ah-"));
    home = join(root, "h");
  });
  afterEach(async () => {
    if (core && core.child.exitCode === null && core.child.signalCode === null) {
      core.child.kill("SIGKILL");
      await core.exit;
    }
    core = null;
    rmSync(root, { recursive: true, force: true });
  });

  /** Starts the core; the answer waits until the notice is there (or is gone). */
  async function hub(): Promise<(there: boolean) => Promise<void>> {
    const offset = await freeOffset();
    const apiPort = BASE_API + offset;
    const fakeClaude = join(root, "claude");
    writeFileSync(fakeClaude, "#!/bin/sh\necho '[]'\n");
    chmodSync(fakeClaude, 0o755);
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        claudeBin: fakeClaude,
        // Never the real Swttch registry.
        swttch: { registryDir: join(root, "no-registry") },
      }),
    );
    core = startCore(home, offset);
    await waitForMeta(apiPort, core);
    const code = AdminPairingCode.parse(
      (await adminRequest(join(home, "admin.sock"), "POST", "/admin/v1/pairing-codes")).body,
    );
    const client = await DeviceClient.create(fetchHttp(`http://127.0.0.1:${apiPort}`));
    await client.pair(code.code, "Test");
    await client.signIn();
    const notices = async () => {
      const response = await client.http({
        method: "GET",
        url: "/api/v1/snapshot",
        token: client.token ?? "",
      });
      return (Snapshot.parse(response.body).providers ?? []).flatMap((p) =>
        p.notices.map((notice) => notice.code),
      );
    };
    const until = async (there: boolean) => {
      const deadline = Date.now() + 25_000;
      while ((await notices()).includes("hooks-off") !== there) {
        if (Date.now() > deadline) throw new Error(`hooks-off never became ${there}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    };
    return until;
  }

  it("says that the installed hook script is missing, and stops saying it when it is back", async () => {
    mkdirSync(home, { recursive: true });
    // What `agent-hub install` leaves: its manifest; the script itself is gone.
    writeFileSync(
      join(home, "install-manifest.json"),
      JSON.stringify({
        preSha256: null,
        postSha256: "x",
        backupPath: null,
        settingsWasAbsent: true,
        events: [],
      }),
    );

    const until = await hub();
    await until(true);
    mkdirSync(join(home, "bin"), { recursive: true });
    copyFileSync(SHIM, join(home, "bin", "agent-hub-hook"));
    chmodSync(join(home, "bin", "agent-hub-hook"), 0o755);
    await until(false);
  });

  it("a hub that cannot make its hook socket starts all the same, and says so", async () => {
    // A folder where the socket belongs. No install manifest: this cause needs none.
    mkdirSync(join(home, "hook.sock"), { recursive: true });
    const until = await hub();
    await until(true);
  });
});
