/**
 * FB-49 (AD-103): a v1 plugin's reports as v2 events. A `session` report is the full picture of
 * a live session; `ended` ends it. The plugin has no capabilities beyond `sessions`, and its
 * sessions carry no `steer`, so the roster shows them watch-only.
 */
import type { ParsedReport } from "@agent-hub/contract/provider";
import type { EventData, EventName } from "@agent-hub/contract/provider/v2";
import { activityKindOf } from "../../domain/activity.ts";

export const V1_CAPABILITIES = Object.freeze({ sessions: true as const });

export type AdaptedEvent =
  | { ev: "session.upsert"; data: EventData<"session.upsert"> }
  | { ev: "session.ended"; data: EventData<"session.ended"> };

export type { EventName };

export function adaptV1Report(report: ParsedReport): AdaptedEvent {
  if (report.type === "ended") {
    return { ev: "session.ended", data: { sessionId: report.sessionId, state: report.state } };
  }
  // The same rule the roster applies to a v1 report: the plugin's activity counts only while
  // working; the tool follows the state table.
  const derived = activityKindOf(report.state, report.tool);
  const kind = report.state === "working" && report.activity ? report.activity : derived.kind;
  return {
    ev: "session.upsert",
    data: {
      sessionId: report.sessionId,
      cwd: report.cwd,
      state: report.state,
      waitingFor: report.waitingFor,
      title: report.title,
      pid: report.pid,
      live: true,
      endReason: null,
      activity: { kind, tool: derived.tool },
    },
  };
}
