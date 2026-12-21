import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  agentCallOf,
  backgroundTasksOf,
  CENSUS_FIELDS_MAX,
  fieldNamesOf,
  HOOK_EVENTS,
  HOOK_META_FIELDS,
  isInterruptOf,
  parseHookMeta,
  REDACTED,
  redactPayload,
  SHARE_TOOL_NAME,
  shareFieldsOf,
  subagentFieldsOf,
} from "./meta.ts";

const EVENTS_JSON = new URL("../../../hook-shim/events.json", import.meta.url);

describe("HookMeta whitelist", () => {
  it("lists exactly the events of packages/hook-shim/events.json", () => {
    const file = JSON.parse(readFileSync(EVENTS_JSON, "utf8")) as {
      events: Array<{ event: string }>;
    };
    expect([...HOOK_EVENTS]).toEqual(file.events.map((entry) => entry.event));
  });

  it("is the arch-epic's 13 fields plus E02's transcript paths", () => {
    expect([...HOOK_META_FIELDS].sort()).toEqual(
      [
        "hook_event_name",
        "session_id",
        "cwd",
        "agent_id",
        "agent_type",
        "prompt_id",
        "tool_name",
        "tool_use_id",
        "notification_type",
        "source",
        "reason",
        "session_title",
        "permission_mode",
        "transcript_path",
        "agent_transcript_path",
        "error",
      ].sort(),
    );
  });

  it("keeps `error` only as a code of a StopFailure (FB-95)", () => {
    const base = { session_id: "s1", last_assistant_message: "Please run /login" };
    const kept = (body: Record<string, unknown>) => parseHookMeta({ ...base, ...body })?.error;
    expect(kept({ hook_event_name: "StopFailure", error: "authentication_failed" })).toBe(
      "authentication_failed",
    );
    expect(kept({ hook_event_name: "StopFailure", error: "Not logged in" })).toBeUndefined();
    expect(kept({ hook_event_name: "StopFailure", error: "a".repeat(65) })).toBeUndefined();
    expect(kept({ hook_event_name: "PostToolUseFailure", error: "failed" })).toBeUndefined();
    expect(kept({ hook_event_name: "StopFailure", error: { code: "x" } })).toBeUndefined();
  });

  it("keeps whitelisted strings only, drops content and non-strings", () => {
    const meta = parseHookMeta({
      hook_event_name: "PreToolUse",
      session_id: "s1",
      cwd: "/w/a",
      tool_name: "Bash",
      tool_use_id: "toolu_1",
      prompt_id: 42,
      agent_id: { nested: true },
      tool_input: { command: "secret" },
      prompt: "secret",
      transcript_path: "/t/s1.jsonl",
      agent_transcript_path: { nested: true },
    });
    expect(meta).toEqual({
      hook_event_name: "PreToolUse",
      session_id: "s1",
      cwd: "/w/a",
      tool_name: "Bash",
      tool_use_id: "toolu_1",
      transcript_path: "/t/s1.jsonl",
    });
  });

  it("drops values above their bound; no session_id or event name gives null", () => {
    expect(
      parseHookMeta({ hook_event_name: "Stop", session_id: "s1", prompt_id: "p".repeat(129) }),
    ).toEqual({ hook_event_name: "Stop", session_id: "s1" });
    expect(parseHookMeta({ hook_event_name: "Stop" })).toBeNull();
    expect(parseHookMeta({ hook_event_name: "Stop", session_id: "" })).toBeNull();
    expect(parseHookMeta({ hook_event_name: "Stop", session_id: "x".repeat(129) })).toBeNull();
    expect(parseHookMeta({ session_id: "s1" })).toBeNull();
  });

  it("lists bounded top-level names for the census", () => {
    const body: Record<string, unknown> = { a: 1, ["n".repeat(65)]: 2, b: { c: 3 } };
    expect(fieldNamesOf(body)).toEqual(["a", "b"]);
    const many = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`f${i}`, i]));
    expect(fieldNamesOf(many)).toHaveLength(CENSUS_FIELDS_MAX);
  });

  it("redacts every non-whitelisted value for record mode", () => {
    const body = {
      hook_event_name: "Stop",
      session_id: "s1",
      cwd: "/w/a",
      prompt_id: 7,
      last_assistant_message: "secret",
      background_tasks: [],
      transcript_path: "/Users/u/.claude/projects/-w-a/s1.jsonl",
      agent_transcript_path: "/Users/u/.claude/projects/-w-a/s1/subagents/agent-a1.jsonl",
    };
    const meta = parseHookMeta(body);
    if (!meta) throw new Error("no meta");
    expect(meta.transcript_path).toBe(body.transcript_path);
    expect(redactPayload(body, meta)).toEqual({
      hook_event_name: "Stop",
      session_id: "s1",
      cwd: "/w/a",
      prompt_id: REDACTED,
      last_assistant_message: REDACTED,
      background_tasks: REDACTED,
      transcript_path: REDACTED,
      agent_transcript_path: REDACTED,
    });
  });
});

