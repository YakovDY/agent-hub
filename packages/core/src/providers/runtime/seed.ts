/**
 * `sessions.seed` rows (FB-49 P4b-1): a plugin's own stored sessions as persisted metadata only
 * (AD-18): no hub title, no seen marks, no memory-only fields. Ids are the plugin's own.
 */
import { toTime } from "@agent-hub/contract";
import type { StoredOwnSession } from "@agent-hub/contract/provider/v2";
import type { SessionRecord } from "../../store/sessions.ts";

export function storedOwnSession(record: SessionRecord, ownId: string): StoredOwnSession {
  return {
    sessionId: ownId,
    cwd: record.cwd,
    title: record.title,
    origin: record.origin,
    kind: record.kind,
    state: record.state,
    stateSince: toTime(record.stateSince),
    waitingFor: record.waitingFor,
    live: record.live,
    pid: record.pid,
    holder: record.holder,
    endReason: record.endReason,
    startedAt: record.startedAt === null ? null : toTime(record.startedAt),
    ...(record.createdAt == null ? {} : { createdAt: toTime(record.createdAt) }),
    lastActivityAt: toTime(record.lastActivityAt),
    lastTurnEndAt: record.lastTurnEndAt === null ? null : toTime(record.lastTurnEndAt),
    alert: record.alert,
    alertAt: record.alertAt === null ? null : toTime(record.alertAt),
    backgroundId: record.backgroundId,
    backgroundState: record.backgroundState,
    prompted: record.prompted,
    firstSeenAt: toTime(record.firstSeenAt),
    removedAt: record.removedAt === null ? null : toTime(record.removedAt),
    activityKind: record.activityKind,
    activitySince: toTime(record.activitySince),
    currentTool: record.currentTool,
    projectId: record.projectId,
    relativeCwd: record.relativeCwd,
    warning: record.warning,
    lastHookAt: record.lastHookAt === null ? null : toTime(record.lastHookAt),
  };
}
