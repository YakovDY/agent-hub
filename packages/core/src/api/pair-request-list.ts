/** FB-99/FB-104: what a person's device is asked to answer: pair requests and rights requests. */
import { type PairRequestList, toTime } from "@agent-hub/contract";
import { getDevice } from "../store/devices.ts";
import type { ApiContext } from "./server.ts";

export function pairRequestList(ctx: Pick<ApiContext, "auth" | "db">): PairRequestList {
  const rightsRequests = ctx.auth.rightsRequests.list().flatMap((entry) => {
    const device = getDevice(ctx.db, entry.deviceId);
    // Revoked, or granted meanwhile.
    if (!device || entry.rights.every((right) => device.rights?.includes(right))) return [];
    return [
      {
        deviceId: entry.deviceId,
        name: device.name,
        rights: entry.rights,
        createdAt: toTime(entry.createdAt),
        expiresAt: toTime(entry.expiresAt),
      },
    ];
  });
  return {
    items: ctx.auth.pairRequests.list(),
    ...(rightsRequests.length > 0 ? { rightsRequests } : {}),
  };
}
