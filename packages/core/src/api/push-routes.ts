import {
  CommandNames,
  ErrorCodes,
  EventTypes,
  PushSubscribe,
  PushTest,
  PushUnsubscribe,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { getDevice, toWireDevice } from "../store/devices.ts";
import { deletePush, upsertPush } from "../store/push.ts";
import { accepted, registerAsyncCommand, registerCommand, rejected } from "./commands.ts";
import { ApiError } from "./errors.ts";
import { endpointProblem, keysProblem } from "./push/endpoint.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

/** `GET /api/v1/push/key` and `push.subscribe`, `push.unsubscribe`, `push.test` (AD-74, AD-75). */
export function registerPushRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { db, bus, push } = ctx;

  /** `device.updated` with the device as it is now (nothing when the device is gone). */
  const announce = (deviceId: string) => {
    const row = getDevice(db, deviceId);
    if (row) bus.publish(EventTypes.deviceUpdated, { device: toWireDevice(row, false) });
  };

  app.get("/api/v1/push/key", { onRequest: requireToken(ctx.auth.tokens) }, async () => {
    if (!push.enabled) throw new ApiError(409, ErrorCodes.pushDisabled, "Web Push is turned off.");
    return { vapidPublicKey: push.vapidPublicKey };
  });

  registerCommand(app, ctx, {
    name: CommandNames.pushSubscribe,
    schema: PushSubscribe,
    persist: true,
    run(body, call) {
      if (!push.enabled) {
        return rejected(body.commandId, 409, ErrorCodes.pushDisabled, "Web Push is turned off.");
      }
      const { endpoint, keys } = body.subscription;
      const problem = endpointProblem(endpoint, push.endpointHosts) ?? keysProblem(keys);
      if (problem !== null || call.deviceId === null) {
        return rejected(
          body.commandId,
          400,
          ErrorCodes.pushEndpointInvalid,
          `The push subscription is not acceptable (${problem ?? "device"}).`,
        );
      }
      const deviceId = call.deviceId;
      const moved = upsertPush(db, {
        deviceId,
        endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
        createdAt: ctx.auth.now(),
        lastOkAt: null,
        failures: 0,
        failingSince: null,
      });
      return {
        ...accepted(body.commandId, {}),
        afterCommit: () => {
          announce(deviceId);
          for (const other of moved) announce(other);
        },
      };
    },
  });

  registerCommand(app, ctx, {
    name: CommandNames.pushUnsubscribe,
    schema: PushUnsubscribe,
    persist: true,
    run(body, call) {
      const deviceId = call.deviceId;
      const removed = deviceId !== null && deletePush(db, deviceId);
      return {
        ...accepted(body.commandId, {}),
        afterCommit: () => {
          if (removed && deviceId !== null) announce(deviceId);
        },
      };
    },
  });

  registerAsyncCommand(app, ctx, {
    name: CommandNames.pushTest,
    schema: PushTest,
    async run(body, call) {
      if (!push.enabled) {
        return rejected(body.commandId, 409, ErrorCodes.pushDisabled, "Web Push is turned off.");
      }
      const result =
        call.deviceId === null ? "not_subscribed" : await push.sender.sendTest(call.deviceId);
      if (result === "not_subscribed") {
        return rejected(
          body.commandId,
          409,
          ErrorCodes.pushNotSubscribed,
          "This device has no push subscription.",
        );
      }
      return accepted(body.commandId, { delivered: result.delivered });
    },
  });
}
