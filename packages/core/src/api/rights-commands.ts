/**
 * FB-104: `devices.requestRights` (another hub, for itself: asks, grants nothing) and
 * `devices.setRights` (a person's device: the only way a paired hub gets a right, or loses one).
 */
import {
  CloseCodes,
  CommandNames,
  DeviceRight,
  DevicesRequestRights,
  DevicesSetRights,
  ErrorCodes,
  EventTypes,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { getDevice, hasPersonDevice, setDeviceRights, toWireDevice } from "../store/devices.ts";
import { accepted, registerCommand, rejected } from "./commands.ts";
import { pairRequestList } from "./pair-request-list.ts";
import type { ApiContext } from "./server.ts";

export function registerRightsCommands(app: FastifyInstance, ctx: ApiContext): void {
  const { auth, bus, db, log } = ctx;
  const changed = () => bus.publish(EventTypes.pairRequestsChanged, pairRequestList(ctx));

  registerCommand(app, ctx, {
    name: CommandNames.devicesRequestRights,
    schema: DevicesRequestRights,
    persist: true,
    run(body, call) {
      const device = getDevice(db, call.deviceId ?? "");
      if (device?.role !== "core") {
        return rejected(
          body.commandId,
          403,
          ErrorCodes.roleForbidden,
          "Only another hub asks for rights.",
        );
      }
      if (body.rights.every((right) => device.rights?.includes(right))) {
        return accepted(body.commandId, {});
      }
      if (!hasPersonDevice(db)) {
        return rejected(
          body.commandId,
          409,
          ErrorCodes.pairingUnavailable,
          "Nobody could confirm: no device of yours is paired with this hub.",
        );
      }
      const opened = auth.rightsRequests.open(device.id, body.rights);
      if (opened === null) {
        return rejected(
          body.commandId,
          429,
          ErrorCodes.rateLimited,
          "It was refused a moment ago; try again later.",
        );
      }
      return {
        ...accepted(body.commandId, {}),
        ...(opened.added
          ? {
              afterCommit: () => {
                log.info("rights_requested", { deviceId: device.id });
                changed();
              },
            }
          : {}),
      };
    },
  });

  registerCommand(app, ctx, {
    name: CommandNames.devicesSetRights,
    schema: DevicesSetRights,
    persist: true,
    run(body, call) {
      // The token was checked before the body was read; the device may be gone since.
      if (auth.roleOf(call.deviceId ?? "") !== "person") {
        return rejected(body.commandId, 403, ErrorCodes.roleForbidden, "This device may not.");
      }
      const device = getDevice(db, body.deviceId);
      if (!device) {
        return rejected(body.commandId, 404, ErrorCodes.deviceNotFound, "Unknown device.");
      }
      if (device.role !== "core") {
        return rejected(
          body.commandId,
          403,
          ErrorCodes.roleForbidden,
          "Only another hub has rights to change.",
        );
      }
      // What the open question asked for; without one, anything left out counts as refused.
      const asked = auth.rightsRequests.asked(device.id) ?? DeviceRight.options;
      setDeviceRights(db, device.id, body.rights);
      const row = { ...device, rights: [...new Set(body.rights)] };
      return {
        ...accepted(body.commandId, { device: toWireDevice(row, false) }),
        afterCommit: () => {
          // Refused, refused again from a second page, or taken back: the hub may not ask at once.
          auth.rightsRequests.end(device.id, {
            declined: asked.some((right) => !row.rights.includes(right)),
          });
          if (!row.rights.includes("gateway")) {
            // Nor is a code it asked for good any more (FB-116).
            auth.codes.dropDevice(device.id);
            auth.relays.closeDevice(device.id, CloseCodes.revoked, "right taken back");
          }
          log.info("device_rights_set", { deviceId: device.id, count: row.rights.length });
          bus.publish(EventTypes.deviceUpdated, { device: toWireDevice(row, false) });
          changed();
        },
      };
    },
  });
}
