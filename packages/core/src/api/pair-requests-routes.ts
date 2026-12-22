/**
 * FB-99: another hub asks to be paired and a person's device answers. The three requester
 * routes take no token: they give nothing away and pair nothing by themselves.
 */
import {
  CommandNames,
  DeviceName,
  DeviceRights,
  DevicesAnswerPairRequest,
  ErrorCodes,
  EventTypes,
  type PairRequestCreated,
  type PairRequestList,
  PairRequestProof,
  type PairRequestRevealed,
  type PairRequestStatus,
  pairRequestCommit,
  toTime,
} from "@agent-hub/contract";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { ulid } from "ulid";
import { z } from "zod";
import {
  type DeviceRow,
  getDevice,
  getDeviceByThumbprint,
  hasPersonDevice,
  insertDevice,
  toWireDevice,
} from "../store/devices.ts";
import { KeyInvalidError, validatePublicKey } from "./auth/keys.ts";
import type { PairRequestEntry } from "./auth/pair-requests.ts";
import type { SourceBuckets, TokenBucket } from "./auth/rate-limit.ts";
import { accepted, registerCommand, rejected } from "./commands.ts";
import { ApiError } from "./errors.ts";
import { pairRequestList } from "./pair-request-list.ts";
import { parseBody, rateLimited, requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

/**
 * The name another hub gives itself, without what could mislead the one who confirms: control
 * characters, direction marks and invisible characters are dropped, line breaks and runs of
 * spaces become one space.
 */
function plainName(name: string): string {
  return name
    .replace(/\s+/gu, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}]/gu, "")
    .replace(/ {2,}/g, " ")
    .trim();
}

/**
 * The computer behind a request that came through the tunnel: the last `X-Forwarded-For`
 * entry, which the proxy on this computer writes itself. Null for a direct request.
 */
function sourceOf(request: FastifyRequest): string | null {
  if (request.originKind !== "remote") return null;
  const last = String(request.headers["x-forwarded-for"] ?? "")
    .split(",")
    .at(-1)
    ?.trim();
  return last ? last.slice(0, 64) : null;
}

/** The computer's own bucket first, so its flood takes nothing from the shared one. */
function limitedBySource(own: SourceBuckets, shared: TokenBucket) {
  const takeShared = rateLimited(shared);
  return async (request: FastifyRequest): Promise<void> => {
    const source = sourceOf(request);
    if (source !== null && !own.take(source)) {
      throw new ApiError(429, ErrorCodes.rateLimited, "Too many requests; try again later.");
    }
    await takeShared();
  };
}

/** As `PairRequestCreate`, but a malformed key is `key_invalid`, not `bad_request`. */
const CreateBody = z.object({
  name: DeviceName.transform(plainName).pipe(DeviceName),
  publicKey: z.record(z.string(), z.unknown()),
  role: z.literal("core"),
  commit: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  rights: DeviceRights.optional(),
});

