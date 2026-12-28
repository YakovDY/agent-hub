/**
 * The reference plugin against the real fake agent, without a hub: every op's value and every
 * event the plugin emits is validated with the contract's v2 schemas (the checks the core makes),
 * so a plugin author sees the same errors here as the core would drop silently.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type CoreToPlugin,
  EventSchemas,
  HelloMessage,
  type OpName,
  OpSchemas,
  type OpValue,
  type PluginToCore,
} from "@agent-hub/contract/provider/v2";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import plugin from "./plugin.ts";

const ROOT = "/w/ref";
let dir: string;
let agent: ChildProcess;
let socketPath: string;
const sent: PluginToCore[] = [];
let handler: ((message: CoreToPlugin) => void) | null = null;
let nextId = 1;

async function until(what: string, ok: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** A script client of the fake agent. */
async function script(cmd: string, body: Record<string, unknown> = {}): Promise<unknown> {
  const socket = createConnection(socketPath);
  await new Promise((resolve) => socket.once("connect", resolve));
  const answer = new Promise<unknown>((resolve) =>
    socket.once("data", (chunk) => resolve(JSON.parse(String(chunk)))),
  );
  socket.write(`${JSON.stringify({ rid: 1, cmd, ...body })}\n`);
  const reply = await answer;
  socket.destroy();
  return reply;
}

/** One op through the envelope; the value is parsed with the op's own schema. */
async function call<O extends OpName>(op: O, args: Record<string, unknown>) {
  const id = nextId++;
  const parsedArgs = OpSchemas[op].args.parse(args);
  handler?.({ t: "op", id, op, args: parsedArgs });
  await until(`result of ${op}`, () => sent.some((m) => m.t === "result" && m.id === id));
  const result = sent.find((m) => m.t === "result" && m.id === id);
  if (result?.t !== "result") throw new Error("unreachable");
  if (!result.ok) return { ok: false as const, code: result.code, details: result.details };
  return { ok: true as const, value: OpSchemas[op].value.parse(result.value) as OpValue<O> };
}

const events = (ev: string) =>
  sent.flatMap((m) => (m.t === "event" && m.ev === ev ? [m.data] : []));

