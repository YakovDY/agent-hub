import { type Snapshot, toTime } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { listProjects, toWireProject } from "../store/projects.ts";
import { NOTHING_FOREIGN, snapshotForCore } from "./depth.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

/**
 * `GET /api/v1/snapshot`: the roster at `(epoch, seq)`. Built synchronously, so `seq` is
 * exactly the last event whose change it contains (events go out right after their commit).
 * Sessions come from the roster (live, or active within the roster window, not removed).
 */
export function registerSnapshotRoute(app: FastifyInstance, ctx: ApiContext): void {
  app.get(
    "/api/v1/snapshot",
    { onRequest: requireToken(ctx) },
    async (request): Promise<Snapshot> => {
      const snapshot: Snapshot = {
        epoch: ctx.bus.epoch,
        seq: ctx.bus.seq,
        generatedAt: toTime(ctx.auth.now()),
        core: ctx.snapshotCore(),
        health: ctx.health(),
        projects: listProjects(ctx.db).map(toWireProject),
        sessions: ctx.roster.rosterSessions(ctx.auth.now()),
        attention: ctx.attention.openSummaries(),
        subagents: ctx.watchdog.summaries(ctx.auth.now()),
        ...(ctx.providers ? { providers: ctx.providers() } : {}),
      };
      return request.deviceRole === "core"
        ? snapshotForCore(ctx.foreign ?? NOTHING_FOREIGN, snapshot)
        : snapshot;
    },
  );
}
