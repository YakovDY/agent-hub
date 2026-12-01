import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CENSUS_FIELDS_MAX,
  fieldNamesOf,
  HOOK_EVENTS,
  HOOK_META_FIELDS,
  parseHookMeta,
  REDACTED,
  redactPayload,
} from "./meta.ts";

const EVENTS_JSON = new URL("../../../../hook-shim/events.json", import.meta.url);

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
      ].sort(),
    );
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