describe("reference plugin", { timeout: 30_000 }, () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-ref-"));
    socketPath = join(dir, "a.sock");
    agent = spawn(
      process.execPath,
      [fileURLToPath(new URL("./fake-agent.ts", import.meta.url)), "--socket", socketPath],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    await new Promise<void>((resolve) => agent.stdout?.once("data", () => resolve()));
    plugin.connect({
      send: (message) => sent.push(message),
      onMessage: (h) => {
        handler = h;
      },
    });
  });
  afterAll(() => {
    agent.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  it("says hello with a valid manifest and boots with its stored counter", async () => {
    const hello = HelloMessage.parse(sent[0]);
    expect(hello.manifest.id).toBe("reference");
    expect(hello.manifest.projectMarkers).toContain("REFERENCE.md");
    handler?.({
      t: "note",
      op: "welcome",
      args: {
        api: 2,
        coreVersion: "9.9.9",
        locale: "en",
        projects: [{ projectId: "prj_A", root: ROOT, ignoredFolders: [], active: true }],
        options: { agentSocket: socketPath, filesInText: true },
        storage: { boots: 2 },
        dataDir: dir,
      },
    });
    await until("boots", () => events("storage.put").length > 0);
    expect(events("storage.put")[0]).toEqual({ key: "boots", value: 3 });
    // As the core does: `start` answers once the agent link is up.
    expect((await call("start", {})).ok).toBe(true);
  });

  it("launches, steers, answers and reads one session through every op", async () => {
    const launched = await call("session.launch", {
      projectRoot: ROOT,
      prompt: "write a poem",
      attachments: [],
      model: "smart",
      effort: "high",
      options: { mode: "safe" },
    });
    expect(launched.ok).toBe(true);
    const sessionId = launched.ok ? launched.value.sessionId : "";
    const own = () =>
      events("session.upsert").filter((d) => (d as { sessionId: string }).sessionId === sessionId);
    await until("hub origin", () => own().some((d) => (d as { origin?: string }).origin === "hub"));
    const first = own().at(-1);
    expect(first).toMatchObject({
      origin: "hub",
      steer: { message: true },
      model: { value: "smart" },
    });

    // Tool activity and a failed tool.
    await script("script.emit", {
      event: { ev: "tool", id: sessionId, kind: "run", tool: "bash", failed: true },
    });
    await until("activity", () =>
      events("session.upsert").some(
        (d) => (d as { toolErrorAt?: string }).toolErrorAt !== undefined,
      ),
    );

    // A permission request and its answer through the hub.
    await script("script.emit", {
      event: { ev: "ask", key: "k1", id: sessionId, type: "permission", tool: "bash", input: "ls" },
    });
    await until("attention", () => events("attention.open").length === 1);
    expect((await call("attention.answer", { key: "k1", behavior: "allow" })).ok).toBe(true);

    // Messages, conversation, outline.
    const delivered = await call("session.message", {
      sessionId,
      text: "and a haiku",
      attachments: [],
      origin: "user",
      hubMessageId: "msg_1",
    });
    expect(delivered.ok).toBe(true);
    await script("script.line", {
      session: sessionId,
      role: "tool",
      text: "ls",
      tool: { name: "bash", failed: false },
    });
    const page = await call("conversation.page", { sessionId, limit: 50 });
    expect(page.ok && page.value.items.map((i) => i.kind)).toEqual([
      "user_text",
      "user_text",
      "tool_call",
      "tool_result",
    ]);
    const older = await call("conversation.page", { sessionId, limit: 1, before: "2:0" });
    expect(older.ok && older.value.items.map((i) => i.itemId)).toEqual(["1:0"]);
    const newer = await call("conversation.page", { sessionId, limit: 10, after: "1:0" });
    expect(newer.ok && newer.value.items[0]?.itemId).toBe("2:0");
    const outline = await call("conversation.outline", { sessionId, q: "haiku" });
    expect(outline.ok && outline.value.entries).toHaveLength(1);

    // FB-85: a question line becomes a waiting item, and an answered one adds the answer item.
    await script("script.line", {
      session: sessionId,
      role: "question",
      text: "Pick one?",
      ask: { header: "Pick", options: ["A", "B"] },
      answer: "A",
    });
    const asked = await call("conversation.page", { sessionId, limit: 2 });
    expect(asked.ok && asked.value.items.map((i) => i.question?.state)).toEqual([
      "waiting",
      "answered",
    ]);

    // Live nudges only for a watched session.
    handler?.({ t: "note", op: "conversation.watch", args: { sessionId, on: true } });
    const before = events("conversation.changed").length;
    await script("script.line", { session: sessionId, role: "assistant", text: "ok" });
    await until("nudge", () => events("conversation.changed").length > before);

    // Models, commands, usage, context, diagnose, launch.describe.
    const models = await call("models.list", { projectRoot: ROOT });
    expect(models.ok && models.value.models.map((m) => m.value)).toEqual(["fast", "smart"]);
    const switched = await call("session.setModel", { sessionId, model: "fast", effort: null });
    expect(switched.ok && switched.value.model?.value).toBe("fast");
    expect((await call("commands.list", { projectRoot: ROOT })).ok).toBe(true);
    const usage = await call("usage.refresh", {});
    expect(usage.ok && usage.value?.indicator?.tone).toBe("warn");
    await script("script.emit", {
      event: { ev: "fill", id: sessionId, used: 50_000, limit: 200_000 },
    });
    await until("context", () =>
      events("session.upsert").some((d) => (d as { context?: unknown }).context !== undefined),
    );
    // A proposed next message goes out, and the next turn takes it back.
    const proposed = () =>
      events("session.upsert").flatMap((d) => {
        const value = (d as { suggestion?: { text: string } | null }).suggestion;
        return value === undefined ? [] : [value?.text ?? null];
      });
    await script("script.emit", { event: { ev: "suggest", id: sessionId, text: "Go on" } });
    await until("suggestion", () => proposed().length === 1);
    await script("script.emit", { event: { ev: "turn", edge: "start", id: sessionId } });
    await until("cleared", () => proposed().length === 2);
    expect(proposed()).toEqual(["Go on", null]);
    const detail = await call("session.contextDetail", { sessionId });
    expect(detail.ok && detail.value?.categories.at(-1)?.kind).toBe("free");
    expect((await call("diagnose", {})).ok).toBe(true);
    const described = await call("launch.describe", { projectRoot: ROOT });
    expect(described.ok && described.value.options[0]?.id).toBe("mode");
    expect((await call("reconcile", { trigger: "start", budgetMs: 1000 })).ok).toBe(true);

    // Interrupt, stop, history, continue from history.
    expect((await call("session.interrupt", { sessionId })).ok).toBe(true);
    expect((await call("session.stop", { sessionId, interrupt: false })).ok).toBe(true);
    await until("ended", () => events("session.ended").length > 0);
    const history = await call("history.list", { projectRoot: ROOT, limit: 10 });
    expect(history.ok && history.value.items.map((i) => i.sessionId)).toEqual([sessionId]);
    // Folders under the root the hub names are listed too.
    const elsewhere = await call("history.list", {
      projectRoot: `${ROOT}-other`,
      folders: [ROOT],
      limit: 10,
    });
    expect(elsewhere.ok && elsewhere.value.items.map((i) => i.sessionId)).toEqual([sessionId]);
    // What the hub says it sent is marked so, by the hash of its text.
    await script("script.line", { session: sessionId, role: "user", text: "typed there" });
    const hash = createHash("sha256").update("typed there").digest("hex");
    const marked = await call("conversation.page", {
      sessionId,
      limit: 50,
      hub: { messages: { hashes: [hash], ids: [] }, answers: {}, uploads: {} },
    });
    expect(marked.ok && marked.value.items.at(-1)).toMatchObject({
      text: "typed there",
      origin: "hub",
    });
    const resumed = await call("session.continue", {
      sessionId,
      text: "again",
      attachments: [],
      options: {},
    });
    expect(resumed.ok).toBe(true);
    const unknown = await call("session.message", {
      sessionId: "nope",
      text: "x",
      attachments: [],
      origin: "user",
      hubMessageId: "msg_2",
    });
    expect(unknown).toMatchObject({ ok: false, code: "not_live" });
  });

  it("keeps requests, workers, turns and attachments in the shapes the core takes", async () => {
    const launched = await call("session.launch", {
      projectRoot: ROOT,
      prompt: "with a file",
      attachments: [
        {
          uploadId: "upl_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          name: "a.png",
          kind: "image",
          mime: "image/png",
          bytes: 3,
          path: "/u/a.png",
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      ],
      options: {},
    });
    const sessionId = launched.ok ? launched.value.sessionId : "";
    // The turn carries the hash of the prompt exactly as the op had it: no attachment in it.
    const hash = createHash("sha256").update("with a file").digest("hex");
    await until("turn.started", () =>
      events("turn.started").some((d) => (d as { promptHash?: string }).promptHash === hash),
    );
    const inbox = ((await script("script.inbox")) as { inbox: Array<Record<string, unknown>> })
      .inbox;
    expect(inbox.find((r) => r.prompt === "with a file")?.attachments).toHaveLength(1);
    const page = await call("conversation.page", { sessionId, limit: 5 });
    expect(page.ok && page.value.items[0]?.attachments).toEqual([
      expect.objectContaining({
        uploadId: "upl_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        expired: false,
        preview: true,
      }),
    ]);

    // A request with a suggestion, held by the agent: the same key is sent again on resync, and
    // an answer to a key the agent does not hold is `gone`, not a failure.
    await script("script.emit", {
      event: {
        ev: "ask",
        key: "k2",
        id: sessionId,
        type: "permission",
        tool: "bash",
        input: "rm x",
        rules: [{ id: "r1", label: "Always", scope: "project", subject: "rm" }],
      },
    });
    await until("open k2", () =>
      events("attention.open").some((d) => (d as { key: string }).key === "k2"),
    );
    const before = events("attention.open").length;
    expect((await call("reconcile", { trigger: "wake", budgetMs: 1000 })).ok).toBe(true);
    expect(events("attention.open").length).toBeGreaterThan(before);
    expect(await call("attention.answer", { key: "k2", behavior: "allow" })).toMatchObject({
      ok: true,
      value: {},
    });
    expect(await call("attention.answer", { key: "k2", behavior: "allow" })).toMatchObject({
      ok: true,
      value: { gone: { code: "not_holding", resolvedBy: "elsewhere" } },
    });

    // A request with a `rev`: the plugin sends it with the request and refuses an answer meant
    // for earlier content, which leaves the request held (P13).
    await script("script.emit", {
      event: {
        ev: "ask",
        key: "k3",
        id: sessionId,
        type: "permission",
        tool: "bash",
        input: "ls",
        rev: "r2",
      },
    });
    await until("open k3", () =>
      events("attention.open").some((d) => (d as { key: string }).key === "k3"),
    );
    expect(events("attention.open").find((d) => (d as { key: string }).key === "k3")).toMatchObject(
      {
        rev: "r2",
      },
    );
    expect(
      events("attention.open").find((d) => (d as { key: string }).key === "k1"),
    ).not.toHaveProperty("rev");
    for (const stale of [{ rev: "r1" }, {}]) {
      expect(
        await call("attention.answer", { key: "k3", behavior: "allow", ...stale }),
      ).toMatchObject({
        ok: false,
        code: "bad_request",
      });
    }
    expect(
      await call("attention.answer", { key: "k3", behavior: "allow", rev: "r2" }),
    ).toMatchObject({
      ok: true,
      value: {},
    });

    // A worker is a background helper unless it says otherwise.
    await script("script.emit", {
      event: { ev: "worker", id: sessionId, workerId: "w1", status: "running" },
    });
    await until("worker", () => events("subagent.upsert").length > 0);
    expect(events("subagent.upsert").at(-1)).toMatchObject({ agentId: "w1", shape: "background" });
  });

  it("keeps a request's content until asked and speaks for its own watchdog (FB-83)", async () => {
    await script("script.emit", {
      event: {
        ev: "ask",
        key: "od1",
        id: "s9",
        tool: "bash",
        input: "rm -rf build",
        rev: "1",
        onDemand: true,
      },
    });
    const opened = () => events("attention.open").find((d) => (d as { key: string }).key === "od1");
    await until("on-demand request", () => opened() !== undefined);
    expect(EventSchemas["attention.open"].parse(opened())).toMatchObject({ onDemand: true });
    expect(JSON.stringify(opened())).not.toContain("rm -rf");

    const detail = await call("attention.detail", { key: "od1", rev: "1" });
    expect(detail.ok && detail.value).toMatchObject({ detail: { inputText: "rm -rf build" } });
    const stale = await call("attention.detail", { key: "od1", rev: "0" });
    expect(stale.ok && stale.value).toEqual({ gone: true });

    await script("script.emit", {
      event: {
        ev: "report",
        id: "s9",
        complete: true,
        workers: [{ workerId: "w1", phase: "stuck", episodeId: "epi_01J00000000000000000000001" }],
      },
    });
    await until("report", () => events("subagent.report").length > 0);
    expect(EventSchemas["subagent.report"].parse(events("subagent.report").at(-1))).toMatchObject({
      sessionId: "s9",
      complete: true,
      summaries: [{ agentId: "w1", state: "flagged_stuck" }],
    });
    const asked = await call("subagent.ask", { sessionId: "s9", agentId: "w1" });
    expect(asked.ok).toBe(true);
    const marked = await call("subagent.falseAlarm", {
      sessionId: "s9",
      agentId: "w1",
      episodeId: "epi_01J00000000000000000000001",
      value: true,
    });
    expect(marked.ok).toBe(true);
  });

  it("emits usage, notices and capability changes the contract accepts", async () => {
    await script("script.emit", {
      event: {
        ev: "usage",
        plan: "Pro",
        windows: [{ name: "5 hours", usedPct: 95, resetsAt: new Date().toISOString() }],
      },
    });
    await script("script.emit", {
      event: { ev: "notice", code: "notice.quota", tone: "warn", active: true },
    });
    await script("script.emit", { event: { ev: "caps", patch: { usage: false } } });
    await until("caps", () => events("capabilities.changed").length > 0);
    expect(events("notice")[0]).toEqual({ code: "notice.quota", tone: "warn", active: true });
  });

  it("keeps a file in its own folder, logs codes, lists its census (FB-94)", async () => {
    expect(readFileSync(join(dir, "boots"), "utf8")).toBe("3\n");
    expect(events("log")[0]).toEqual({
      level: "info",
      event: "reference_welcomed",
      fields: { boots: 3 },
    });
    await script("script.emit", { event: { ev: "commands", id: "s1" } });
    await until("commands", () => events("commands.changed").length > 0);
    expect(events("commands.changed")[0]).toMatchObject({ sessionId: "s1" });
    const census = await call("census", {});
    expect(census.ok && census.value).toEqual({ sessions: expect.any(Number) });
  });

  it("takes the hub's session id and names a file the agent reads from the text", async () => {
    const own = "0b9c2f4e-6d1a-4c57-9a3e-2f6b8d1c4e70";
    const file = {
      uploadId: "upl_01ARZ3NDEKTSV4RRFFQ69G5FAW",
      name: "notes.txt",
      kind: "text",
      mime: "text/plain",
      bytes: 3,
      path: "/u/notes.txt",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    };
    const launched = await call("session.launch", {
      projectRoot: ROOT,
      prompt: "read the notes",
      attachments: [file],
      sessionId: own,
      sessionUploads: "/u",
      hubMessageId: "msg_first",
      options: {},
    });
    expect(launched.ok && launched.value.sessionId).toBe(own);
    const whole = "read the notes\n\n[files]\n/u/notes.txt";
    const promptHash = createHash("sha256").update(whole).digest("hex");
    expect(events("message.composed")).toContainEqual({
      sessionId: own,
      hubMessageId: "msg_first",
      promptHash,
    });
    await until("turn.started", () =>
      events("turn.started").some((d) => (d as { promptHash?: string }).promptHash === promptHash),
    );
    const inbox = ((await script("script.inbox")) as { inbox: Array<Record<string, unknown>> })
      .inbox;
    expect(inbox.find((r) => r.id === own)).toMatchObject({ prompt: whole, uploads: "/u" });
    // The chat shows what the user wrote; the chip names the file.
    const page = await call("conversation.page", { sessionId: own, limit: 5 });
    expect(page.ok && page.value.items[0]).toMatchObject({
      text: "read the notes",
      origin: "hub",
    });
    const next = await call("session.message", {
      sessionId: own,
      text: "again",
      attachments: [],
      origin: "user",
      hubMessageId: "msg_next",
    });
    expect(next.ok && next.value.agentMessageId).toMatch(/^m-/);
  });

  it("every event it sent validates against the contract", () => {
    const names = new Set<string>();
    for (const message of sent) {
      if (message.t !== "event") continue;
      names.add(message.ev);
      const schema = EventSchemas[message.ev as keyof typeof EventSchemas];
      expect(schema.safeParse(message.data).success, message.ev).toBe(true);
    }
    expect([...names]).toEqual(
      expect.arrayContaining([
        "session.upsert",
        "session.ended",
        "attention.open",
        "subagent.upsert",
        "turn.started",
        "usage.updated",
        "notice",
        "capabilities.changed",
        "conversation.changed",
        "storage.put",
        "message.composed",
      ]),
    );
  });
});
