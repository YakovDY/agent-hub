/**
 * The hook ingress through `fastify.inject` (criteria 3, 4, 5, 12): statuses and empty
 * bodies, the token before the body, 204 before apply, the whitelist end to end (marker
 * strings never reach `hub.db`, logs, events or the snapshot), outside hooks leaving no trace,
 * the field census and dev record mode.
 */

import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EventEnvelope, ProjectsRegisterAccepted, Snapshot } from "@agent-hub/contract";
import { HealthState } from "@agent-hub/core/internal/domain/health";
import { createLogger } from "@agent-hub/core/internal/log";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestApi, pairedDevice, type TestApi } from "../../../core/test/support/api.ts";
import { type DeviceClient, newCommandId } from "../../../core/test/support/device-client.ts";
import { createSandbox, type Sandbox } from "../../../core/test/support/sandbox.ts";
import type { HookSignal } from "../signals.ts";
import { applyAndCommit, type RosterSink } from "../sink.ts";
import { memoryStorage } from "../storage.ts";
import { CENSUS_STORAGE_KEY, HookCensus } from "./census.ts";
import { buildHookIngress, HOOK_BODY_LIMIT, parsePidHeader } from "./ingress.ts";
import { REDACTED } from "./meta.ts";
import { createHookRecorder, RECORD_FILE } from "./record.ts";

const TOKEN = "dGVzdHRva2VudGVzdHRva2VudGVzdHRva2VudGVzdHQ";
const AUTH = `Bearer ${TOKEN}`;
const S1 = "11111111-1111-4111-8111-111111111111";
const OUTSIDE_ID = "99999999-9999-4999-8999-999999999999";

