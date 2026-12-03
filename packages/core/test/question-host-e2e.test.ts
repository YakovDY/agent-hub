/**
 * E03 story 3, criterion 3, through a spawned dev core, the session host built from source and
 * the fake CLI (`[[ask]]`): the hub-launched agent's AskUserQuestion opens as `kind: question`,
 * the hub answers it, and the fake CLI receives `updatedInput` = its input plus the hub's
 * `answers` and ends the turn with that label. Same setup as `launch-e2e.test.ts`.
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
import { fileURLToPath } from "node:url";
import {
  AdminPairingCode,
  Attention,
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

describe("a hub-launched agent's question through a spawned core", { timeout: 90_000 }, () => {
  let root: string;
  let home: string;
  let sandbox: Sandbox;
  let core: CoreProcess | null = null;
  let recordPath: string;

  function loggedHostPids(): number[] {
    const logs = join(home, "logs");
    return readdirSync(logs)
      .filter((name) => name.startsWith("core-"))
      .flatMap((name) => readFileSync(join(logs, name), "utf8").split("\n"))
      .flatMap((line) => {
        if (!line.includes('"host_spawned"')) return [];
        const pid = (JSON.parse(line) as { hostPid?: number }).hostPid;
        return typeof pid === "number" ? [pid] : [];
      });
  }

  beforeEach(() => {
    root = realpathSync(mkdtempSync("/tmp/ah-qh-"));
    home = join(root, "h");
    mkdirSync(home);
    sandbox = createSandbox("question-host-e2e");
    recordPath = join(root, "cli-record.json");
  });
  afterEach(async () => {
    for (const pid of existsSync_logs() ? loggedHostPids() : []) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // gone
      }
    }
    if (core && core.child.exitCode === null && core.child.signalCode === null) {
      core.child.kill("SIGKILL");
      await core.exit;
    }
    core = null;
    rmSync(root, { recursive: true, force: true });
    sandbox.remove();
  });

  function existsSync_logs(): boolean {
    try {
      readdirSync(join(home, "logs"));
      return true;
    } catch {
      return false;
    }
  }

  async function bootOnce() {
    const offset = await freeOffset();
    const apiPort = BASE_API + offset;
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        claudeBin: FAKE_CLAUDE,
        launchTimeoutMs: 15_000,
        swttch: { registryDir: join(root, "no-registry") },
      }),
    );
    core = startCore(home, offset, { dev: true, env: { FAKE_CLAUDE_RECORD: recordPath } });
    await waitForMeta(apiPort, core, 15_000);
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
    return { client, projectId };
  }

  async function boot() {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await bootOnce();
      } catch (error) {
        if (attempt >= 3 || !String(error).includes("core exited 75")) throw error;
      }
    }
  }

  it("opens kind question, takes the answer and the CLI continues with it", async () => {
    const { client, projectId } = await boot();
    const launched = await client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId,
      prompt: "ask [[ask]]",
    });
    expect(launched.status).toBe(200);
    const { sessionId } = SessionsLaunchAccepted.parse(launched.body).result;
    const snapshot = async () =>
      Snapshot.parse(
        (await client.http({ method: "GET", url: "/api/v1/snapshot", token: client.token ?? "" }))
          .body,
      );
    let id = "";
    await until("question opens", 10_000, async () => {
      const found = (await snapshot()).attention.find((a) => a.sessionId === sessionId);
      if (found) id = found.id;
      return found !== undefined;
    });
    const snap = await snapshot();
    expect(snap.attention[0]).toMatchObject({
      kind: "question",
      toolName: "AskUserQuestion",
      channel: "host",
      answerable: true,
    });
    expect(JSON.stringify(snap)).not.toContain("Pick one?");
    const read = Attention.parse(
      (
        await client.http({
          method: "GET",
          url: `/api/v1/attention/${id}`,
          token: client.token ?? "",
        })
      ).body,
    );
    const label = read.detail?.questions[0]?.options[1]?.label;
    expect(read.detail?.questions[0]?.question).toBe("Pick one?");
    expect(label).toBe("B");

    const answers = { "Pick one?": label as string };
    const result = await client.command("attention.answer", {
      commandId: newCommandId(),
      attentionId: id,
      behavior: "allow",
      answers,
    });
    expect(result.status).toBe(200);
    expect(AttentionAnswerAccepted.parse(result.body).result.attention).toMatchObject({
      state: "answered_in_hub",
      decision: "allow",
    });

    const readRecorded = () =>
      existsSync(`${recordPath}.answers`)
        ? readFileSync(`${recordPath}.answers`, "utf8")
            .split("\n")
            .filter((line) => line.length > 0)
        : [];
    await until("the fake CLI recorded the answer", 10_000, () => readRecorded().length === 1);
    const recorded = readRecorded().map(
      (line) => JSON.parse(line) as { behavior: string; updatedInput: Record<string, unknown> },
    );
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.behavior).toBe("allow");
    expect(recorded[0]?.updatedInput.answers).toEqual(answers);
    expect(recorded[0]?.updatedInput.questions).toEqual([
      { question: "Pick one?", options: [{ label: "A" }, { label: "B" }] },
    ]);
    // The fake CLI's tool result is `allowed ${JSON.stringify(updatedInput)}`: it carries "B".
    expect(`allowed ${JSON.stringify(recorded[0]?.updatedInput)}`).toContain(
      '"answers":{"Pick one?":"B"}',
    );
    // Its turn ends: the session leaves `waiting`.
    await until("turn ended", 10_000, async () => {
      const found = (await snapshot()).sessions.find((s) => s.sessionId === sessionId);
      return found !== undefined && found.state !== "waiting" && found.state !== "working";
    });
    const stop = await client.command("sessions.stop", { commandId: newCommandId(), sessionId });
    expect(stop.status).toBe(200);
  });
});
