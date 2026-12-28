/**
 * FB-83/FB-99: `GET /api/v1/machines`, `GET /api/v1/machines/discover` and the commands
 * `machines.pair`, `machines.cancelPairing`, `machines.rename`, `machines.reconnect` and
 * `machines.remove`. Every one of them is for a person's device only. Needs `ctx.machines`;
 * without it nothing is registered.
 */
import {
  CommandNames,
  ErrorCodes,
  type FolderListing,
  MachineId,
  MachinesCancelPairing,
  MachinesOpen,
  MachinesPair,
  MachinesReconnect,
  MachinesRegisterProject,
  MachinesRemove,
  MachinesRename,
  MachinesRequestRights,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import type { MachineProjects } from "../domain/machine-projects.ts";
import type { Machines } from "../domain/machines.ts";
import { MachineError } from "../domain/machines-client.ts";
import { accepted, type CommandOutcome, registerAsyncCommand, rejected } from "./commands.ts";
import { ApiError } from "./errors.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

export type MachinesPort = Pick<
  Machines,
  "list" | "discover" | "pair" | "cancelPairing" | "rename" | "reconnect" | "remove" | "refreshSoon"
>;

export type MachineProjectsPort = Pick<
  MachineProjects,
  "folders" | "register" | "requestRights" | "open"
>;

async function outcome(
  commandId: string,
  run: () => Record<string, unknown> | Promise<Record<string, unknown>>,
): Promise<CommandOutcome> {
  try {
    return accepted(commandId, await run());
  } catch (error) {
    // The provider gateway answers with the API's own errors (FB-104).
    if (error instanceof ApiError) {
      return rejected(commandId, error.statusCode, error.code, error.message, error.details);
    }
    if (!(error instanceof MachineError)) throw error;
    return rejected(commandId, error.httpStatus, error.code, error.message, error.details);
  }
}

export function registerMachinesRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const machines = ctx.machines;
  if (!machines) return;
  const guard = { onRequest: requireToken(ctx) };
  app.get("/api/v1/machines", guard, async () => {
    // FB-116: what the gateways know may have changed; the answer does not wait for it.
    machines.refreshSoon();
    return machines.list();
  });
  app.get("/api/v1/machines/discover", guard, async () => machines.discover());

  registerAsyncCommand(app, ctx, {
    name: CommandNames.machinesPair,
    schema: MachinesPair,
    run: (body) => outcome(body.commandId, () => machines.pair(body)),
  });
  registerAsyncCommand(app, ctx, {
    name: CommandNames.machinesCancelPairing,
    schema: MachinesCancelPairing,
    run: (body) =>
      outcome(body.commandId, () => {
        machines.cancelPairing(body.pairingId);
        return {};
      }),
  });
  registerAsyncCommand(app, ctx, {
    name: CommandNames.machinesRename,
    schema: MachinesRename,
    run: (body) =>
      outcome(body.commandId, () => ({ machine: machines.rename(body.id, body.label) })),
  });
  registerAsyncCommand(app, ctx, {
    name: CommandNames.machinesReconnect,
    schema: MachinesReconnect,
    run: (body) =>
      outcome(body.commandId, async () => ({ machine: await machines.reconnect(body.id) })),
  });
  registerAsyncCommand(app, ctx, {
    name: CommandNames.machinesRemove,
    schema: MachinesRemove,
    run: (body) => outcome(body.commandId, () => machines.remove(body.id)),
  });
}

/**
 * FB-104: the folders and projects of another computer, for a person's device only. Routes of
 * their own: an older route would ignore an extra parameter and answer for this computer.
 */
export function registerMachineProjectRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const projects = ctx.machineProjects;
  if (!projects) return;

  app.get<{ Params: { id: string } }>(
    "/api/v1/machines/:id/folders",
    { onRequest: requireToken(ctx) },
    async (request): Promise<FolderListing> => {
      const { path, hidden } = request.query as { path?: string | string[]; hidden?: string };
      const id = MachineId.safeParse(request.params.id);
      if (!id.success) {
        throw new ApiError(404, ErrorCodes.machineNotFound, "Unknown machine.");
      }
      if (path !== undefined && (typeof path !== "string" || path.length > 4096)) {
        throw new ApiError(400, ErrorCodes.badRequest, "Invalid path.");
      }
      try {
        const listing = await projects.folders(id.data, {
          ...(path === undefined ? {} : { path }),
          hidden: hidden === "1",
        });
        ctx.log.info("machine_folders_listed", { result: "ok", count: listing.folders.length });
        return listing;
      } catch (error) {
        const known = error instanceof MachineError || error instanceof ApiError;
        ctx.log.info("machine_folders_listed", {
          result: known ? error.code : "internal",
          count: 0,
        });
        if (error instanceof MachineError) {
          throw new ApiError(error.httpStatus, error.code, error.message, error.details);
        }
        throw error;
      }
    },
  );

  registerAsyncCommand(app, ctx, {
    name: CommandNames.machinesOpen,
    schema: MachinesOpen,
    // The address may carry a one-time code: the answer is never stored.
    secret: true,
    run: (body) =>
      outcome(body.commandId, async () => ({ url: await projects.open(body.id, body.path) })),
  });
  registerAsyncCommand(app, ctx, {
    name: CommandNames.machinesRegisterProject,
    schema: MachinesRegisterProject,
    run: (body) =>
      outcome(body.commandId, async () => ({ project: await projects.register(body) })),
  });
  registerAsyncCommand(app, ctx, {
    name: CommandNames.machinesRequestRights,
    schema: MachinesRequestRights,
    run: (body) =>
      outcome(body.commandId, async () => {
        await projects.requestRights(body.id, body.rights);
        return {};
      }),
  });
}
