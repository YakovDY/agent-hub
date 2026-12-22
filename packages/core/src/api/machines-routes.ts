/**
 * FB-83/FB-99: `GET /api/v1/machines`, `GET /api/v1/machines/discover` and the commands
 * `machines.pair`, `machines.cancelPairing`, `machines.rename`, `machines.reconnect` and
 * `machines.remove`. Every one of them is for a person's device only. Needs `ctx.machines`;
 * without it nothing is registered.
 */
import {
  CommandNames,
  MachinesCancelPairing,
  MachinesPair,
  MachinesReconnect,
  MachinesRemove,
  MachinesRename,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import type { Machines } from "../domain/machines.ts";
import { MachineError } from "../domain/machines-client.ts";
import { accepted, type CommandOutcome, registerAsyncCommand, rejected } from "./commands.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

export type MachinesPort = Pick<
  Machines,
  "list" | "discover" | "pair" | "cancelPairing" | "rename" | "reconnect" | "remove"
>;

async function outcome(
  commandId: string,
  run: () => Record<string, unknown> | Promise<Record<string, unknown>>,
): Promise<CommandOutcome> {
  try {
    return accepted(commandId, await run());
  } catch (error) {
    if (!(error instanceof MachineError)) throw error;
    return rejected(commandId, error.httpStatus, error.code, error.message, error.details);
  }
}

export function registerMachinesRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const machines = ctx.machines;
  if (!machines) return;
  const guard = { onRequest: requireToken(ctx.auth.tokens) };
  app.get("/api/v1/machines", guard, async () => machines.list());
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
