import type { DevicesList } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { listDevices, toWireDevice } from "../store/devices.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

/** `GET /api/v1/devices`: every paired device, the caller marked `current`. */
export function registerDeviceRoutes(app: FastifyInstance, ctx: ApiContext): void {
  app.get(
    "/api/v1/devices",
    { onRequest: requireToken(ctx.auth.tokens) },
    async (request): Promise<DevicesList> => ({
      items: listDevices(ctx.db).map((row) => toWireDevice(row, row.id === request.deviceId)),
    }),
  );
}
