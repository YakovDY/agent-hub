/**
 * The runtime's per-session memory (FB-49) and the pure conversions around it: a plugin's
 * `session.upsert` / `session.ended` into the roster's `ProviderBatchItem`, and the
 * `ProviderView` that shows the memory on the wire. Shared by the runtime and by the P4b-2a
 * parity harness, which feeds a second plain `Roster` through the very same code.
 */
import type { Session, SessionContext, SteerCapabilities } from "@agent-hub/contract";
import { type EventSchemas, PROVIDER_V2_LIMITS } from "@agent-hub/contract/provider/v2";
import type { z } from "zod";
import {
  type ProviderBatchItem,
  type ProviderUpsert,
  type ProviderView,
  WATCH_ONLY,
} from "../../domain/roster.ts";

export type UpsertData = z.infer<(typeof EventSchemas)["session.upsert"]>;
export type EndedData = z.infer<(typeof EventSchemas)["session.ended"]>;

export interface SessionMemory {
  steer?: SteerCapabilities;
  model?: Session["model"];
  effort?: Session["effort"];
  effortSource?: Session["effortSource"];
  permissionMode?: Session["permissionMode"];
  backgroundTasks?: Session["backgroundTasks"];
  toolErrorAt?: Session["toolErrorAt"];
  context?: SessionContext | null;
  /** FB-115: the proposed next message (text of the conversation: never stored or logged). */
  suggestion?: Session["suggestion"];
  warning?: string | null;
  /** P4b-1: shown on the wire in place of stored fields, never stored. */
  display?: UpsertData["display"];
  /** FB-83 R6, a machine's session: the files shared in it there. */
  artifactCount?: number;
  contextAt: number;
}

/** `settings(coreSessionId, modelRead, effortRead)`: the model and effort wire fields, if any. */
export type MemorySettings = (
  coreSessionId: string,
  modelRead: string | null,
  effortRead: string | null,
) => Partial<Session> | undefined;

/** One `session.upsert` as the roster takes it, with the closure that applies its memory part. */
export function upsertItemOf(
  sessions: Map<string, SessionMemory>,
  coreId: string,
  data: UpsertData,
  now: () => number,
): Extract<ProviderBatchItem, { kind: "upsert" }> {
  const apply = () => {
    const memory = sessions.get(coreId) ?? { contextAt: 0 };
    if (data.steer !== undefined) memory.steer = data.steer;
    if (data.model !== undefined) memory.model = data.model;
    if (data.effort !== undefined) memory.effort = data.effort;
    if (data.effortSource !== undefined) memory.effortSource = data.effortSource;
    if (data.permissionMode !== undefined) memory.permissionMode = data.permissionMode;
    if (data.backgroundTasks !== undefined) memory.backgroundTasks = data.backgroundTasks;
    if (data.toolErrorAt !== undefined) memory.toolErrorAt = data.toolErrorAt;
    if (data.suggestion !== undefined) memory.suggestion = data.suggestion;
    if (data.warning !== undefined) memory.warning = data.warning;
    if (data.artifactCount !== undefined) memory.artifactCount = data.artifactCount;
    if (data.display !== undefined) {
      if (data.display === null) delete memory.display;
      else memory.display = data.display;
    }
    if (data.context !== undefined) {
      const at = now();
      if (data.context === null) {
        memory.context = null;
      } else if (at - memory.contextAt >= PROVIDER_V2_LIMITS.contextMinIntervalMs) {
        // At most one context update per 10 s per session; a faster one is dropped (AD-118).
        memory.context = data.context;
        memory.contextAt = at;
      }
    }
    sessions.set(coreId, memory);
  };
  const upsert: ProviderUpsert = {};
  if (data.cwd !== undefined) upsert.cwd = data.cwd;
  if (data.state !== undefined) upsert.state = data.state;
  if (data.waitingFor !== undefined) upsert.waitingFor = data.waitingFor;
  if (data.activity !== undefined) upsert.activity = data.activity;
  if (data.title !== undefined) upsert.title = data.title;
  if (data.pid !== undefined) upsert.pid = data.pid;
  if (data.live !== undefined) upsert.live = data.live;
  if (data.origin !== undefined) upsert.origin = data.origin;
  if (data.holder !== undefined) upsert.holder = data.holder;
  if (data.endReason !== undefined) upsert.endReason = data.endReason;
  if (data.startedAt !== undefined) {
    upsert.startedAt = data.startedAt === null ? null : Date.parse(data.startedAt);
  }
  const ms = (value: string) => Date.parse(value);
  if (data.createdAt != null) upsert.createdAt = ms(data.createdAt);
  const msOrNull = (value: string | null) => (value === null ? null : Date.parse(value));
  if (data.at !== undefined) upsert.at = ms(data.at);
  if (data.stateSince !== undefined) upsert.stateSince = ms(data.stateSince);
  if (data.activitySince !== undefined) upsert.activitySince = ms(data.activitySince);
  if (data.lastActivityAt !== undefined) upsert.lastActivityAt = ms(data.lastActivityAt);
  if (data.lastTurnEndAt !== undefined) upsert.lastTurnEndAt = msOrNull(data.lastTurnEndAt);
  if (data.alert !== undefined) upsert.alert = data.alert;
  if (data.alertAt !== undefined) upsert.alertAt = msOrNull(data.alertAt);
  if (data.kind !== undefined) upsert.kind = data.kind;
  if (data.backgroundId !== undefined) upsert.backgroundId = data.backgroundId;
  if (data.backgroundState !== undefined) upsert.backgroundState = data.backgroundState;
  if (data.prompted !== undefined) upsert.prompted = data.prompted;
  if (data.removed !== undefined) upsert.removed = data.removed;
  if (data.hubOwned !== undefined) upsert.hubOwned = data.hubOwned;
  if (data.workedAt !== undefined) upsert.workedAt = ms(data.workedAt);
  if (data.lastHookAt !== undefined) upsert.lastHookAt = msOrNull(data.lastHookAt);
  return { kind: "upsert", sessionId: coreId, data: upsert, apply };
}

