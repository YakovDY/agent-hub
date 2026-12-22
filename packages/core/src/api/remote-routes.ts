/** FB-99: `GET /api/v1/remote` and the commands `remote.enable` / `remote.disable`. */
import { CommandBase, CommandNames, ErrorCodes, type RemoteAccess } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import type { RemoteAccessResult, RemoteAccessService } from "../remote-access.ts";
import { accepted, type CommandOutcome, registerAsyncCommand, rejected } from "./commands.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

export type RemoteAccessPort = Pick<RemoteAccessService, "current" | "enable" | "disable">;

export function registerRemoteRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const remote = ctx.remote;
  if (!remote) return;
  app.get(
    "/api/v1/remote",
    { onRequest: requireToken(ctx) },
    async (): Promise<RemoteAccess> => remote.current(),
  );
  for (const [name, change] of [
    [CommandNames.remoteEnable, () => remote.enable()],
    [CommandNames.remoteDisable, () => remote.disable()],
  ] as const) {
    registerAsyncCommand(app, ctx, {
      name,
      schema: CommandBase,
      async run(body, call): Promise<CommandOutcome> {
        // Changing how the computer is reached is done at the computer.
        if (call.originKind !== "local") {
          return rejected(
            body.commandId,
            403,
            ErrorCodes.localOnly,
            "Only from the computer the hub runs on.",
          );
        }
        const result: RemoteAccessResult = await change();
        return result.ok
          ? accepted(body.commandId, { remote: result.remote })
          : rejected(
              body.commandId,
              409,
              ErrorCodes.remoteUnavailable,
              "The hub's address could not be changed.",
              { ...result.problem },
            );
      },
    });
  }
}
