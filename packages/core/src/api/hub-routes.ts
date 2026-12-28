/** FB-126: `hub.configure`. Needs `ctx.deviceName`; without it nothing is registered. */
import { CommandNames, ErrorCodes, EventTypes, HubConfigure } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { accepted, registerAsyncCommand, rejected } from "./commands.ts";
import type { ApiContext } from "./server.ts";

export function registerHubRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const name = ctx.deviceName;
  if (!name) return;
  registerAsyncCommand(app, ctx, {
    name: CommandNames.hubConfigure,
    schema: HubConfigure,
    run: async (body) => {
      try {
        name.set(body.deviceName);
      } catch {
        ctx.log.error("hub_config_write_failed", {});
        return rejected(
          body.commandId,
          500,
          ErrorCodes.internal,
          "The setting could not be saved.",
        );
      }
      const data = name.current();
      ctx.bus.publish(EventTypes.hubUpdated, data);
      return accepted(body.commandId, data);
    },
  });
}
