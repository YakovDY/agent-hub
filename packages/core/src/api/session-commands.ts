import { CommandNames, ErrorCodes, EventTypes, SessionsRemove } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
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
        roster.restoreRemovedAt(body.sessionId, result.previousRemovedAt);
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
}
