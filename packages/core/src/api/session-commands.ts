import {
  CommandNames,
  ErrorCodes,
  EventTypes,
  SessionsMarkSeen,
  SessionsRemove,
  SessionsRemoveAsleep,
  SessionsRename,
  SessionsRestore,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { getProject } from "../store/projects.ts";
import { upsertSession } from "../store/sessions.ts";
import { accepted, registerCommand, rejected } from "./commands.ts";
import type { ApiContext } from "./server.ts";

/**
 * `sessions.remove` (R5, AD-26): a hub-only flag. The roster change and its write-through run
 * inside the command transaction; `session.removed {user}` goes out after commit whenever
 * this call newly sets the flag. That includes a session that crossed the roster window
 * after the last sweep: clients may still show it, and they ignore removals of rows they do
 * not hold. Removing an already removed session is accepted silently. Nothing is sent to the
 * agent, its process or its files.
 */
export function registerSessionCommands(app: FastifyInstance, ctx: ApiContext): void {
  const { auth, bus, db, log, roster } = ctx;

  registerCommand(app, ctx, {
    name: CommandNames.sessionsRemove,
    schema: SessionsRemove,
    persist: true,
    run(body) {
      const result = roster.remove(body.sessionId, auth.now());
      if (result === "not_found") {
        return rejected(body.commandId, 404, ErrorCodes.sessionNotFound, "Unknown session.");
      }
      if (result === "active") {
        return rejected(
          body.commandId,
          409,
          ErrorCodes.sessionActive,
          "The session is working or waiting; it can be removed when it is idle.",
        );
      }
      try {
        upsertSession(db, result.record);
      } catch (error) {
        roster.restoreRemovedAt(
          body.sessionId,
          result.previousRemovedAt,
          result.previousRestoredAt,
        );
        throw error;
      }
      const { sessionId, projectId } = result.record;
      return {
        ...accepted(body.commandId, {}),
        afterCommit: () => {
          log.info("session_removed", { sessionId });
          if (result.previousRemovedAt === null) {
            bus.publish(EventTypes.sessionRemoved, { sessionId, projectId, reason: "user" });
          }
        },
      };
    },
  });

  // FB-90: clears the removal of any session the core holds (live or not); idempotent.
  registerCommand(app, ctx, {
    name: CommandNames.sessionsRestore,
    schema: SessionsRestore,
    persist: true,
    run(body) {
      const result = roster.restore(body.sessionId, auth.now());
      if (result === "not_found") {
        return rejected(body.commandId, 404, ErrorCodes.sessionNotFound, "Unknown session.");
      }
      if (result.changed) {
        try {
          upsertSession(db, result.record);
        } catch (error) {
          roster.undoRestore(body.sessionId, result.previous);
          throw error;
        }
      }
      return {
        ...accepted(body.commandId, {}),
        afterCommit: () => {
          if (!result.changed) return;
          log.info("session_restored", { sessionId: body.sessionId });
          const session = roster.wireIfInRoster(body.sessionId, auth.now());
          if (session) {
            bus.publish(EventTypes.sessionAdded, { session });
            // FB-59: the client dropped the session's subagents when it left.
            ctx.watchdog.republish(body.sessionId);
          }
        },
      };
    },
  });

  registerCommand(app, ctx, {
    name: CommandNames.sessionsMarkSeen,
    schema: SessionsMarkSeen,
    persist: true,
    run(body) {
      const { found, announce } = markSessionSeen(ctx, body.sessionId, Date.parse(body.turnEndAt));
      if (!found) {
        return rejected(body.commandId, 404, ErrorCodes.sessionNotFound, "Unknown session.");
      }
      return { ...accepted(body.commandId, {}), afterCommit: announce };
    },
  });

  registerCommand(app, ctx, {
    name: CommandNames.sessionsRename,
    schema: SessionsRename,
    persist: true,
    run(body) {
      const title = parseHubTitle(body.title);
      if (title === "invalid") {
        return rejected(body.commandId, 400, ErrorCodes.titleInvalid, HUB_TITLE_MESSAGE);
      }
      const result = roster.setHubTitle(body.sessionId, title);
      if (result === "not_found") {
        return rejected(body.commandId, 404, ErrorCodes.sessionNotFound, "Unknown session.");
      }
      if (result.changed) {
        try {
          upsertSession(db, result.record);
        } catch (error) {
          roster.restoreHubTitle(body.sessionId, result.previous);
          throw error;
        }
      }
      return {
        ...accepted(body.commandId, {}),
        afterCommit: () => {
          if (!result.changed) return;
          log.info("session_renamed", { sessionId: body.sessionId, cleared: title === null });
          const session = roster.wireIfInRoster(body.sessionId, auth.now());
          if (session) bus.publish(EventTypes.sessionUpdated, { session });
        },
      };
    },
  });

  registerCommand(app, ctx, {
    name: CommandNames.sessionsRemoveAsleep,
    schema: SessionsRemoveAsleep,
    persist: true,
    run(body) {
      if (!getProject(db, body.projectId)) {
        return rejected(body.commandId, 404, ErrorCodes.projectNotFound, "Unknown project.");
      }
      const flagged = roster.removeAsleep(body.projectId, auth.now());
      try {
        for (const entry of flagged) {
          upsertSession(db, entry.record);
        }
      } catch (error) {
        for (const entry of flagged) {
          roster.restoreRemovedAt(
            entry.record.sessionId,
            entry.previousRemovedAt,
            entry.previousRestoredAt,
          );
        }
        throw error;
      }
      return {
        ...accepted(body.commandId, { removed: flagged.length }),
        afterCommit: () => {
          log.info("sessions_removed_asleep", {
            projectId: body.projectId,
            count: flagged.length,
          });
          for (const { record, visible } of flagged) {
            if (!visible) continue;
            bus.publish(EventTypes.sessionRemoved, {
              sessionId: record.sessionId,
              projectId: record.projectId,
              reason: "user",
            });
          }
        },
      };
    },
  });
}

export const HUB_TITLE_MAX = 120;
const HUB_TITLE_MESSAGE = `The title must be 1-${HUB_TITLE_MAX} characters without control characters.`;

/**
 * FB-57: a hub title as typed: trimmed; null or empty after trimming clears it (null);
 * "invalid" when over 120 characters or holding a control character. Logs never carry it.
 */
export function parseHubTitle(value: string | null): string | null | "invalid" {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
  if (trimmed.length > HUB_TITLE_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(trimmed))
    return "invalid";
  return trimmed;
}

/**
 * FB-26: moves the session's seen turn end (`turnEndAt` epoch ms; null: to the latest turn
 * end) and writes it through. Never moves back. `found` is false for an unknown session;
 * `announce` sends `session.updated` when the seen point moved (call it after commit). A
 * failed write puts memory back and throws.
 */
export function markSessionSeen(
  ctx: Pick<ApiContext, "bus" | "db" | "roster" | "auth" | "seen">,
  sessionId: string,
  turnEndAt: number | null,
): { found: boolean; announce: () => void } {
  const { auth, bus, db, roster } = ctx;
  const result = roster.markSeen(sessionId, turnEndAt);
  if (result === "not_found") return { found: false, announce: () => {} };
  if (!result.changed) return { found: true, announce: () => {} };
  try {
    upsertSession(db, result.record);
  } catch (error) {
    roster.restoreSeen(sessionId, result.previous);
    throw error;
  }
  return {
    found: true,
    announce: () => {
      const session = roster.wireIfInRoster(sessionId, auth.now());
      if (session) bus.publish(EventTypes.sessionUpdated, { session });
      // FB-83: a machine's session: its machine hears of it too.
      if (result.record.seenTurnEndAt !== null) {
        ctx.seen?.(sessionId, result.record.seenTurnEndAt);
      }
    },
  };
}
