/**
 * FB-94: the wire of a hub with Claude alone, byte for byte against a recorded fixture: a real
 * core from sources, the real session host and the fake CLI. Snapshot, launch, history,
 * conversation, listings, a refused continue and the snapshot after a restart. Only what changes
 * from run to run is replaced (ids, times, folders, ports, pids). `AGENT_HUB_RECORD_WIRE=1`
 * records the fixture again; do that only for an intended change of the wire.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AdminPairingCode,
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
  startCore,
  stopCore,
  waitForMeta,
} from "./support/core-process.ts";
import { DeviceClient, fetchHttp, newCommandId } from "./support/device-client.ts";
import { createSandbox, type Sandbox } from "./support/sandbox.ts";

const FAKE_CLAUDE = fileURLToPath(
  new URL("../../session-host/test/fake-claude.mjs", import.meta.url),
);
const FIXTURE = fileURLToPath(new URL("./fixtures/wire-claude.txt", import.meta.url));
const OLD_SESSION = "0d5b2c1e-4f3a-4c8e-9a1b-2e7f6d5c4b3a";
const TERMINAL_SESSION = "7a1f9e2d-3b4c-4d5e-8f6a-1b2c3d4e5f60";

async function until(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** A past session as Claude Code stores it: what the history and the conversation read. */
function writeTranscript(home: string, cwd: string): void {
  const dir = join(home, "claude-profile", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const common = { sessionId: OLD_SESSION, cwd, timestamp: at, version: "2.1.335" };
  const lines = [
    {
      ...common,
      type: "user",
      uuid: "11111111-1111-4111-8111-111111111111",
      parentUuid: null,
      isSidechain: false,
      message: { role: "user", content: "An earlier question" },
    },
    {
      ...common,
      type: "assistant",
      uuid: "22222222-2222-4222-8222-222222222222",
      parentUuid: "11111111-1111-4111-8111-111111111111",
      isSidechain: false,
      message: {
        role: "assistant",
        model: "fake-model",
        content: [{ type: "text", text: "An earlier answer" }],
      },
    },
  ];
  writeFileSync(
    join(dir, `${OLD_SESSION}.jsonl`),
    lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
  );
}

/** Replaces what differs between runs; everything else, key order included, is kept. */
function normalize(text: string, folders: ReadonlyArray<[string, string]>): string {
  let out = text;
  for (const [path, name] of folders) out = out.replaceAll(path, name);
  const ids = new Map<string, string>();
  const named = (value: string, kind: string): string => {
    const held = ids.get(value);
    if (held !== undefined) return held;
    const name = `<${kind}-${ids.size + 1}>`;
    ids.set(value, name);
    return name;
  };
  return (
    out
      // FB-126: the computer's own name is this machine's, and newer than the recording. First:
      // GitHub's Macs are named by a UUID, which would count as an id.
      .replace(/"deviceName":"[^"]*","deviceNameCustom":(true|false),/g, "")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m) =>
        named(m, "uuid"),
      )
      .replace(/\b([a-z]+)_[0-9A-HJKMNP-TV-Z]{26}\b/g, (m, prefix) => named(m, prefix))
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, "<time>")
      .replace(/"(pid|hostPid|bytes|ms)":\d+/g, '"$1":0')
      .replace(/"coreId":"[^"]+"/g, '"coreId":"<core>"')
      .replace(/"os":"[^"]+"/g, '"os":"<os>"')
      // Swttch is asked on macOS only, where the fixture was recorded; elsewhere it is off.
      .replace(process.platform === "darwin" ? /$^/ : /"swttch":"disabled"/g, '"swttch":"absent"')
      // How many events and polls happened by the read depends on timing.
      .replace(/"seq":\d+/g, '"seq":0')
      .replace(/"lastPollAt":(null|"<time>")/g, '"lastPollAt":"<poll>"')
      .replace(/"(nextCursor|cursor|etag|revision)":"[^"]+"/g, '"$1":"<$1>"')
  );
}

