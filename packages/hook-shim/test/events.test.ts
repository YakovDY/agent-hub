import { readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";

const posix = posixOnly("no POSIX mode bits on Windows");

const EVENTS = new URL("../events.json", import.meta.url);
const SHIM = new URL("../agent-hub-hook", import.meta.url);

interface EventEntry {
  event: string;
  async: boolean;
  timeoutSec: number;
  maxTimeSec: number;
  epic: string;
  requiredFields: string[];
}

/** E02 (AD-38) adds `transcript_path` to every event. */
const BASE = ["hook_event_name", "session_id", "cwd", "transcript_path"];

/** The arch-epic's Hook shim protocol table (AD-27), E01 only. */
const TABLE: Array<[string, boolean, number, number, string[]]> = [
  ["SessionStart", true, 10, 3, []],
  ["SessionEnd", true, 10, 3, ["reason"]],
  ["UserPromptSubmit", true, 10, 3, ["prompt_id"]],
  ["PreToolUse", true, 10, 3, ["prompt_id", "tool_name", "tool_use_id"]],
  ["PostToolUse", true, 10, 3, ["tool_use_id"]],
  ["PostToolUseFailure", true, 10, 3, ["tool_use_id"]],
  ["PermissionDenied", true, 10, 3, ["tool_use_id"]],
  ["PermissionRequest", false, 86400, 86400, ["prompt_id", "tool_name", "tool_input"]],
  ["Notification", true, 10, 3, ["notification_type"]],
  ["Stop", true, 10, 3, ["prompt_id"]],
  ["StopFailure", true, 10, 3, ["prompt_id"]],
];

/** E04 (AD-70): the two subagent events, async, with their own required fields. */
const E04_TABLE: EventEntry[] = [
  {
    event: "SubagentStart",
    async: true,
    timeoutSec: 10,
    maxTimeSec: 3,
    epic: "E04",
    requiredFields: ["hook_event_name", "session_id", "agent_id", "agent_type", "transcript_path"],
  },
  {
    event: "SubagentStop",
    async: true,
    timeoutSec: 10,
    maxTimeSec: 3,
    epic: "E04",
    requiredFields: [
      "hook_event_name",
      "session_id",
      "agent_id",
      "agent_type",
      "transcript_path",
      "agent_transcript_path",
    ],
  },
];

/** The `HookMeta` whitelist: requiredFields may only name fields the ingress keeps. */
const WHITELIST = new Set([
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
  // Not in `HookMeta`, but a legal required field: the census keeps every top-level field name
  // (`fieldNamesOf`), and `PermissionRequest` needs `tool_input` for the held prompt (E03 AD-60).
  "tool_input",
]);

describe("events.json", () => {
  const file = JSON.parse(readFileSync(EVENTS, "utf8")) as {
    version: number;
    events: EventEntry[];
  };

  it("holds the 11 E01 events of the arch-epic table, then the two E04 events", () => {
    expect(file.version).toBe(1);
    expect(file.events).toEqual([
      ...TABLE.map(([event, async, timeoutSec, maxTimeSec, extra]) => ({
        event,
        async,
        timeoutSec,
        maxTimeSec,
        epic: event === "PermissionRequest" ? "E03" : "E01",
        requiredFields: [...BASE, ...extra],
      })),
      ...E04_TABLE,
    ]);
  });

  it("has the async subagent events (E04) and only whitelisted required fields", () => {
    const names = file.events.map((entry) => entry.event);
    expect(names.slice(-2)).toEqual(["SubagentStart", "SubagentStop"]);
    expect(new Set(names).size).toBe(names.length);
    for (const entry of file.events) {
      for (const field of entry.requiredFields) expect(WHITELIST.has(field), field).toBe(true);
    }
  });

  it("only PermissionRequest is synchronous (86400 s timeout and max time)", () => {
    const sync = file.events.filter((entry) => !entry.async);
    expect(sync).toEqual([expect.objectContaining({ event: "PermissionRequest" })]);
  });

  posix.it("ships the shim executable (mode 0755)", () => {
    expect(statSync(SHIM).mode & 0o777).toBe(0o755);
  });
});
