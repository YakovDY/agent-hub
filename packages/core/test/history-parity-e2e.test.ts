/**
 * FB-94 A4: what history and conversation answer for a fixed set of transcripts, against a
 * recorded fixture. The fixture was recorded from the hub that read Claude's transcripts inside
 * the core; the same reads through the provider protocol must give the same answers. A real core
 * from sources over transcripts of every recorded Claude version: history pages and cursors
 * (subfolders, an ignored folder, titles, a removed live session, 2 500 entries), conversation
 * pages and cursors (a compaction, an orphan parent, a subagent trace), outline and search,
 * "sent from the hub", answered questions, expired files, catch-up, live updates and errors.
 * `AGENT_HUB_RECORD_PARITY=1` records again; only for an intended change.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { AdminPairingCode, ProjectsRegisterAccepted } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TranscriptBuilder } from "../../provider-claude/src/transcript/compaction-fixture.ts";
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
import {
  append,
  fixtureConversations,
  type Row,
  rowsOf,
  shortSession,
  writeSession,
  writeSubagent,
} from "./support/history-profile.ts";
import { createSandbox, type Sandbox } from "./support/sandbox.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/history-parity.txt", import.meta.url));
const MANY = 2500;

const sid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HUB = sid(1);
const COMPACT = sid(2);
const ORPHAN = sid(3);
const SUB = sid(4);
const IGNORED = sid(5);
const NAMED = sid(6);
const HUB_TITLED = sid(7);
const REMOVED = sid(8);
const GONE = sid(9);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

const UPLOAD_OK = "01J00000000000000000000001";
const UPLOAD_EXPIRED = "01J00000000000000000000002";
const PURGED = "01J00000000000000000000003";

describe("history and conversation parity (FB-94 A4)", { timeout: 180_000 }, () => {
  let root: string;
  let home: string;
  let sandbox: Sandbox;
  let core: CoreProcess | null = null;

  beforeEach(() => {
    root = realpathSync(mkdtempSync("/tmp/ah-hp-"));
    home = join(root, "h");
    mkdirSync(home);
    sandbox = createSandbox("history-parity");
  });
  afterEach(async () => {
    if (core && core.child.exitCode === null && core.child.signalCode === null) {
      core.child.kill("SIGKILL");
      await core.exit;
    }
    core = null;
    rmSync(root, { recursive: true, force: true });
    sandbox.remove();
  });

  it("answers as recorded", async () => {
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        claudeBin: "/nonexistent/claude",
        swttch: { registryDir: join(root, "no-registry") },
        updates: { check: false },
        conversationSafetyPollMs: 500,
      }),
    );
    const offset = await freeOffset();
    const apiPort = BASE_API + offset;
    const profile = join(home, "claude-profile");
    const boot = async () => {
      core = startCore(home, offset, { env: { CLAUDECODE: "" } });
      await waitForMeta(apiPort, core, 20_000);
    };
    await boot();
    const code = AdminPairingCode.parse(
      (await adminRequest(join(home, "admin.sock"), "POST", "/admin/v1/pairing-codes")).body,
    );
    const client = await DeviceClient.create(fetchHttp(`http://127.0.0.1:${apiPort}`));
    await client.pair(code.code, "Test");
    await client.signIn();

    const project = sandbox.dir("proj");
    const sub = join(project, "sub");
    const ignored = join(project, "vendor");
    mkdirSync(sub, { recursive: true });
    mkdirSync(ignored, { recursive: true });
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: project,
    });
    const { projectId } = ProjectsRegisterAccepted.parse(registered.body).result.project;
    expect(await stopCore(core as unknown as CoreProcess)).toBe(0);

    // --- transcripts -------------------------------------------------------------------
    const base = Date.now() - 3_600_000;
    let age = 0;
    const next = () => base - ++age * 1000;
    const files = new Map<string, string>();
    const put = (cwd: string, id: string, rows: Row[]) => {
      files.set(id, writeSession(profile, cwd, id, rows, next()));
    };
    const versions = fixtureConversations();
    for (const one of versions) {
      put(project, one.sessionId, rowsOf(one.messages, one.sessionId, project));
      for (const agent of one.subagents) writeSubagent(profile, project, one.sessionId, agent);
    }

    // Sent from the hub, with files, and questions answered in the hub and elsewhere.
    const block = (lines: string[]) =>
      `<hub-attachments expires="2026-01-01T00:00:00.000Z">\n${lines.join("\n")}\n</hub-attachments>`;
    const line = (ulid: string, name: string) =>
      `- ${join(home, "uploads", HUB, `${ulid}-${name}`)} (text/plain, 12 B)`;
    const hubText = `Sent from the hub\n\n${block([
      line(UPLOAD_OK, "ok.txt"),
      line(UPLOAD_EXPIRED, "old.txt"),
      line(PURGED, "purged.txt"),
    ])}`;
    const question = (toolUseId: string) => ({
      type: "tool_use",
      id: toolUseId,
      name: "AskUserQuestion",
      input: {
        questions: [
          {
            question: `Which ${toolUseId}?`,
            header: "Pick",
            multiSelect: false,
            options: [
              { label: "One", description: "the first" },
              { label: "Two", description: "the second" },
            ],
          },
        ],
      },
    });
    const answer = (toolUseId: string) => ({
      type: "tool_result",
      tool_use_id: toolUseId,
      content: `User has answered your questions: "Which ${toolUseId}?"="One". You can now continue.`,
    });
    const u = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const hubMessages: Row[] = [
      { type: "user", uuid: u(1), message: { role: "user", content: hubText } },
      { type: "user", uuid: u(2), message: { role: "user", content: "Typed elsewhere" } },
      { type: "user", uuid: u(3), message: { role: "user", content: "Known by its id" } },
      {
        type: "assistant",
        uuid: u(4),
        message: { role: "assistant", content: [question("toolu_hub"), question("toolu_else")] },
      },
      {
        type: "user",
        uuid: u(5),
        message: { role: "user", content: [answer("toolu_hub"), answer("toolu_else")] },
      },
      {
        type: "assistant",
        uuid: u(6),
        message: { role: "assistant", content: [{ type: "text", text: "Both noted" }] },
      },
    ];
    put(project, HUB, rowsOf(hubMessages, HUB, project));

    const long = new TranscriptBuilder(COMPACT, project);
    for (let n = 1; n <= 8; n += 1) long.turn(String(n));
    long.compact("1");
    for (let n = 9; n <= 12; n += 1) long.turn(String(n));
    put(project, COMPACT, long.rows);

    const orphan = readFileSync(
      fileURLToPath(
        new URL("../fixtures/claude-2.1.341/conversation/orphan-parent.jsonl", import.meta.url),
      ),
      "utf8",
    )
      .split("\n")
      .filter(Boolean)
      .map((text) => ({ ...(JSON.parse(text) as Row), sessionId: ORPHAN, cwd: project }));
    put(project, ORPHAN, orphan);

    put(sub, SUB, shortSession(SUB, sub, "in a subfolder", base));
    put(ignored, IGNORED, shortSession(IGNORED, ignored, "in an ignored folder", base));
    put(project, NAMED, [
      ...shortSession(NAMED, project, "named", base),
      { type: "custom-title", customTitle: "A given name", sessionId: NAMED },
    ]);
    put(project, HUB_TITLED, shortSession(HUB_TITLED, project, "named in the hub", base));
    put(project, REMOVED, shortSession(REMOVED, project, "removed", base));
    put(project, GONE, shortSession(GONE, project, "file that goes", base));
    for (let n = 0; n < MANY; n += 1) {
      const id = `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      writeSession(
        profile,
        project,
        id,
        shortSession(id, project, `many ${n}`, base),
        base - 600_000 - n * 1000,
      );
    }

    // --- what the hub knows ------------------------------------------------------------
    const db = new DatabaseSync(join(home, "hub.db"));
    const at = Date.now() - 7_200_000;
    const session = db.prepare(
      `INSERT INTO sessions (session_id, project_id, cwd, title, hub_title, origin, state, state_since,
         activity_kind, activity_since, live, holder, removed_at, first_seen_at, last_activity_at,
         updated_at, provider)
       VALUES (?, ?, ?, ?, ?, 'terminal', ?, ?, 'sleeping', ?, 0, 'none', ?, ?, ?, ?, 'claude')`,
    );
    const stored = (
      id: string,
      cwd: string,
      extra: { title?: string; hubTitle?: string; state?: string; removedAt?: number } = {},
    ) =>
      session.run(
        id,
        projectId,
        cwd,
        extra.title ?? null,
        extra.hubTitle ?? null,
        extra.state ?? "asleep",
        at,
        at,
        extra.removedAt ?? null,
        at,
        at,
        at,
      );
    stored(HUB, project, { title: "Stored title" });
    stored(SUB, sub);
    stored(HUB_TITLED, project, { hubTitle: "The user's own name", state: "ended" });
    stored(REMOVED, project, { removedAt: at });
    const message = db.prepare(
      "INSERT INTO hub_messages (id, session_id, kind, channel, sdk_uuid, prompt_sha256, sent_at) VALUES (?, ?, 'message', 'host', ?, ?, ?)",
    );
    message.run("msg_1", HUB, null, sha(hubText), at);
    message.run("msg_2", HUB, u(3), sha("another text"), at);
    const attention = db.prepare(
      `INSERT INTO attention_requests (id, session_id, project_id, kind, tool_name, tool_use_id,
         channel, state, opened_at, desk) VALUES (?, ?, ?, 'question', 'AskUserQuestion', ?, 'host', ?, ?, 0)`,
    );
    attention.run("att_1", HUB, projectId, "toolu_hub", "answered_in_hub", at);
    attention.run("att_2", HUB, projectId, "toolu_else", "answered_elsewhere", at);
    const upload = db.prepare(
      `INSERT INTO uploads (id, session_id, device_id, safe_name, kind, mime, bytes, created_at, expires_at, sent_at)
       VALUES (?, ?, 'dev_1', ?, 'text', 'text/plain', 1234, ?, ?, ?)`,
    );
    upload.run(`upl_${UPLOAD_OK}`, HUB, "ok.txt", at, Date.now() + 36_000_000, at);
    upload.run(`upl_${UPLOAD_EXPIRED}`, HUB, "old.txt", at, at + 1000, at);
    db.close();
    mkdirSync(join(home, "uploads", HUB), { recursive: true });
    writeFileSync(join(home, "uploads", HUB, `${UPLOAD_OK}-ok.txt`), "hello");

    await boot();
    await client.signIn();
    const record: Record<string, unknown> = {};
    const get = async (url: string) => {
      const answer = await client.http({ method: "GET", url, token: client.token ?? "" });
      return { status: answer.status, body: answer.body as Record<string, unknown> };
    };
    const patched = await client.command("projects.update", {
      commandId: newCommandId(),
      projectId,
      ignoredFolders: ["vendor"],
    });
    record.ignored = patched.status;

    // --- history -----------------------------------------------------------------------
    const history = `/api/v1/projects/${projectId}/history`;
    record.firstPage = await get(`${history}?limit=25`);
    const all: unknown[] = [];
    const cursors: unknown[] = [];
    let cursor: unknown = null;
    do {
      const page = await get(`${history}?limit=200${cursor ? `&cursor=${cursor}` : ""}`);
      all.push(...(page.body.items as unknown[]));
      cursor = page.body.nextCursor;
      cursors.push(cursor === null ? null : "more");
    } while (cursor);
    record.historyCount = all.length;
    record.historyPages = cursors.length;
    record.badCursor = await get(`${history}?cursor=%21`);

    // --- conversation ------------------------------------------------------------------
    const read = async (id: string, query = "") => {
      const pages: unknown[] = [];
      let before: unknown = null;
      for (let n = 0; n < 40; n += 1) {
        const page = await get(
          `/api/v1/sessions/${id}/conversation?limit=5${query}${before ? `&before=${before}` : ""}`,
        );
        pages.push(page);
        before = page.body.olderCursor;
        if (!before) break;
      }
      return pages;
    };
    for (const one of versions) {
      record[`conversation ${one.version}`] = await read(one.sessionId);
      record[`outline ${one.version}`] = await get(
        `/api/v1/sessions/${one.sessionId}/conversation/outline`,
      );
      for (const agent of one.subagents) {
        record[`subagent ${one.version}`] = await get(
          `/api/v1/sessions/${one.sessionId}/subagents/${agent.agentId}/conversation`,
        );
      }
    }
    for (const [name, id] of Object.entries({
      hub: HUB,
      compact: COMPACT,
      orphan: ORPHAN,
      sub: SUB,
      named: NAMED,
      hubTitled: HUB_TITLED,
      removed: REMOVED,
      ignored: IGNORED,
    })) {
      record[`conversation ${name}`] = await read(id);
      record[`outline ${name}`] = await get(`/api/v1/sessions/${id}/conversation/outline`);
    }
    record.search = await get(`/api/v1/sessions/${COMPACT}/conversation/outline?q=question%202`);
    record.catchUp = await get(`/api/v1/sessions/${COMPACT}/conversation?after=a-10%3A0`);
    record.catchUpGone = await get(
      `/api/v1/sessions/${COMPACT}/conversation?after=nope%3A0&limit=3`,
    );
    record.catchUpHub = await get(`/api/v1/sessions/${HUB}/conversation?after=${u(1)}%3A0`);

    // A live update: the catch-up after the head carries the appended messages.
    const file = files.get(HUB) as string;
    const later = rowsOf(
      [{ type: "user", uuid: u(7), message: { role: "user", content: "Typed elsewhere" } }],
      HUB,
      project,
    ).map((row) => ({ ...row, parentUuid: u(6) }));
    const socket = new WebSocket(`ws://127.0.0.1:${apiPort}/api/v1/events`);
    const frames: Record<string, unknown>[] = [];
    socket.addEventListener("message", (event) => {
      frames.push(JSON.parse(String(event.data)) as Record<string, unknown>);
    });
    await new Promise((resolve) => socket.addEventListener("open", resolve));
    socket.send(JSON.stringify({ op: "auth", token: client.token }));
    socket.send(JSON.stringify({ op: "subscribe", sessionId: HUB, after: `${u(6)}:0` }));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    append(file, later);
    const pushed = () =>
      frames.filter((f) => f.op === "conversation" && JSON.stringify(f).includes(`${u(7)}:0`));
    for (let n = 0; n < 200 && pushed().length === 0; n += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    record.pushed = pushed()[0];
    socket.close();
    record.live = await get(`/api/v1/sessions/${HUB}/conversation?after=${u(6)}%3A0`);

    // --- errors ------------------------------------------------------------------------
    record.unknown = await get(
      "/api/v1/sessions/99999999-9999-4999-8999-999999999999/conversation",
    );
    record.badId = await get("/api/v1/sessions/a.b/conversation");
    record.badBefore = await get(`/api/v1/sessions/${HUB}/conversation?before=%21`);
    record.badSubagent = await get(`/api/v1/sessions/${HUB}/subagents/nobody/conversation`);
    rmSync(file.replace(HUB, GONE), { force: true });
    record.fileGone = await get(`/api/v1/sessions/${GONE}/conversation`);
    record.fileGoneOutline = await get(`/api/v1/sessions/${GONE}/conversation/outline`);
    record.health = (await get("/api/v1/snapshot")).body.health;

    // 2 500 and more entries: a digest of all pages, the first page whole.
    const wire = (value: unknown) =>
      normalize(JSON.stringify(value), [
        [project, "<project>"],
        [sandbox.root, "<sandbox>"],
        [root, "<root>"],
      ]);
    record.historyDigest = sha(wire(all));
    const lines = Object.entries(record)
      .map(([name, value]) => `${name}\t${wire(value)}\n`)
      .join("");
    if (process.env.AGENT_HUB_RECORD_PARITY === "1") writeFileSync(FIXTURE, lines);
    expect(lines.split("\n")).toEqual(readFileSync(FIXTURE, "utf8").split("\n"));
  });
});

/** Replaces what differs between runs (times, the project id, cursors that hold times). */
function normalize(text: string, folders: ReadonlyArray<[string, string]>): string {
  let out = text;
  for (const [path, name] of folders) out = out.replaceAll(path, name);
  return (
    out
      .replace(/\bprj_[0-9A-HJKMNP-TV-Z]{26}\b/g, "<project-id>")
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, (m) =>
        m.startsWith("2026-11") || m.startsWith("2026-12-01") || m.startsWith("2026-01")
          ? m
          : "<time>",
      )
      .replace(/"(nextCursor|olderCursor|cursor)":"[^"]+"/g, '"$1":"<$1>"')
      .replace(/"(lastPollAt|lastHookAt)":(null|"<time>")/g, '"$1":"<at>"')
      // Swttch is asked on macOS only, where the fixture was recorded; elsewhere it is off.
      .replace(process.platform === "darwin" ? /$^/ : /"swttch":"disabled"/g, '"swttch":"absent"')
  );
}