describe("the wire of a hub with Claude alone (FB-94)", { timeout: 120_000 }, () => {
  let root: string;
  let home: string;
  let sandbox: Sandbox;
  let core: CoreProcess | null = null;

  beforeEach(() => {
    root = realpathSync(mkdtempSync("/tmp/ah-wc-"));
    home = join(root, "h");
    mkdirSync(home);
    sandbox = createSandbox("wire-claude");
  });
  afterEach(async () => {
    if (core && core.child.exitCode === null && core.child.signalCode === null) {
      core.child.kill("SIGKILL");
      await core.exit;
    }
    core = null;
    // Session hosts outlive their core: end the ones this test started.
    for (const name of readdirSync(join(home, "logs")).filter((n) => n.startsWith("core-"))) {
      for (const line of readFileSync(join(home, "logs", name), "utf8").split("\n")) {
        const pid = line.includes('"host_spawned"')
          ? (JSON.parse(line) as { hostPid?: number }).hostPid
          : undefined;
        if (pid === undefined) continue;
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // gone
        }
      }
    }
    rmSync(root, { recursive: true, force: true });
    sandbox.remove();
  });

  it("is byte for byte the recorded one", async () => {
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        claudeBin: FAKE_CLAUDE,
        launchTimeoutMs: 15_000,
        swttch: { registryDir: join(root, "no-registry") },
        // No remote origin and a fixed poll: nothing of this computer enters the wire.
        updates: { check: false },
      }),
    );
    const offset = await freeOffset();
    const apiPort = BASE_API + offset;
    const boot = async () => {
      core = startCore(home, offset, {
        dev: true,
        env: { CLAUDECODE: "" },
      });
      await waitForMeta(apiPort, core, 20_000);
    };
    await boot();
    const code = AdminPairingCode.parse(
      (await adminRequest(join(home, "admin.sock"), "POST", "/admin/v1/pairing-codes")).body,
    );
    const client = await DeviceClient.create(fetchHttp(`http://127.0.0.1:${apiPort}`));
    await client.pair(code.code, "Test");
    await client.signIn();
    const record: Record<string, unknown> = {};
    const get = async (url: string) => {
      const answer = await client.http({ method: "GET", url, token: client.token ?? "" });
      return { status: answer.status, body: answer.body };
    };
    const snapshot = async () => Snapshot.parse((await get("/api/v1/snapshot")).body);

    const project = sandbox.dir("proj");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: project,
    });
    const { projectId } = ProjectsRegisterAccepted.parse(registered.body).result.project;
    writeTranscript(home, project);
    record.empty = await get("/api/v1/snapshot");

    const launched = await client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId,
      prompt: "Hello",
      title: "Wire launch",
      model: "fake-model",
      effort: "high",
    });
    const { sessionId } = SessionsLaunchAccepted.parse(launched.body).result;
    await until("launched turn ended", async () => {
      const found = (await snapshot()).sessions.find((s) => s.sessionId === sessionId);
      return found?.state === "idle" && Boolean(found.lastTurnEndAt);
    });
    record.launch = { status: launched.status, sessionId };
    // A switch makes model and effort, composed from the hub's records, part of the wire.
    const switched = await client.command("sessions.setModel", {
      commandId: newCommandId(),
      sessionId,
      model: "fake-other-model",
    });
    await until("switched", async () => {
      const found = (await snapshot()).sessions.find((s) => s.sessionId === sessionId);
      return found?.model?.value === "fake-other-model";
    });
    record.switched = switched.status;

    const hookToken = readFileSync(join(home, "hook.token"), "utf8").trim().split(" ").at(-1);
    await new Promise<void>((resolve, reject) => {
      const request = httpRequest(
        {
          socketPath: join(home, "hook.sock"),
          method: "POST",
          path: "/hook/v1/UserPromptSubmit",
          headers: { authorization: `Bearer ${hookToken}`, "x-agent-hub-pid": `${process.pid}` },
        },
        (response) => {
          response.resume();
          response.on("end", resolve);
        },
      );
      request.on("error", reject);
      request.end(
        JSON.stringify({
          hook_event_name: "UserPromptSubmit",
          session_id: TERMINAL_SESSION,
          cwd: project,
          prompt: "Typed in a terminal",
        }),
      );
    });
    await until("terminal session", async () =>
      (await snapshot()).sessions.some((s) => s.sessionId === TERMINAL_SESSION),
    );

    record.live = await get("/api/v1/snapshot");
    record.history = await get(`/api/v1/projects/${projectId}/history`);
    record.conversation = await get(`/api/v1/sessions/${OLD_SESSION}/conversation`);
    record.commands = await get(`/api/v1/projects/${projectId}/commands`);
    record.models = await get(`/api/v1/projects/${projectId}/models`);
    const refused = await client.command("sessions.continue", {
      commandId: newCommandId(),
      sessionId: "9b9b9b9b-9b9b-4b9b-8b9b-9b9b9b9b9b9b",
      text: "Anyone there?",
    });
    record.refused = { status: refused.status, body: refused.body };

    expect(await stopCore(core as unknown as CoreProcess)).toBe(0);
    await boot();
    await client.signIn();
    await until("the host linked again", async () => {
      const found = (await snapshot()).sessions.find((s) => s.sessionId === sessionId);
      return found?.holder === "host";
    });
    record.restarted = await get("/api/v1/snapshot");

    // Sessions come in the order they were first seen: stable here.
    const wire = `${normalize(JSON.stringify(record), [
      [project, "<project>"],
      [sandbox.root, "<sandbox>"],
      [root, "<root>"],
    ])}\n`;
    if (process.env.AGENT_HUB_RECORD_WIRE === "1") writeFileSync(FIXTURE, wire);
    expect(wire).toBe(readFileSync(FIXTURE, "utf8"));
  });

  it("with Claude taken out of `providers`: its sessions sleep and nothing launches", async () => {
    const offset = await freeOffset();
    const apiPort = BASE_API + offset;
    const boot = async (config: Record<string, unknown>) => {
      writeFileSync(join(home, "config.json"), JSON.stringify(config));
      core = startCore(home, offset, { dev: true, env: { CLAUDECODE: "" } });
      await waitForMeta(apiPort, core, 20_000);
    };
    await boot({
      claudeBin: FAKE_CLAUDE,
      launchTimeoutMs: 15_000,
      swttch: { registryDir: join(root, "no-registry") },
      updates: { check: false },
    });
    const code = AdminPairingCode.parse(
      (await adminRequest(join(home, "admin.sock"), "POST", "/admin/v1/pairing-codes")).body,
    );
    const client = await DeviceClient.create(fetchHttp(`http://127.0.0.1:${apiPort}`));
    await client.pair(code.code, "Test");
    await client.signIn();
    const snapshot = async () =>
      Snapshot.parse(
        (await client.http({ method: "GET", url: "/api/v1/snapshot", token: client.token ?? "" }))
          .body,
      );
    const project = sandbox.dir("proj");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: project,
    });
    const { projectId } = ProjectsRegisterAccepted.parse(registered.body).result.project;
    const launched = await client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId,
      prompt: "Hello",
    });
    const { sessionId } = SessionsLaunchAccepted.parse(launched.body).result;
    expect(await stopCore(core as unknown as CoreProcess)).toBe(0);

    await boot({ configVersion: 2, providers: [], updates: { check: false } });
    await client.signIn();
    const after = await snapshot();
    expect(after.providers).toEqual([]);
    expect(after.sessions.find((s) => s.sessionId === sessionId)).toMatchObject({
      live: false,
      state: "asleep",
    });
    const refused = await client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId,
      prompt: "Hello",
    });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.status).toBeLessThan(500);
    const history = await client.http({
      method: "GET",
      url: `/api/v1/projects/${projectId}/history`,
      token: client.token ?? "",
    });
    expect(history.status).toBe(200);
    expect(await stopCore(core as unknown as CoreProcess)).toBe(0);

    // Back again, this time by path: the same plugin, and the host's session is live again.
    await boot({
      configVersion: 2,
      providers: [fileURLToPath(new URL("../../provider-claude/src/plugin.ts", import.meta.url))],
      claudeBin: FAKE_CLAUDE,
      swttch: { registryDir: join(root, "no-registry") },
      updates: { check: false },
    });
    await client.signIn();
    await until("the host linked again", async () => {
      const found = (await snapshot()).sessions.find((s) => s.sessionId === sessionId);
      return found?.live === true && found.holder === "host";
    });
  });
});
