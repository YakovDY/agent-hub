/**
 * FB-94 B1: the command path of a hub with Claude alone, recorded before sending, launching,
 * continuing, model and effort moved onto the provider protocol, and compared with it since. A
 * real core from sources, the real session host and the fake CLI. Recorded: every command's
 * answer, what the CLI got (arguments, messages, control requests), the hub's own records
 * (`hub_messages`, answer and turn metrics, uploads) and the conversation's marks. Hooks are
 * posted as Claude Code would send them for the text the CLI received.
 * `AGENT_HUB_RECORD_COMMANDS=1` records again; do that only for an intended change.
 */
import { createHash } from "node:crypto";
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
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { AdminPairingCode, ProjectsRegisterAccepted, Snapshot } from "@agent-hub/contract";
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
const FIXTURE = fileURLToPath(new URL("./fixtures/command-parity.txt", import.meta.url));
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

async function until(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : (content as Array<{ type: string; text?: string }>)
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("");

describe("the command path of a hub with Claude alone (FB-94 B1)", { timeout: 180_000 }, () => {
  let root: string;
  let home: string;
  let sandbox: Sandbox;
  let core: CoreProcess | null = null;

  beforeEach(() => {
    root = realpathSync(mkdtempSync("/tmp/ah-cp-"));
    home = join(root, "h");
    mkdirSync(home);
    sandbox = createSandbox("command-parity");
  });
  afterEach(async () => {
    if (core && core.child.exitCode === null && core.child.signalCode === null) {
      core.child.kill("SIGKILL");
      await core.exit;
    }
    core = null;
    const logs = join(home, "logs");
    for (const name of existsSync(logs) ? readdirSync(logs) : []) {
      if (!name.startsWith("core-")) continue;
      for (const line of readFileSync(join(logs, name), "utf8").split("\n")) {
        if (!line.includes('"host_spawned"')) continue;
        const pid = (JSON.parse(line) as { hostPid?: number }).hostPid;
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

  it("is the recorded one", async () => {
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        claudeBin: FAKE_CLAUDE,
        launchTimeoutMs: 6_000,
        swttch: { registryDir: join(root, "no-registry") },
        updates: { check: false },
      }),
    );
    const cliLog = join(root, "cli.jsonl");
    const cliRecord = join(root, "cli-record.json");
    const offset = await freeOffset();
    const apiPort = BASE_API + offset;
    const boot = async () => {
      core = startCore(home, offset, {
        dev: true,
        env: { CLAUDECODE: "", FAKE_CLAUDE_LOG: cliLog, FAKE_CLAUDE_RECORD: cliRecord },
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

    const steps: unknown[] = [];
    const contents: string[] = [];
    let cliRead = 0;
    /** What the CLI got since the last call (listing runs' own control requests left out). */
    const cli = (): unknown[] => {
      const lines = existsSync(cliLog)
        ? readFileSync(cliLog, "utf8").split("\n").filter(Boolean)
        : [];
      const fresh = lines.slice(cliRead).map((line) => JSON.parse(line) as Record<string, unknown>);
      cliRead = lines.length;
      const out: unknown[] = [];
      for (const entry of fresh) {
        if ("user" in entry) {
          contents.push(textOf(entry.user));
          out.push(entry);
          continue;
        }
        const control = entry.control as { subtype?: string };
        if (/^(set_model|interrupt|apply_flag_settings|set_)/.test(control.subtype ?? "")) {
          out.push(entry);
        }
      }
      return out;
    };
    const argv = (): string[] => {
      const all = (JSON.parse(readFileSync(cliRecord, "utf8")) as { argv: string[] }).argv;
      const out: string[] = [];
      for (const [i, arg] of all.entries()) {
        if (/^--(model|effort|permission-mode|add-dir|session-id|resume)(=|$)/.test(arg)) {
          out.push(arg.includes("=") ? arg : `${arg} ${all[i + 1]}`);
        }
      }
      return out.sort();
    };

    const get = async (url: string) =>
      (await client.http({ method: "GET", url, token: client.token ?? "" })).body;
    const snapshot = async () => Snapshot.parse(await get("/api/v1/snapshot"));
    const sessionOf = async (sessionId: string) =>
      (await snapshot()).sessions.find((s) => s.sessionId === sessionId);
    const settled = (sessionId: string, state: string) =>
      until(`${state} after ${JSON.stringify(steps.at(-1))}`, async () => {
        return (await sessionOf(sessionId))?.state === state;
      });
    const shown = async (sessionId: string) => {
      // The host's settings report follows the turn: it is given the time to arrive.
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const s = await sessionOf(sessionId);
      return s === undefined
        ? null
        : {
            state: s.state,
            live: s.live,
            holder: s.holder,
            title: s.title,
            model: s.model ?? null,
            effort: s.effort ?? null,
            effortSource: s.effortSource ?? null,
          };
    };
    const run = async (name: string, command: string, body: Record<string, unknown>) => {
      const answer = await client.command(command, body);
      const result = (answer.body as { result?: Record<string, unknown> }).result;
      const kept =
        result === undefined
          ? answer.body
          : {
              ...(answer.body as object),
              // `agentMessageId` (FB-120) is newer than the record.
              result: { ...result, session: undefined, agentMessageId: undefined },
            };
      steps.push({ step: name, status: answer.status, body: kept });
      // Under load the CLI reads a delivered text later than the command is answered.
      const text = (body.text ?? body.prompt) as string | undefined;
      if (answer.status === 200 && text) {
        const wanted = JSON.stringify(text).slice(1, -1);
        await until(`${name}: at the CLI`, () =>
          existsSync(cliLog) ? readFileSync(cliLog, "utf8").includes(wanted) : false,
        );
      }
      return { answer, result };
    };
    const upload = async (name: string, bytes: Buffer, sessionId?: string): Promise<string> => {
      const response = await fetch(
        `http://127.0.0.1:${apiPort}/api/v1/uploads${sessionId ? `?sessionId=${sessionId}` : ""}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${client.token}`,
            "content-type": "application/octet-stream",
            "x-upload-name": name,
          },
          body: new Uint8Array(bytes),
        },
      );
      const body = (await response.json()) as { uploadId?: string; upload?: { uploadId: string } };
      const id = body.uploadId ?? body.upload?.uploadId;
      if (id === undefined) throw new Error(`upload answered ${response.status}`);
      return id;
    };
    const hook = async (event: string, sessionId: string, more: Record<string, unknown>) => {
      const token = readFileSync(join(home, "hook.token"), "utf8").trim().split(" ").at(-1);
      const pid = (JSON.parse(readFileSync(cliRecord, "utf8")) as { pid: number }).pid;
      await new Promise<void>((resolve, reject) => {
        const request = httpRequest(
          {
            socketPath: join(home, "hook.sock"),
            method: "POST",
            path: `/hook/v1/${event}`,
            headers: { authorization: `Bearer ${token}`, "x-agent-hub-pid": `${pid}` },
          },
          (response) => {
            response.resume();
            response.on("end", resolve);
          },
        );
        request.on("error", reject);
        request.end(
          JSON.stringify({ hook_event_name: event, session_id: sessionId, cwd: project, ...more }),
        );
      });
    };
    const dbFile = () => {
      const name = readdirSync(home).find((file) => /\.(db|sqlite)$/.test(file));
      if (name === undefined) throw new Error(`no database in ${readdirSync(home).join()}`);
      return join(home, name);
    };
    const rows = (sql: string): unknown[] => {
      const db = new DatabaseSync(dbFile(), { readOnly: true });
      try {
        return db.prepare(sql).all() as unknown[];
      } finally {
        db.close();
      }
    };
    /** The hooks of the turn the last message opened, then the hub's records after it. */
    const turn = async (name: string, sessionId: string) => {
      const before = rows("SELECT count(*) AS n FROM metric_events WHERE name = 'turn.end'");
      await hook("UserPromptSubmit", sessionId, { prompt: contents.at(-1) });
      await hook("Stop", sessionId, {});
      await until(`${name}: turn counted`, () => {
        const now = rows("SELECT count(*) AS n FROM metric_events WHERE name = 'turn.end'");
        return (now[0] as { n: number }).n > (before[0] as { n: number }).n;
      });
    };

    const project = sandbox.dir("proj");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: project,
    });
    const { projectId } = ProjectsRegisterAccepted.parse(registered.body).result.project;

    // --- launch, message, a repeated commandId ---
    const launchId = newCommandId();
    const launchBody = {
      commandId: launchId,
      projectId,
      prompt: "Launch prompt",
      title: "Parity",
      model: "fake-model",
      effort: "high",
      permissionMode: "acceptEdits",
    };
    const first = await run("launch", "sessions.launch", launchBody);
    const one = first.result?.sessionId as string;
    await settled(one, "idle");
    steps.push({ cli: cli(), argv: argv(), session: await shown(one) });
    await turn("launch", one);

    const messageBody = { commandId: newCommandId(), sessionId: one, text: "A plain message" };
    await run("message", "sessions.sendMessage", messageBody);
    await settled(one, "idle");
    steps.push({ cli: cli() });
    await turn("message", one);
    await run("message again, same commandId", "sessions.sendMessage", messageBody);
    await run("launch again, same commandId", "sessions.launch", launchBody);
    steps.push({ cli: cli(), sessions: (await snapshot()).sessions.length });

    // --- a prompt typed elsewhere in the same session ---
    contents.push("Typed elsewhere");
    await hook("UserPromptSubmit", one, { prompt: "Typed elsewhere" });
    await hook("Stop", one, {});

    // --- files ---
    const png = await upload("shot.png", PNG, one);
    const note = await upload("note.txt", Buffer.from("hello"));
    await run("message with files", "sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId: one,
      text: "Look at these",
      attachments: [png, note],
    });
    await settled(one, "idle");
    steps.push({ cli: cli() });
    await turn("files", one);
    await run("a sent file again", "sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId: one,
      text: "Again",
      attachments: [png],
    });
    await run("an unknown file", "sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId: one,
      text: "Nothing",
      attachments: ["upl_00000000000000000000000000"],
    });
    await run("an unknown session", "sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId: "9b9b9b9b-9b9b-4b9b-8b9b-9b9b9b9b9b9b",
      text: "Anyone?",
    });

    // --- model and effort ---
    await run("set model", "sessions.setModel", {
      commandId: newCommandId(),
      sessionId: one,
      model: "fake-other-model",
    });
    await run("set effort", "sessions.setModel", {
      commandId: newCommandId(),
      sessionId: one,
      effort: "low",
    });
    await run("set a bad model", "sessions.setModel", {
      commandId: newCommandId(),
      sessionId: one,
      model: "no spaces allowed",
    });
    await until("effort shown", async () => (await sessionOf(one))?.effort === "low");
    steps.push({ cli: cli(), session: await shown(one) });

    // --- interrupt, stop, continue ---
    await run("interrupt while idle", "sessions.interrupt", {
      commandId: newCommandId(),
      sessionId: one,
    });
    await run("a long message", "sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId: one,
      text: "[[long]] work",
    });
    await settled(one, "working");
    await run("continue a live session", "sessions.continue", {
      commandId: newCommandId(),
      sessionId: one,
      text: "No",
    });
    await run("interrupt", "sessions.interrupt", { commandId: newCommandId(), sessionId: one });
    await until("interrupted", async () => (await sessionOf(one))?.state !== "working");
    await run("stop", "sessions.stop", { commandId: newCommandId(), sessionId: one });
    await until("stopped", async () => (await sessionOf(one))?.live === false);
    steps.push({ cli: cli(), session: await shown(one) });
    await run("message to a stopped session", "sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId: one,
      text: "Gone",
    });
    // The fake CLI writes no transcript: what Claude Code would have kept.
    const transcripts = join(
      home,
      "claude-profile",
      "projects",
      project.replace(/[^a-zA-Z0-9]/g, "-"),
    );
    mkdirSync(transcripts, { recursive: true });
    const lines: string[] = [];
    let parent: string | null = null;
    for (const [i, content] of contents.entries()) {
      const uuid = `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`;
      lines.push(
        JSON.stringify({
          sessionId: one,
          cwd: project,
          timestamp: new Date(Date.now() - 60_000 + i * 1000).toISOString(),
          version: "2.1.335",
          type: "user",
          uuid,
          parentUuid: parent,
          isSidechain: false,
          message: { role: "user", content },
        }),
      );
      parent = uuid;
    }
    writeFileSync(join(transcripts, `${one}.jsonl`), `${lines.join("\n")}\n`);
    const later = await upload("later.txt", Buffer.from("later"), one);
    await run("continue with a file", "sessions.continue", {
      commandId: newCommandId(),
      sessionId: one,
      text: "Go on",
      attachments: [later],
    });
    await settled(one, "idle");
    steps.push({ cli: cli(), argv: argv(), session: await shown(one) });
    await turn("continue", one);
    const page = (await get(`/api/v1/sessions/${one}/conversation`)) as {
      items: Array<{ kind: string; origin?: string; text?: string; attachments?: unknown[] }>;
    };
    steps.push({
      marks: page.items
        .filter((item) => item.kind === "user_text")
        .map((item) => [item.text, item.origin ?? null, item.attachments?.length ?? 0]),
    });

    // --- launches with files (a failed launch giving its files back races in the host: the
    // hub's own side of it is covered by the control port's tests) ---
    const a = await upload("first.png", PNG);
    const second = await run("launch with files and text", "sessions.launch", {
      commandId: newCommandId(),
      projectId,
      prompt: "See the picture",
      attachments: [a],
    });
    const two = second.result?.sessionId as string;
    await settled(two, "idle");
    steps.push({ cli: cli(), argv: argv(), session: await shown(two) });
    await turn("launch with files", two);
    const b = await upload("only.txt", Buffer.from("only"));
    await run("launch with files and no text", "sessions.launch", {
      commandId: newCommandId(),
      projectId,
      prompt: "",
      attachments: [b],
    });
    steps.push({ cli: cli() });
    const c = await upload("silent.txt", Buffer.from("silent"));
    await run("launch with no turn in time", "sessions.launch", {
      commandId: newCommandId(),
      projectId,
      prompt: "[[silent]] nothing",
      attachments: [c],
    });
    steps.push({ cli: cli() });

    // --- a restart in between ---
    expect(await stopCore(core as unknown as CoreProcess)).toBe(0);
    await boot();
    await client.signIn();
    await until("linked again", async () => (await sessionOf(two))?.holder === "host");
    await run("message after a restart, the old commandId", "sessions.sendMessage", messageBody);
    await run("launch after a restart, the old commandId", "sessions.launch", launchBody);
    await run("message after a restart", "sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId: two,
      text: "After the restart",
    });
    await settled(two, "idle");
    steps.push({ cli: cli() });
    await turn("after restart", two);

    steps.push({
      hubMessages: rows(
        "SELECT session_id, kind, channel, sdk_uuid IS NOT NULL AS uuid, prompt_sha256, matched_at IS NOT NULL AS matched FROM hub_messages ORDER BY rowid",
      ),
      metrics: rows(
        "SELECT name, session_id, origin, detail, project_id IS NOT NULL AS project FROM metric_events WHERE name LIKE 'answer.%' OR name = 'turn.end' ORDER BY rowid",
      ),
      uploads: rows(
        "SELECT session_id, sent_at IS NOT NULL AS sent, message_id IS NOT NULL AS message FROM uploads ORDER BY rowid",
      ),
      records: rows(
        "SELECT session_id, axis, from_value, to_value FROM session_setting_events ORDER BY id",
      ),
    });

    let wire = JSON.stringify(steps);
    // When the host's report of the CLI's starting model arrives is a matter of timing.
    wire = wire
      .replaceAll('"model":{"value":"fake-model","displayName":"fake-model"}', '"model":null')
      .replaceAll('"from_value":"fake-model"', '"from_value":null');
    contents.forEach((content, i) => {
      wire = wire.replaceAll(sha(content), `<sha-of-message-${i + 1}>`);
    });
    for (const [path, name] of [
      [project, "<project>"],
      [sandbox.root, "<sandbox>"],
      [root, "<root>"],
    ] as const) {
      wire = wire.replaceAll(path, name);
    }
    const ids = new Map<string, string>();
    const named = (value: string, kind: string): string => {
      const held = ids.get(value) ?? `<${kind}-${ids.size + 1}>`;
      ids.set(value, held);
      return held;
    };
    wire = `${wire
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, (m) =>
        named(m, "uuid"),
      )
      .replace(/upl_[0-9A-HJKMNP-TV-Z]{26}/g, (m) => named(m, "upl"))
      .replace(/upl-?[0-9A-HJKMNP-TV-Z]{26}/g, (m) => named(m, "upl"))
      .replace(/(msg|cmd)_[0-9A-HJKMNP-TV-Z]{26}/g, (m) => named(m, m.slice(0, 3)))
      .replace(/\b[0-9A-HJKMNP-TV-Z]{26}\b/g, (m) => named(m, "id"))
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, "<time>")
      .replace(/data":"[A-Za-z0-9+/=]{40,}"/g, 'data":"<bytes>"')
      .replace(/\},\{/g, "},\n{")}\n`;
    if (process.env.AGENT_HUB_RECORD_COMMANDS === "1") writeFileSync(FIXTURE, wire);
    expect(wire).toBe(readFileSync(FIXTURE, "utf8"));
  });
});
