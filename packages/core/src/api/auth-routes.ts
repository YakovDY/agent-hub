import {
  AuthChallengeRequest,
  type AuthChallengeResponse,
  AuthTokenRequest,
  type AuthTokenResponse,
  authChallengeMessage,
  DeviceName,
  DeviceRole,
  ErrorCodes,
  EventTypes,
  FormFactor,
  type PairResponse,
  toTime,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { ulid } from "ulid";
import { z } from "zod";
import {
  type DeviceRow,
  getDevice,
  getDeviceByThumbprint,
  insertDevice,
  touchDeviceLastSeen,
  toWireDevice,
} from "../store/devices.ts";
import {
  importPublicKey,
  KeyInvalidError,
  validatePublicKey,
  verifySignature,
} from "./auth/keys.ts";
import { ApiError } from "./errors.ts";
import { parseBody, rateLimited } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

/** `pair` body before key validation: a malformed key is `key_invalid`, not `bad_request`. */
const PairBody = z.object({
  code: z.string().max(64),
  name: DeviceName,
  publicKey: z.record(z.string(), z.unknown()),
  formFactor: FormFactor.optional(),
  role: DeviceRole.optional(),
});

const CODE_STATUS: Record<string, number> = {
  [ErrorCodes.pairingCodeInvalid]: 401,
  [ErrorCodes.pairingCodeExpired]: 401,
  [ErrorCodes.pairingLocked]: 429,
};

const CODE_MESSAGE: Record<string, string> = {
  [ErrorCodes.pairingCodeInvalid]: "Pairing code is not valid.",
  [ErrorCodes.pairingCodeExpired]: "Pairing code has expired.",
  [ErrorCodes.pairingLocked]: "Too many wrong tries; create a new pairing code.",
};

/** At most 64 characters (`DeviceName`), the hub's name kept at the end. */
export function viaName(name: string, hub: string): string {
  const suffix = ` · ${[...hub].slice(0, 30).join("")}`;
  let head = "";
  for (const char of name) {
    if (head.length + char.length + suffix.length > 64) break;
    head += char;
  }
  return `${head}${suffix}`;
}

/** `POST /api/v1/pair`, `/auth/challenge` and `/auth/token`: the only unauthenticated v1 routes. */
export function registerAuthRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { auth, db, bus, log } = ctx;

  app.post(
    "/api/v1/pair",
    { onRequest: rateLimited(auth.limits.pair) },
    async (request): Promise<PairResponse> => {
      const body = parseBody(PairBody, request.body);

      // The key is checked before the code, so a bad key never consumes or burns a code.
      let key: Awaited<ReturnType<typeof validatePublicKey>>;
      try {
        key = await validatePublicKey(body.publicKey);
      } catch (error) {
        if (!(error instanceof KeyInvalidError)) throw error;
        throw new ApiError(400, ErrorCodes.keyInvalid, error.message);
      }
      if (getDeviceByThumbprint(db, key.thumbprint)) {
        throw new ApiError(400, ErrorCodes.keyInvalid, "This key is already paired.");
      }

      const check = auth.codes.check(body.code, request.originKind);
      if (!check.ok) {
        log.info("pairing_refused", { reason: check.error });
        throw new ApiError(
          CODE_STATUS[check.error] ?? 401,
          check.error,
          CODE_MESSAGE[check.error] ?? "",
        );
      }
      // FB-116: a code a linked hub asked for pairs a person's device, nothing else.
      if (check.viaHub && body.role === "core") {
        throw new ApiError(401, ErrorCodes.pairingCodeInvalid, "Pairing code is not valid.");
      }
      auth.codes.consume(check.code);

      const row: DeviceRow = {
        id: `dev_${ulid()}`,
        // It says which hub it came through; the client cannot leave that out.
        name: check.viaHub ? viaName(body.name, check.viaHub.name) : body.name,
        publicKeyJwk: key.jwk,
        thumbprint: key.thumbprint,
        createdAt: auth.now(),
        lastSeenAt: null,
        origin: request.originKind,
        formFactor: body.formFactor ?? "desktop",
        push: false,
        role: body.role ?? "person",
      };
      insertDevice(db, row);
      log.info("device_paired", {
        deviceId: row.id,
        ...(check.viaHub ? { via: check.viaHub.id } : {}),
      });
      bus.publish(EventTypes.devicePaired, { device: toWireDevice(row, false) });
      return { device: toWireDevice(row, true) };
    },
  );

  app.post(
    "/api/v1/auth/challenge",
    { onRequest: rateLimited(auth.limits.auth) },
    async (request): Promise<AuthChallengeResponse> => {
      const body = parseBody(AuthChallengeRequest, request.body);
      if (!getDevice(db, body.deviceId)) {
        throw new ApiError(401, ErrorCodes.deviceUnknown, "Unknown device.");
      }
      const issued = auth.nonces.issue(body.deviceId);
      return { nonce: issued.nonce, expiresAt: toTime(issued.expiresAt) };
    },
  );

  app.post(
    "/api/v1/auth/token",
    { onRequest: rateLimited(auth.limits.auth) },
    async (request): Promise<AuthTokenResponse> => {
      const body = parseBody(AuthTokenRequest, request.body);
      // Consumed on any attempt, before anything else can fail.
      const nonceValid = auth.nonces.consume(body.nonce, body.deviceId);
      const device = getDevice(db, body.deviceId);
      if (!device) throw new ApiError(401, ErrorCodes.deviceUnknown, "Unknown device.");
      if (!nonceValid) throw new ApiError(401, ErrorCodes.nonceInvalid, "Nonce is not valid.");

      const key = await importPublicKey(device.publicKeyJwk);
      const message = authChallengeMessage(body.deviceId, body.nonce);
      if (!(await verifySignature(key, message, body.signature))) {
        throw new ApiError(401, ErrorCodes.signatureInvalid, "Signature is not valid.");
      }
      // Revoked while the signature was being checked.
      const current = getDevice(db, body.deviceId);
      if (!current) throw new ApiError(401, ErrorCodes.deviceUnknown, "Unknown device.");

      const issued = auth.tokens.issue(current.id);
      const seenAt = auth.now();
      touchDeviceLastSeen(db, current.id, seenAt);
      log.info("device_signed_in", { deviceId: current.id });
      return {
        token: issued.token,
        expiresAt: toTime(issued.expiresAt),
        device: toWireDevice({ ...current, lastSeenAt: seenAt }, true),
      };
    },
  );
}