export function registerPairRequestRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { auth, db, bus, log } = ctx;
  const changed = () => bus.publish(EventTypes.pairRequestsChanged, pairRequestList(ctx));

  const { limits } = auth;
  const limitCreate = limitedBySource(limits.pairRequestBySource, limits.pairRequest);
  const limitProof = limitedBySource(limits.pairStatusBySource, limits.pairStatus);

  /** The request whose commit the body's `clientNonce` opens, else 404 or 403. */
  async function proven(
    requestId: string,
    body: unknown,
  ): Promise<{ entry: PairRequestEntry; clientNonce: string }> {
    const { clientNonce } = parseBody(PairRequestProof, body);
    const entry = await auth.pairRequests.prove(requestId, clientNonce);
    if (entry === "not_found") {
      throw new ApiError(404, ErrorCodes.pairRequestNotFound, "Unknown pair request.");
    }
    if (entry === "mismatch") {
      throw new ApiError(403, ErrorCodes.pairRequestMismatch, "The nonce does not fit.");
    }
    return { entry, clientNonce };
  }

  app.post(
    "/api/v1/pair/requests",
    { onRequest: limitCreate },
    async (request): Promise<PairRequestCreated> => {
      const body = parseBody(CreateBody, request.body);
      let key: Awaited<ReturnType<typeof validatePublicKey>>;
      try {
        key = await validatePublicKey(body.publicKey);
      } catch (error) {
        if (!(error instanceof KeyInvalidError)) throw error;
        throw new ApiError(400, ErrorCodes.keyInvalid, error.message);
      }
      if (getDeviceByThumbprint(db, key.thumbprint)) {
        throw new ApiError(409, ErrorCodes.keyAlreadyPaired, "This key is already paired.");
      }
      if (!hasPersonDevice(db)) {
        throw new ApiError(
          409,
          ErrorCodes.pairingUnavailable,
          "Nobody could confirm: no device of yours is paired with this hub.",
        );
      }
      const shown = auth.pairRequests.list().length;
      const entry = auth.pairRequests.create({
        name: body.name,
        key,
        origin: request.originKind,
        source: sourceOf(request),
        commit: body.commit,
        ...(body.rights ? { rights: body.rights } : {}),
      });
      if (entry === null) {
        throw new ApiError(429, ErrorCodes.pairRequestsFull, "Too many pair requests are open.");
      }
      log.info("pair_request_created", { requestId: entry.requestId });
      // It replaced one that a page shows.
      if (auth.pairRequests.list().length < shown) changed();
      return {
        requestId: entry.requestId,
        nonceCommit: await pairRequestCommit(entry.nonce),
        expiresAt: toTime(entry.expiresAt),
      };
    },
  );

  app.post<{ Params: { requestId: string } }>(
    "/api/v1/pair/requests/:requestId/reveal",
    { onRequest: limitProof },
    async (request): Promise<PairRequestRevealed> => {
      const { entry, clientNonce } = await proven(request.params.requestId, request.body);
      if (await auth.pairRequests.reveal(entry, clientNonce)) changed();
      const status = auth.pairRequests.stateOf(entry);
      // Only for a request a person was shown: until then the requester cannot know the code.
      return entry.code === null ? { status } : { status, nonce: entry.nonce };
    },
  );

  app.post<{ Params: { requestId: string } }>(
    "/api/v1/pair/requests/:requestId/status",
    { onRequest: limitProof },
    async (request): Promise<PairRequestStatus> => {
      const { entry } = await proven(request.params.requestId, request.body);
      const status = auth.pairRequests.stateOf(entry);
      if (status !== "accepted" || entry.answer?.state !== "accepted") return { status };
      const device = getDevice(db, entry.answer.deviceId);
      // Revoked again before the requester saw it.
      return device ? { status, device: toWireDevice(device, true) } : { status: "declined" };
    },
  );

  app.get(
    "/api/v1/pair/requests",
    { onRequest: requireToken(ctx) },
    async (): Promise<PairRequestList> => pairRequestList(ctx),
  );

  registerCommand(app, ctx, {
    name: CommandNames.devicesAnswerPairRequest,
    schema: DevicesAnswerPairRequest,
    persist: true,
    run(body, call) {
      // The token was checked before the body was read; the device may be gone since.
      if (auth.roleOf(call.deviceId ?? "") !== "person") {
        return rejected(body.commandId, 403, ErrorCodes.roleForbidden, "This device may not.");
      }
      const entry = auth.pairRequests.waiting(body.requestId);
      if (entry === null) {
        return rejected(
          body.commandId,
          404,
          ErrorCodes.pairRequestNotFound,
          "This pair request is over.",
        );
      }
      if (!body.accept) {
        return {
          ...accepted(body.commandId, { deviceId: null }),
          afterCommit: () => {
            auth.pairRequests.answer(entry, { state: "declined" });
            log.info("pair_request_declined", { requestId: entry.requestId });
            changed();
          },
        };
      }
      if (getDeviceByThumbprint(db, entry.key.thumbprint)) {
        return rejected(
          body.commandId,
          409,
          ErrorCodes.keyAlreadyPaired,
          "This key is already paired.",
        );
      }
      const row: DeviceRow = {
        id: `dev_${ulid()}`,
        name: entry.name,
        publicKeyJwk: entry.key.jwk,
        thumbprint: entry.key.thumbprint,
        createdAt: auth.now(),
        lastSeenAt: null,
        origin: entry.origin,
        formFactor: "desktop",
        push: false,
        role: "core",
        // Only what was asked and also named by the dialog that was answered.
        rights: entry.rights.filter((right) => body.rights?.includes(right)),
      };
      insertDevice(db, row);
      return {
        ...accepted(body.commandId, { deviceId: row.id }),
        afterCommit: () => {
          auth.pairRequests.answer(entry, { state: "accepted", deviceId: row.id });
          log.info("device_paired", { deviceId: row.id, requestId: entry.requestId });
          bus.publish(EventTypes.devicePaired, { device: toWireDevice(row, false) });
          changed();
        },
      };
    },
  });
}