/** Settles pending `setImmediate` applies. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
}

describe("hook ingress: statuses (inject)", () => {
  let app: FastifyInstance;
  let applied: HookSignal[];
  let logLines: string[];

  beforeEach(() => {
    applied = [];
    logLines = [];
    app = buildHookIngress({
      token: TOKEN,
      onHook: (signal) => {
        applied.push(signal);
        return true;
      },
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => logLines.push(l) }),
    });
  });
  afterEach(async () => {
    await app.close();
  });

  function post(
    url: string,
    body: string | Buffer | undefined,
    headers: Record<string, string> = { authorization: AUTH, "content-type": "application/json" },
  ) {
    return app.inject({
      method: "POST",
      url,
      headers,
      ...(body === undefined ? {} : { payload: body }),
    });
  }

  const payload = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({ hook_event_name: "PreToolUse", session_id: S1, cwd: "/w/a", ...extra });

  it("answers 204 with an empty body and applies the whitelisted signal after the response", async () => {
    let responded = false;
    let respondedBeforeApply: boolean | null = null;
    const ordered = buildHookIngress({
      token: TOKEN,
      onHook: () => {
        respondedBeforeApply = responded;
        return true;
      },
      log: createLogger({ dir: null }),
    });
    ordered.addHook("onResponse", async () => {
      responded = true;
    });
    const response = await ordered.inject({
      method: "POST",
      url: "/hook/v1/PermissionRequest",
      headers: { authorization: AUTH, "x-agent-hub-pid": "4242" },
      payload: JSON.stringify({ hook_event_name: "PermissionRequest", session_id: S1 }),
    });
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe("");
    await settle();
    expect(respondedBeforeApply).toBe(true);
    await ordered.close();

    const ok = await post(
      "/hook/v1/PreToolUse",
      payload({ tool_name: "Bash", tool_input: { command: "rm -rf /" }, prompt: "secret" }),
      { authorization: AUTH, "content-type": "application/json", "x-agent-hub-pid": "4242" },
    );
    expect(ok.statusCode).toBe(204);
    expect(ok.body).toBe("");
    await settle();
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({
      kind: "hook",
      event: "PreToolUse",
      meta: { hook_event_name: "PreToolUse", session_id: S1, cwd: "/w/a", tool_name: "Bash" },
      fields: ["hook_event_name", "session_id", "cwd", "tool_name", "tool_input", "prompt"],
      pid: 4242,
    });
    expect(Object.keys(applied[0]?.meta ?? {}).sort()).toEqual(
      ["cwd", "hook_event_name", "session_id", "tool_name"].sort(),
    );
  });

  it("keeps only the SHA-256 of a UserPromptSubmit prompt (AD-46)", async () => {
    const prompt = "hello \u00e9 world";
    const body = (event: string, extra: Record<string, unknown>) =>
      JSON.stringify({ hook_event_name: event, session_id: S1, cwd: "/w/a", ...extra });
    await post("/hook/v1/UserPromptSubmit", body("UserPromptSubmit", { prompt }));
    await post("/hook/v1/UserPromptSubmit", body("UserPromptSubmit", { prompt: 7 }));
    await post("/hook/v1/PreToolUse", body("PreToolUse", { prompt }));
    await settle();
    expect(applied).toHaveLength(3);
    expect(applied[0]?.promptSha256).toBe(
      createHash("sha256").update(prompt, "utf8").digest("hex"),
    );
    expect(applied[1]?.promptSha256).toBeUndefined();
    expect(applied[2]?.promptSha256).toBeUndefined();
    expect(JSON.stringify(applied)).not.toContain("hello");
  });

  it("parses any content type (or none) as JSON", async () => {
    for (const headers of [
      { authorization: AUTH, "content-type": "text/plain" },
      { authorization: AUTH, "content-type": "application/x-www-form-urlencoded" },
      { authorization: AUTH },
    ]) {
      const response = await post("/hook/v1/PreToolUse", payload(), headers);
      expect(response.statusCode).toBe(204);
    }
    await settle();
    expect(applied).toHaveLength(3);
  });

  it("refuses a missing or wrong token with 401 before reading the body", async () => {
    const big = Buffer.alloc(HOOK_BODY_LIMIT + 10, 0x20);
    const cases: Array<Record<string, string>> = [
      {},
      { authorization: `Bearer ${TOKEN.slice(1)}` },
      { authorization: `Bearer ${TOKEN}x` },
      { authorization: TOKEN },
      { authorization: `Bearer ${"a".repeat(10_000)}` },
      { authorization: "" },
    ];
    for (const headers of cases) {
      const response = await post("/hook/v1/PreToolUse", payload(), headers);
      expect(response.statusCode).toBe(401);
      expect(response.body).toBe("");
    }
    const unauthenticatedBig = await post("/hook/v1/PreToolUse", big, {});
    expect(unauthenticatedBig.statusCode).toBe(401);
    const unknownPath = await post("/nope", payload(), {});
    expect(unknownPath.statusCode).toBe(401);
    await settle();
    expect(applied).toEqual([]);
  });

  it("attaches the E04 extractor results and never the descriptions or tool input", async () => {
    const agentCall = await post(
      "/hook/v1/PreToolUse",
      payload({
        tool_name: "Agent",
        tool_use_id: "toolu_a",
        tool_input: { run_in_background: true, prompt: "SECRET_PROMPT" },
      }),
    );
    const stop = await post(
      "/hook/v1/Stop",
      JSON.stringify({
        hook_event_name: "Stop",
        session_id: S1,
        background_tasks: [
          { id: "a1", type: "subagent", status: "running", description: "SECRET" },
        ],
      }),
    );
    const failure = await post(
      "/hook/v1/PostToolUseFailure",
      JSON.stringify({ hook_event_name: "PostToolUseFailure", session_id: S1, is_interrupt: true }),
    );
    const start = await post(
      "/hook/v1/SubagentStart",
      JSON.stringify({
        hook_event_name: "SubagentStart",
        session_id: S1,
        agent_id: "a1",
        agent_type: "general-purpose",
      }),
    );
    expect([agentCall, stop, failure, start].map((r) => r.statusCode)).toEqual([
      204, 204, 204, 204,
    ]);
    await settle();
    expect(applied.map((signal) => signal.subagent ?? null)).toEqual([
      { runInBackground: true },
      { backgroundTasks: [{ id: "a1", status: "running" }] },
      { isInterrupt: true },
      null,
    ]);
    expect(applied[3]?.meta).toMatchObject({ agent_id: "a1", agent_type: "general-purpose" });
    expect(JSON.stringify(applied)).not.toContain("SECRET");
  });

  it("refuses bad payloads with 400, other paths with 404 and big bodies with 413, all empty", async () => {
    const cases: Array<[string, string | Buffer | undefined, number]> = [
      ["/hook/v1/PreToolUse", payload({ hook_event_name: "PostToolUse" }), 400],
      ["/hook/v1/PreToolUse", "{not json", 400],
      ["/hook/v1/PreToolUse", "[1,2]", 400],
      ["/hook/v1/PreToolUse", '"text"', 400],
      ["/hook/v1/PreToolUse", "null", 400],
      ["/hook/v1/PreToolUse", undefined, 400],
      ["/hook/v1/PreToolUse", JSON.stringify({ hook_event_name: "PreToolUse" }), 400],
      [
        "/hook/v1/PreToolUse",
        JSON.stringify({ hook_event_name: "PreToolUse", session_id: 5 }),
        400,
      ],
      ["/hook/v1/SubagentStarted", payload({ hook_event_name: "SubagentStarted" }), 404],
      ["/hook/v1/preToolUse", payload({ hook_event_name: "preToolUse" }), 404],
      ["/hook/v1", payload(), 404],
      ["/hook/v1/PreToolUse/x", payload(), 404],
      ["/hook/v2/PreToolUse", payload(), 404],
      ["/", payload(), 404],
      ["/hook/v1/PreToolUse", Buffer.alloc(HOOK_BODY_LIMIT + 1, 0x20), 413],
    ];
    for (const [url, body, status] of cases) {
      const response = await post(url, body);
      expect(response.statusCode, `${url} ${String(body).slice(0, 30)}`).toBe(status);
      expect(response.body).toBe("");
    }
    const get = await app.inject({
      method: "GET",
      url: "/hook/v1/PreToolUse",
      headers: { authorization: AUTH },
    });
    expect(get.statusCode).toBe(404);
    expect(get.body).toBe("");
    await settle();
    expect(applied).toEqual([]);
    const logged = logLines.map((line) => JSON.parse(line) as Record<string, unknown>);
    for (const line of logged) {
      expect(Object.keys(line).sort()).toEqual(["at", "event", "level", "status"]);
      expect(line.event).toBe("hook_rejected");
    }
  });

  it("refuses router errors (bad escape, over-long param) with an empty body, token first", async () => {
    const urls = ["/hook/v1/%E0%A4%A", `/hook/v1/${"A".repeat(200)}`];
    for (const url of urls) {
      const unauthenticated = await post(url, payload(), {});
      expect(unauthenticated.statusCode, url).toBe(401);
      expect(unauthenticated.body).toBe("");
      const authenticated = await post(url, payload());
      expect(authenticated.statusCode, url).toBe(404);
      expect(authenticated.body).toBe("");
    }
    await settle();
    expect(applied).toEqual([]);
    const logged = logLines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(logged.map((line) => [line.event, line.status])).toEqual([
      ["hook_rejected", 401],
      ["hook_rejected", 404],
      ["hook_rejected", 401],
      ["hook_rejected", 404],
    ]);
  });

  it("answers 204 even when applying throws (logged by name)", async () => {
    const throwing = buildHookIngress({
      token: TOKEN,
      onHook: () => {
        throw new Error("boom /secret/path");
      },
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => logLines.push(l) }),
    });
    const response = await throwing.inject({
      method: "POST",
      url: "/hook/v1/PreToolUse",
      headers: { authorization: AUTH },
      payload: payload(),
    });
    expect(response.statusCode).toBe(204);
    await settle();
    expect(logLines.join("")).toContain("hook_apply_failed");
    expect(logLines.join("")).not.toContain("secret");
    await throwing.close();
  });

  it("reads the PID header as a positive integer only", () => {
    expect(parsePidHeader("123")).toBe(123);
    expect(parsePidHeader(" 77 ")).toBe(77);
    for (const bad of [undefined, "", "0", "-1", "1.5", "abc", "99999999999", ["1", "2"]]) {
      expect(parsePidHeader(bad as string | undefined)).toBeNull();
    }
  });
});

describe("hook ingress through the roster (whitelist end to end)", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let app: FastifyInstance;
  let census: HookCensus;
  let censusStorage: ReturnType<typeof memoryStorage>;
  let events: EventEnvelope[];
  let recordDir: string;
  let projectRoot: string;
  let admittedSignals: HookSignal[];

  beforeEach(async () => {
    admittedSignals = [];
    sandbox = createSandbox("hook-ingress");
    api = await createTestApi({ homeDir: sandbox.dir("home") });
    client = await pairedDevice(api);
    sandbox.dir("home/shop/src");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: "~/shop",
    });
    projectRoot = ProjectsRegisterAccepted.parse(registered.body).result.project.rootPath;
    censusStorage = memoryStorage();
    census = new HookCensus(censusStorage, api.log);
    const sink: RosterSink = {
      roster: api.roster,
      db: api.db,
      bus: api.bus,
      log: api.log,
      census,
      report: (data) => health.apply(data),
    };
    const health = new HealthState(api.bus);
    events = [];
    api.bus.subscribe((event) => events.push(event));
    recordDir = mkdtempSync(join(tmpdir(), "ah-record-"));
    app = buildHookIngress({
      token: TOKEN,
      onHook: (signal) => {
        admittedSignals.push(signal);
        return applyAndCommit(sink, signal).some((change) => change.kind === "hookSeen");
      },
      ignoreSession: (sessionId) => api.listing.has(sessionId),
      log: api.log,
      dev: true,
      recorder: createHookRecorder(recordDir, api.log),
    });
  });
  afterEach(async () => {
    await app.close();
    await api.close();
    sandbox.remove();
    rmSync(recordDir, { recursive: true, force: true });
  });

  async function hook(body: Record<string, unknown>): Promise<number> {
    const response = await app.inject({
      method: "POST",
      url: `/hook/v1/${String(body.hook_event_name)}`,
      headers: { authorization: AUTH, "x-agent-hub-pid": String(process.pid) },
      payload: JSON.stringify(body),
    });
    expect(response.body).toBe("");
    await settle();
    return response.statusCode;
  }

  async function snapshot(): Promise<Snapshot> {
    const response = await client.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: client.token ?? "",
    });
    return Snapshot.parse(response.body);
  }

  function storeBytes(): string {
    return readdirSync(api.dir)
      .filter((name) => name.startsWith("hub.db"))
      .map((name) => readFileSync(join(api.dir, name)).toString("latin1"))
      .join("");
  }

  it("lets no content past the whitelist: markers reach no row, log, event or snapshot", async () => {
    const marker = (field: string) => `MARKER-${field}-7f3a9c`;
    const cwd = join(projectRoot, "src");
    const base = { session_id: S1, cwd, transcript_path: marker("transcript"), prompt_id: "p1" };
    const sequence: Array<Record<string, unknown>> = [
      { ...base, hook_event_name: "SessionStart", source: "startup", model: marker("model") },
      { ...base, hook_event_name: "UserPromptSubmit", prompt: marker("prompt") },
      {
        ...base,
        hook_event_name: "PreToolUse",
        tool_name: "Edit",
        tool_use_id: "toolu_1",
        tool_input: { file_path: marker("tool_input") },
      },
      {
        ...base,
        hook_event_name: "PostToolUse",
        tool_name: "Edit",
        tool_use_id: "toolu_1",
        tool_input: { file_path: marker("tool_input2") },
        tool_response: { content: marker("tool_response") },
      },
      // The share tool (AD-45): only path, title and note of its input pass; never its response.
      {
        ...base,
        hook_event_name: "PostToolUse",
        tool_name: "mcp__agent-hub__share_artifact",
        tool_use_id: "toolu_share",
        tool_input: { path: "out.md", title: "Report", extra: marker("share_extra") },
        tool_response: [{ type: "text", text: marker("share_response") }],
        mcp_server: marker("mcp_server"),
      },
      {
        ...base,
        hook_event_name: "Notification",
        notification_type: "idle_prompt",
        message: marker("message"),
      },
      {
        ...base,
        hook_event_name: "Stop",
        last_assistant_message: marker("last_assistant_message"),
      },
    ];
    for (const body of sequence) expect(await hook(body)).toBe(204);

    const snap = await snapshot();
    const session = snap.sessions.find((s) => s.sessionId === S1);
    expect(session).toMatchObject({
      state: "idle",
      live: true,
      origin: "unknown",
      relativeCwd: "src",
    });
    expect(snap.health.lastHookAt).not.toBeNull();
    const everything = [
      storeBytes(),
      api.logLines.join(""),
      JSON.stringify(events),
      JSON.stringify(snap),
      readFileSync(join(recordDir, RECORD_FILE), "utf8"),
    ];
    for (const text of everything) expect(text).not.toContain("MARKER-");
    // Only ids, event names, codes and counts are logged.
    const received = api.logLines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line.event === "hook_received");
    expect(received.map((line) => line.hook)).toEqual(sequence.map((b) => b.hook_event_name));
    expect(received[0]).toEqual({
      at: expect.any(String),
      level: "debug",
      event: "hook_received",
      hook: "SessionStart",
      sessionId: S1,
      receivedAt: expect.any(Number),
    });

    // Record mode: whitelisted values kept, every other value redacted.
    const recorded = readFileSync(join(recordDir, RECORD_FILE), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { at: number; payload: Record<string, unknown> });
    expect(recorded).toHaveLength(7);
    // The share tool's input keeps its share fields only; its response stays redacted.
    expect(recorded[4]?.payload).toEqual({
      session_id: S1,
      cwd,
      transcript_path: REDACTED,
      prompt_id: "p1",
      hook_event_name: "PostToolUse",
      tool_name: "mcp__agent-hub__share_artifact",
      tool_use_id: "toolu_share",
      tool_input: { path: "out.md", title: "Report" },
      tool_response: REDACTED,
      mcp_server: REDACTED,
    });
    // Only the share hook's signal carries share fields; the Edit input never leaves the handler.
    expect(admittedSignals.map((signal) => signal.share ?? null)).toEqual([
      null,
      null,
      null,
      null,
      { toolUseId: "toolu_share", path: "out.md", title: "Report", note: null },
      null,
      null,
    ]);
    expect(recorded[1]?.payload).toEqual({
      session_id: S1,
      cwd,
      transcript_path: REDACTED,
      prompt_id: "p1",
      hook_event_name: "UserPromptSubmit",
      prompt: REDACTED,
    });
  });

  it("drops a hook from outside every root for an unknown session without any trace", async () => {
    const outside = sandbox.dir("elsewhere");
    const seqBefore = api.bus.seq;
    const logsBefore = api.logLines.length;
    for (const event of ["SessionStart", "UserPromptSubmit", "PreToolUse", "Notification"]) {
      expect(
        await hook({
          hook_event_name: event,
          session_id: OUTSIDE_ID,
          cwd: outside,
          tool_name: "Bash",
          tool_use_id: "toolu_x",
          notification_type: "permission_prompt",
        }),
      ).toBe(204);
    }
    expect(api.bus.seq).toBe(seqBefore);
    expect(events).toEqual([]);
    expect(api.logLines.slice(logsBefore)).toEqual([]);
    expect(api.roster.entry(OUTSIDE_ID)).toBeUndefined();
    expect(api.roster.health.lastHookAt).toBeNull();
    expect(censusStorage.get(CENSUS_STORAGE_KEY)).toBeUndefined();
    expect(storeBytes()).not.toContain(OUTSIDE_ID);
    expect(readdirSync(recordDir)).toEqual([]);
    expect(JSON.stringify(await snapshot())).not.toContain(OUTSIDE_ID);
  });

  it("FB-24: ignores every hook of a command-listing run, even at a registered project cwd", async () => {
    const listingId = api.listing.register();
    const seqBefore = api.bus.seq;
    for (const event of ["SessionStart", "UserPromptSubmit", "PreToolUse", "Stop", "SessionEnd"]) {
      expect(
        await hook({
          hook_event_name: event,
          session_id: listingId,
          cwd: projectRoot,
          tool_name: "Bash",
          tool_use_id: "toolu_x",
          source: "startup",
        }),
      ).toBe(204);
    }
    expect(admittedSignals).toEqual([]);
    expect(api.bus.seq).toBe(seqBefore);
    expect(events).toEqual([]);
    expect(api.roster.entry(listingId)).toBeUndefined();
    expect(api.roster.health.lastHookAt).toBeNull();
    expect(censusStorage.get(CENSUS_STORAGE_KEY)).toBeUndefined();
    expect(storeBytes()).not.toContain(listingId);
    expect(readdirSync(recordDir)).toEqual([]);
    expect(JSON.stringify(await snapshot())).not.toContain(listingId);

    // Once the id is dropped (retention over) a hook with it is an ordinary one again; a
    // different id was never affected.
    await hook({ hook_event_name: "SessionStart", session_id: S1, cwd: projectRoot });
    expect(api.roster.entry(S1)).toBeDefined();
  });

  it("applies a hook of a known session whatever its cwd", async () => {
    await hook({ hook_event_name: "SessionStart", session_id: S1, cwd: projectRoot });
    const elsewhere = sandbox.dir("elsewhere");
    await hook({
      hook_event_name: "UserPromptSubmit",
      session_id: S1,
      cwd: elsewhere,
      prompt_id: "p",
    });
    expect(api.roster.entry(S1)?.record).toMatchObject({ state: "working", cwd: projectRoot });
  });

  it("persists the union of field names per event; a new census reads it back", async () => {
    await hook({ hook_event_name: "SessionStart", session_id: S1, cwd: projectRoot, source: "x" });
    await hook({ hook_event_name: "SessionStart", session_id: S1, cwd: projectRoot, model: "m" });
    await hook({
      hook_event_name: "Stop",
      session_id: S1,
      cwd: projectRoot,
      ["n".repeat(65)]: 1,
      last_assistant_message: "secret text",
    });
    const stored = (censusStorage.get(CENSUS_STORAGE_KEY) ?? {}) as {
      v: number;
      events: Record<string, Record<string, unknown>>;
    };
    const names = (event: string) => Object.keys(stored.events[event]);
    expect(stored.v).toBe(2);
    expect(names("SessionStart")).toEqual([
      "cwd",
      "hook_event_name",
      "model",
      "session_id",
      "source",
    ]);
    expect(names("Stop")).toEqual([
      "cwd",
      "hook_event_name",
      "last_assistant_message",
      "session_id",
    ]);
    expect(Object.values(stored.events.Stop).every((at) => typeof at === "number")).toBe(true);
    expect(new HookCensus(censusStorage).toJSON()).toEqual({
      SessionStart: names("SessionStart"),
      Stop: names("Stop"),
    });
    expect(JSON.stringify(stored)).not.toContain("secret text");
  });

  it("publishes lastHookAt in health.updated for the first hook", async () => {
    await hook({ hook_event_name: "SessionStart", session_id: S1, cwd: projectRoot });
    await hook({ hook_event_name: "UserPromptSubmit", session_id: S1, cwd: projectRoot });
    const health = events.filter((e) => e.type === "health.updated");
    expect(health).toHaveLength(1);
    const data = health[0]?.data as { health: { lastHookAt: string } } | undefined;
    expect(data?.health.lastHookAt).toEqual(expect.any(String));
    expect((await snapshot()).health.lastHookAt).toEqual(expect.any(String));
  });
});
