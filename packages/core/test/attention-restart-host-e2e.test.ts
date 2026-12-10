/**
 * E03 story 4, criterion 3 (and the host half of 8), through a spawned dev core, a real session
 * host and the fake CLI (`[[perm]]`): a hub agent waits on a permission, the core is killed with
 * `kill -9` and restarted on the same home and ports. The host replays `ready.pending`: the
 * same `att_` id is open with `channel: host`, the fake CLI received nothing from the core
 * meanwhile, and an Allow in the hub runs the tool with the persisted input.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  AdminPairingCode,
  AttentionAnswerAccepted,
  ProjectsRegisterAccepted,
  SessionsLaunchAccepted,
  Snapshot,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  adminRequest,
  BASE_API,
  type CoreProcess,
  freeOffset,
  holdPorts,
  startCore,
  waitForMeta,
} from "./support/core-process.ts";
import { DeviceClient, fetchHttp, newCommandId } from "./support/device-client.ts";
import { createSandbox, type Sandbox } from "./support/sandbox.ts";

const FAKE_CLAUDE = fileURLToPath(
  new URL("../../session-host/test/fake-claude.mjs", import.meta.url),
);

async function until(what: string, ms: number, check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function hostLog(home: string, sessionId: string): Array<Record<string, unknown>> {
  const logs = join(home, "logs");
  return readdirSync(logs)
    .filter((name) => name.startsWith(`host-${sessionId}-`))
    .flatMap((name) => readFileSync(join(logs, name), "utf8").split("\n"))
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("a hub agent's permission across a core restart", { timeout: 90_000 }, () => {
  let root: string;
  let home: string;
  let sandbox: Sandbox;
  let recordPath: string;
  let agentsFile: string;
  let cores: CoreProcess[] = [];
  const hostPids = new Set<number>();
  let heldPorts: (() => Promise<void>) | null = null;

  beforeEach(() => {
    root = realpathSync(mkdtempSync("/tmp/ah-ar-"));
    home = join(root, "h");
    mkdirSync(home);
    sandbox = createSandbox("attention-restart-host-e2e");
    recordPath = join(root, "cli-record.json");
    agentsFile = join(root, "agents.json");
  });
  afterEach(async () => {
    await heldPorts?.();
    heldPorts = null;
    for (const pid of hostPids) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // gone
      }
    }
    hostPids.clear();
    for (const core of cores) {
      if (core.child.exitCode === null && core.child.signalCode === null) {
        core.child.kill("SIGKILL");
        await core.exit;
      }
    }
    cores = [];
    rmSync(root, { recursive: true, force: true });
    sandbox.remove();
  });

  function start(offset: number): CoreProcess {
    const core = startCore(home, offset, {
      dev: true,
      env: { FAKE_CLAUDE_RECORD: recordPath, FAKE_CLAUDE_AGENTS: agentsFile },
    });
    cores.push(core);
    return core;
  }

  async function bootFirst() {
    for (let attempt = 1; ; attempt += 1) {
      const offset = await freeOffset();
      writeFileSync(
        join(home, "config.json"),
        JSON.stringify({
          claudeBin: FAKE_CLAUDE,
          launchTimeoutMs: 15_000,
          pollBusyMs: 60_000,
          pollIdleMs: 60_000,
          swttch: { registryDir: join(root, "no-registry") },
        }),
      );
      const core = start(offset);
      try {
        await waitForMeta(BASE_API + offset, core, 15_000);
        return { core, offset };
      } catch (error) {
        if (attempt >= 3 || !String(error).includes("core exited 75")) throw error;
      }
    }
  }

  it("replays the request under the same id on channel host and Allow runs the tool", async () => {
    const { core, offset } = await bootFirst();
    const apiPort = BASE_API + offset;
    const code = AdminPairingCode.parse(
      (await adminRequest(join(home, "admin.sock"), "POST", "/admin/v1/pairing-codes")).body,
    );
    const client = await DeviceClient.create(fetchHttp(`http://127.0.0.1:${apiPort}`));
    await client.pair(code.code, "Test");
    await client.signIn();
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: sandbox.dir("proj"),
    });
    const { projectId } = ProjectsRegisterAccepted.parse(registered.body).result.project;
    const snapshot = async () =>
      Snapshot.parse(
        (await client.http({ method: "GET", url: "/api/v1/snapshot", token: client.token ?? "" }))
          .body,
      );
    const launched = await client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId,
      prompt: "[[perm]]",
    });
    expect(launched.status).toBe(200);
    const { sessionId } = SessionsLaunchAccepted.parse(launched.body).result;
    let id = "";
    await until("request opens", 10_000, async () => {
      const found = (await snapshot()).attention.find((a) => a.sessionId === sessionId);
      if (found) id = found.id;
      return found !== undefined;
    });
    const started = hostLog(home, sessionId).find((line) => line.event === "host_started");
    const spawned = hostLog(home, sessionId).find((line) => line.event === "cli_spawned");
    hostPids.add(Number(started?.pid));
    writeFileSync(
      agentsFile,
      JSON.stringify([
        {
          pid: Number(spawned?.claudePid),
          cwd: sandbox.dir("proj"),
          kind: "interactive",
          startedAt: Date.now() - 5000,
          sessionId,
        },
      ]),
    );

    core.child.kill("SIGKILL");
    await core.exit;
    heldPorts = await holdPorts(offset);
    const commandsBefore = hostLog(home, sessionId).filter((l) => l.event === "command").length;
    await heldPorts();
    heldPorts = null;
    const restarted = start(offset);
    await waitForMeta(apiPort, restarted, 15_000);
    await client.signIn();

    await until("the request is back on channel host", 5000, async () => {
      const found = (await snapshot()).attention.find((a) => a.id === id);
      return found?.state === "open" && found.channel === "host" && found.answerable;
    });
    // The row came back from the store at boot, not as a new request.
    const coreLines = readdirSync(join(home, "logs"))
      .filter((name) => name.startsWith("core-"))
      .flatMap((name) => readFileSync(join(home, "logs", name), "utf8").split("\n"));
    expect(coreLines.some((line) => line.includes('"attention_boot_reloaded"'))).toBe(true);
    expect(coreLines.some((line) => line.includes('"attention_boot_swept"'))).toBe(false);
    // Recovery sent the host nothing, and the CLI got no answer.
    expect(hostLog(home, sessionId).filter((l) => l.event === "command")).toHaveLength(
      commandsBefore,
    );
    expect(existsSync(`${recordPath}.answers`)).toBe(false);

    const result = await client.command("attention.answer", {
      commandId: newCommandId(),
      attentionId: id,
      behavior: "allow",
    });
    expect(result.status).toBe(200);
    expect(AttentionAnswerAccepted.parse(result.body).result.attention).toMatchObject({
      id,
      state: "answered_in_hub",
      channel: "host",
    });
    await until("the fake CLI recorded the answer", 10_000, () =>
      existsSync(`${recordPath}.answers`),
    );
    const recorded = readFileSync(`${recordPath}.answers`, "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as { behavior: string; updatedInput: unknown });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      behavior: "allow",
      updatedInput: { command: "touch fake-perm.txt" },
    });

    // The resolved row keeps neither the detail nor the input (AD-18).
    const db = new DatabaseSync(join(home, "hub.db"), { readOnly: true });
    try {
      expect(
        db.prepare("SELECT detail_json, input_json FROM attention_requests WHERE id = ?").get(id),
      ).toEqual({ detail_json: null, input_json: null });
    } finally {
      db.close();
    }
  });
});
