/**
 * FB-64 D4: `GET /api/v1/updates` and the commands `updates.check`, `updates.install`,
 * `updates.rollback` and `updates.configure` (FB-108). Needs `ctx.updates`; without it nothing is registered. The commands are
 * async and idempotent by `commandId` like the steer commands; of an install only the answer is
 * stored, never an address or a path.
 */
import {
  CommandNames,
  type UpdateStatus,
  UpdatesCheck,
  UpdatesConfigure,
  UpdatesInstall,
  UpdatesRollback,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import type { UpdateOutcome } from "../domain/updates/service.ts";
import { accepted, registerAsyncCommand, rejected } from "./commands.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

/** The part of `UpdateService` the routes use. */
export interface UpdatesPort {
  enabled: boolean;
  status(): UpdateStatus;
  check(manual: boolean): Promise<UpdateStatus>;
  install(request: {
    version: string;
    acceptSettings?: boolean | undefined;
  }): Promise<UpdateOutcome>;
  rollback(request: {
    version: string;
    acceptDataLoss?: boolean | undefined;
    acceptSettings?: boolean | undefined;
  }): Promise<UpdateOutcome>;
  configure(autoInstall: boolean): UpdateOutcome;
}

function answer(commandId: string, outcome: UpdateOutcome) {
  return outcome.ok
    ? accepted(commandId, { updates: outcome.status })
    : rejected(commandId, outcome.httpStatus, outcome.code, outcome.message, outcome.details);
}

export function registerUpdatesRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const updates = ctx.updates;
  if (!updates) return;
  app.get("/api/v1/updates", { onRequest: requireToken(ctx) }, async () => updates.status());

  registerAsyncCommand(app, ctx, {
    name: CommandNames.updatesCheck,
    schema: UpdatesCheck,
    async run(body) {
      if (!updates.enabled) {
        return rejected(body.commandId, 422, "unsupported", "This hub runs from a checkout.");
      }
      return accepted(body.commandId, { updates: await updates.check(true) });
    },
  });
  registerAsyncCommand(app, ctx, {
    name: CommandNames.updatesInstall,
    schema: UpdatesInstall,
    run: async (body) =>
      answer(
        body.commandId,
        await updates.install({ version: body.version, acceptSettings: body.acceptSettings }),
      ),
  });
  registerAsyncCommand(app, ctx, {
    name: CommandNames.updatesRollback,
    schema: UpdatesRollback,
    run: async (body) =>
      answer(
        body.commandId,
        await updates.rollback({
          version: body.version,
          acceptDataLoss: body.acceptDataLoss,
          acceptSettings: body.acceptSettings,
        }),
      ),
  });
  registerAsyncCommand(app, ctx, {
    name: CommandNames.updatesConfigure,
    schema: UpdatesConfigure,
    run: async (body) => answer(body.commandId, updates.configure(body.autoInstall)),
  });
}