/** One `session.ended` as the roster takes it; its memory is dropped in the same change. */
export function endedItemOf(
  sessions: Map<string, SessionMemory>,
  coreId: string,
  data: EndedData,
): Extract<ProviderBatchItem, { kind: "ended" }> {
  return {
    kind: "ended",
    sessionId: coreId,
    apply: () => {
      sessions.delete(coreId);
    },
    data: { state: data.state, ...(data.endReason ? { endReason: data.endReason } : {}) },
  };
}

/** The wire form of the memory: what a session's `ProviderView` adds to the stored record. */
export function memoryView(
  sessions: ReadonlyMap<string, SessionMemory>,
  settings?: MemorySettings,
): ProviderView {
  return {
    wire: (record) => {
      const memory = sessions.get(record.sessionId);
      const extra: Partial<Session> = {};
      const display = memory?.display;
      // Key order is the wire's: title, tool error, settings, background, display, steer.
      if (display?.title !== undefined) {
        extra.title = record.hubTitle ?? display.title ?? record.title;
      }
      if (memory?.toolErrorAt !== undefined) extra.toolErrorAt = memory.toolErrorAt;
      if (memory?.model !== undefined) extra.model = memory.model;
      if (memory?.effort !== undefined) extra.effort = memory.effort;
      if (memory?.effortSource !== undefined) extra.effortSource = memory.effortSource;
      if (memory?.permissionMode !== undefined) extra.permissionMode = memory.permissionMode;
      if (settings) {
        Object.assign(
          extra,
          settings(record.sessionId, memory?.model?.value ?? null, memory?.effort ?? null),
        );
      }
      if (
        memory?.backgroundTasks !== undefined &&
        memory.backgroundTasks.length > 0 &&
        record.live
      ) {
        extra.backgroundTasks = memory.backgroundTasks;
      }
      if (display?.state !== undefined) extra.state = display.state;
      if (display?.waitingFor !== undefined) extra.waitingFor = display.waitingFor;
      if (display?.stateSince !== undefined) extra.stateSince = display.stateSince;
      if (display?.activity !== undefined) extra.activity = display.activity;
      if (memory?.context !== undefined) extra.context = memory.context;
      if (memory?.suggestion !== undefined) {
        // Offered only between turns of a live session.
        const idle = record.live && (display?.state ?? record.state) === "idle";
        extra.suggestion = idle ? memory.suggestion : null;
      }
      return { ...extra, steer: memory?.steer ?? WATCH_ONLY };
    },
    warning: (record) => sessions.get(record.sessionId)?.warning ?? null,
  };
}