describe("share fields (AD-45)", () => {
  const base = {
    hook_event_name: "PostToolUse",
    session_id: "s1",
    cwd: "/w/a",
    tool_name: SHARE_TOOL_NAME,
    tool_use_id: "toolu_1",
    tool_input: { path: "out.md", title: "Report", note: "Look at part 2" },
    tool_response: [{ type: "text", text: "Shared" }],
  };

  it("keeps path, title, note and tool_use_id of the share tool's PostToolUse only", () => {
    expect(shareFieldsOf(base)).toEqual({
      toolUseId: "toolu_1",
      path: "out.md",
      title: "Report",
      note: "Look at part 2",
    });
    expect(shareFieldsOf({ ...base, tool_input: { path: "a", title: "b" } })?.note).toBeNull();
    expect(shareFieldsOf({ ...base, hook_event_name: "PreToolUse" })).toBeNull();
    expect(shareFieldsOf({ ...base, tool_name: "Write" })).toBeNull();
    expect(shareFieldsOf({ ...base, tool_name: "mcp__other__share_artifact" })).toBeNull();
  });

  it("drops a share whose fields are missing, not strings or over their limits", () => {
    for (const tool_input of [
      undefined,
      "out.md",
      [],
      { title: "x" },
      { path: "", title: "x" },
      { path: "a", title: "" },
      { path: 7, title: "x" },
      { path: "a".repeat(4097), title: "x" },
      { path: "a", title: "x".repeat(201) },
      { path: "a", title: "x", note: "n".repeat(2001) },
      { path: "a", title: "x", note: 3 },
    ]) {
      expect(shareFieldsOf({ ...base, tool_input }), JSON.stringify(tool_input)).toBeNull();
    }
    expect(shareFieldsOf({ ...base, tool_use_id: undefined })).toBeNull();
    expect(shareFieldsOf({ ...base, tool_use_id: "t".repeat(129) })).toBeNull();
    const atLimits = { path: "a".repeat(4096), title: "x".repeat(200), note: "n".repeat(2000) };
    expect(shareFieldsOf({ ...base, tool_input: atLimits })).not.toBeNull();
  });

  it("record mode keeps the share fields for that tool only", () => {
    const meta = parseHookMeta(base);
    if (!meta) throw new Error("no meta");
    expect(redactPayload(base, meta)).toMatchObject({
      tool_input: { path: "out.md", title: "Report", note: "Look at part 2" },
      tool_response: REDACTED,
    });
    const write = { ...base, tool_name: "Write" };
    const writeMeta = parseHookMeta(write);
    if (!writeMeta) throw new Error("no meta");
    expect(redactPayload(write, writeMeta)).toMatchObject({
      tool_input: REDACTED,
      tool_response: REDACTED,
    });
  });
});

describe("E04 subagent extractors (AD-70)", () => {
  it("agentCallOf keeps run_in_background of Agent/Task PreToolUse only", () => {
    const pre = { hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Agent" };
    expect(agentCallOf({ ...pre, tool_input: { run_in_background: true, prompt: "x" } })).toEqual({
      runInBackground: true,
    });
    expect(
      agentCallOf({ ...pre, tool_name: "Task", tool_input: { run_in_background: false } }),
    ).toEqual({ runInBackground: false });
    expect(agentCallOf({ ...pre, tool_input: { run_in_background: "yes" } })).toEqual({
      runInBackground: null,
    });
    expect(agentCallOf({ ...pre })).toEqual({ runInBackground: null });
    expect(
      agentCallOf({ ...pre, tool_name: "Bash", tool_input: { run_in_background: true } }),
    ).toBeNull();
    expect(agentCallOf({ ...pre, hook_event_name: "PostToolUse" })).toBeNull();
  });

  it("backgroundTasksOf keeps id and status of subagent entries, never the description", () => {
    const stop = {
      hook_event_name: "Stop",
      session_id: "s1",
      background_tasks: [
        { id: "a1", type: "subagent", status: "running", description: "SECRET" },
        { id: "sh1", type: "shell", status: "running" },
        { id: "", type: "subagent" },
        "junk",
      ],
    };
    const tasks = backgroundTasksOf(stop);
    expect(tasks).toEqual([{ id: "a1", status: "running" }]);
    expect(JSON.stringify(tasks)).not.toContain("SECRET");
    expect(backgroundTasksOf({ ...stop, hook_event_name: "SubagentStop" })).toEqual(tasks);
    expect(backgroundTasksOf({ ...stop, background_tasks: [] })).toEqual([]);
    expect(backgroundTasksOf({ hook_event_name: "Stop", session_id: "s1" })).toBeNull();
    expect(backgroundTasksOf({ ...stop, hook_event_name: "PostToolUse" })).toBeNull();
  });

  it("isInterruptOf reads PostToolUseFailure only", () => {
    expect(isInterruptOf({ hook_event_name: "PostToolUseFailure", is_interrupt: true })).toBe(true);
    expect(isInterruptOf({ hook_event_name: "PostToolUseFailure" })).toBe(false);
    expect(isInterruptOf({ hook_event_name: "PostToolUse", is_interrupt: true })).toBeNull();
  });

  it("a failing Bash command (2.1.341 shape, spikes/fb36-probe) is not an interrupt", () => {
    const failing = {
      hook_event_name: "PostToolUseFailure",
      tool_name: "Bash",
      error: "x",
      is_interrupt: false,
      duration_ms: 30,
    };
    expect(isInterruptOf(failing)).toBe(false);
    expect(subagentFieldsOf(failing)).toEqual({ isInterrupt: false });
  });

  it("subagentFieldsOf is null when no extractor applies", () => {
    expect(subagentFieldsOf({ hook_event_name: "Notification" })).toBeNull();
    expect(subagentFieldsOf({ hook_event_name: "Stop" })).toEqual({ backgroundTasks: null });
  });

  it("record mode redacts background_tasks", () => {
    const body = {
      hook_event_name: "Stop",
      session_id: "s1",
      background_tasks: [{ id: "a1", type: "subagent", description: "SECRET" }],
    };
    const meta = parseHookMeta(body);
    if (!meta) throw new Error("no meta");
    expect(redactPayload(body, meta).background_tasks).toBe(REDACTED);
  });
});
