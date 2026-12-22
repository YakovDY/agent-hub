import { createHash } from "node:crypto";
import {
  type CommandName,
  CommandNames,
  type CommandRejected,
  DevicesCreatePairingCode,
  DevicesRevoke,
  ErrorCodes,
} from "@agent-hub/contract";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { z } from "zod";
import { findCommand, insertCommand, inTransaction } from "../store/commands.ts";
import { deleteDevice } from "../store/devices.ts";
import { NOTHING_FOREIGN } from "./depth.ts";
import type { OriginKind } from "./host-guard.ts";
import { foreignNamed, parseBody, requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

/** What a command handler decides: the HTTP answer, plus effects to run after commit. */
export interface CommandOutcome {
  httpStatus: number;
  body: Record<string, unknown>;
  afterCommit?: () => void;
}

export interface CommandSpec<S extends z.ZodType<{ commandId: string }>> {
  name: CommandName;
  schema: S;
  /**
   * Persisted commands record their answer in `commands` inside the handler's transaction.
   * Unpersisted ones (a result holding a secret) keep their own memory replay.
   */
  persist: boolean;
  /** Synchronous: runs inside `BEGIN IMMEDIATE` when persisted. */
  run(body: z.output<S>, call: { deviceId: string | null; bodyHash: string }): CommandOutcome;
}

/** JSON with object keys sorted at every level, so equal bodies hash equally. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
      );
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** SHA-256 of the command name and the canonical parsed body. */
export function commandBodyHash(name: string, body: unknown): string {
  return createHash("sha256")
    .update(`${name}\n${canonicalJson(body)}`, "utf8")
    .digest("hex");
}

export function accepted(commandId: string, result: Record<string, unknown>): CommandOutcome {
  return { httpStatus: 200, body: { commandId, status: "accepted", result } };
}

export function rejected(
  commandId: string,
  httpStatus: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): CommandOutcome & { body: CommandRejected } {
  return {
    httpStatus,
    body: {
      commandId,
      status: "rejected",
      error: details ? { code, message, details } : { code, message },
    },
  };
}

interface InFlight {
  name: string;
  bodyHash: string;
  result: Promise<CommandOutcome>;
}

/** Async commands still running, by `commandId`, shared by every async command of one app. */
const IN_FLIGHT = new WeakMap<FastifyInstance, Map<string, InFlight>>();

function inFlightOf(app: FastifyInstance): Map<string, InFlight> {
  let map = IN_FLIGHT.get(app);
  if (!map) {
    map = new Map();
    IN_FLIGHT.set(app, map);
  }
  return map;
}

export interface AsyncCommandSpec<S extends z.ZodType<{ commandId: string }>> {
  name: CommandName;
  schema: S;
  /** A per-route body limit (default: the API's 64 KiB). */
  bodyLimit?: number;
  /** Runs outside any transaction; its outcome (accepted or rejected) is persisted. */
  run(
    body: z.output<S>,
    call: { deviceId: string | null; bodyHash: string; originKind: OriginKind },
  ): Promise<CommandOutcome>;
}

/**
 * FB-83 (AD-125): a `core` device cannot steer what belongs to another machine; the answer is
 * the unknown-object one, and nothing is stored.
 */
function foreignTarget(
  ctx: ApiContext,
  request: FastifyRequest,
  body: { commandId: string },
): CommandOutcome | null {
  if (request.deviceRole !== "core") return null;
  const foreign = ctx.foreign ?? NOTHING_FOREIGN;
  const named = body as { attentionId?: unknown; sessionId?: unknown };
  const sessionId =
    typeof named.attentionId === "string"
      ? ctx.attention.get(named.attentionId)?.summary.sessionId
      : named.sessionId;
  const refused = foreignNamed(foreign, { ...body, sessionId });
  return refused
    ? rejected(body.commandId, refused.statusCode, refused.code, refused.message)
    : null;
}

/**
 * Registers an asynchronous, persisted command (E02: launch, message, interrupt, stop).
 * Idempotency by `commandId` (AD-11): a stored answer (same name and body within 24 h) is
 * returned again, else 409 `command_id_reused`; a repeat while the first still runs awaits the
 * same result (another body: 409). The outcome is stored in its own transaction after the
 * run; no transaction is held across an await.
 */
export function registerAsyncCommand<S extends z.ZodType<{ commandId: string }>>(
  app: FastifyInstance,
  ctx: ApiContext,
  spec: AsyncCommandSpec<S>,
): void {
  const { auth, db, log } = ctx;
  const inFlight = inFlightOf(app);
  app.post(
    `/api/v1/commands/${spec.name}`,
    {
      onRequest: requireToken(ctx),
      ...(spec.bodyLimit === undefined ? {} : { bodyLimit: spec.bodyLimit }),
    },
    async (request, reply) => {
      const body = parseBody(spec.schema, request.body);
      const { commandId } = body;
      const blocked = foreignTarget(ctx, request, body);
      if (blocked) return reply.code(blocked.httpStatus).send(blocked.body);
      const bodyHash = commandBodyHash(spec.name, body);
      const reused = (): CommandOutcome =>
        rejected(
          commandId,
          409,
          ErrorCodes.commandIdReused,
          "This commandId was already used with another command or body.",
        );

      let outcome: CommandOutcome;
      const stored = inTransaction(db, () => findCommand(db, commandId, auth.now()));
      const running = inFlight.get(commandId);
      if (stored) {
        outcome =
          stored.name !== spec.name || stored.bodyHash !== bodyHash
            ? reused()
            : { httpStatus: stored.httpStatus, body: stored.response as Record<string, unknown> };
      } else if (running) {
        outcome =
          running.name !== spec.name || running.bodyHash !== bodyHash
            ? reused()
            : await running.result;
      } else {
        const entry = {
          name: spec.name,
          bodyHash,
          result: spec
            .run(body, { deviceId: request.deviceId, bodyHash, originKind: request.originKind })
            .catch((error: unknown) => {
              log.error("command_failed", {
                name: spec.name,
                commandId,
                error: error instanceof Error ? error.name : "unknown",
              });
              return rejected(commandId, 500, ErrorCodes.internal, "Internal error.");
            }),
        };
        inFlight.set(commandId, entry);
        try {
          outcome = await entry.result;
          if (outcome.httpStatus !== 500) {
            try {
              inTransaction(db, () =>
                insertCommand(db, {
                  commandId,
                  name: spec.name,
                  bodyHash,
                  httpStatus: outcome.httpStatus,
                  response: outcome.body,
                  deviceId: request.deviceId,
                  createdAt: auth.now(),
                }),
              );
            } catch (error) {
              log.error("command_store_failed", {
                name: spec.name,
                commandId,
                code: String((error as { code?: unknown }).code ?? "unknown"),
              });
            }
          }
        } finally {
          inFlight.delete(commandId);
        }
        outcome.afterCommit?.();
      }

      log.info("command", {
        name: spec.name,
        commandId,
        deviceId: request.deviceId,
        status: outcome.httpStatus,
      });
      return reply.code(outcome.httpStatus).send(outcome.body);
    },
  );
}

/**
 * Registers `POST /api/v1/commands/<name>`: token, body schema (400 envelope, not stored),
 * then idempotency by `commandId` (same name and body within 24 h → the stored answer; else
 * 409 `command_id_reused`), then the handler.
 */
export function registerCommand<S extends z.ZodType<{ commandId: string }>>(
  app: FastifyInstance,
  ctx: ApiContext,
  spec: CommandSpec<S>,
): void {
  const { auth, bus, db, log } = ctx;
  app.post(
    `/api/v1/commands/${spec.name}`,
    { onRequest: requireToken(ctx) },
    async (request, reply) => {
      const body = parseBody(spec.schema, request.body);
      const { commandId } = body;
      const blocked = foreignTarget(ctx, request, body);
      if (blocked) return reply.code(blocked.httpStatus).send(blocked.body);
      const bodyHash = commandBodyHash(spec.name, body);
      const now = auth.now();

      const reused = (): CommandOutcome =>
        rejected(
          commandId,
          409,
          ErrorCodes.commandIdReused,
          "This commandId was already used with another command or body.",
        );

      const outcome = inTransaction(db, (): CommandOutcome => {
        const stored = findCommand(db, commandId, now);
        if (stored) {
          if (stored.name !== spec.name || stored.bodyHash !== bodyHash) return reused();
          return {
            httpStatus: stored.httpStatus,
            body: stored.response as Record<string, unknown>,
          };
        }
        const remembered = auth.getPairingCommand(commandId);
        if (remembered) {
          if (remembered.name !== spec.name || remembered.bodyHash !== bodyHash) return reused();
          return accepted(commandId, remembered.code);
        }
        const result = spec.run(body, { deviceId: request.deviceId, bodyHash });
        if (spec.persist) {
          insertCommand(db, {
            commandId,
            name: spec.name,
            bodyHash,
            httpStatus: result.httpStatus,
            response: result.body,
            deviceId: request.deviceId,
            createdAt: now,
          });
        }
        return result;
      });
      // Events of an accepted command count from the request's receipt (freshness, AD-33).
      if (outcome.afterCommit) {
        bus.withOrigin({ source: "command", sourceAt: now }, outcome.afterCommit);
      }

      log.info("command", {
        name: spec.name,
        commandId,
        deviceId: request.deviceId,
        status: outcome.httpStatus,
      });
      return reply.code(outcome.httpStatus).send(outcome.body);
    },
  );
}

/** `devices.createPairingCode` and `devices.revoke`. */
export function registerDeviceCommands(app: FastifyInstance, ctx: ApiContext): void {
  const { auth, db } = ctx;

  registerCommand(app, ctx, {
    name: CommandNames.devicesCreatePairingCode,
    schema: DevicesCreatePairingCode,
    persist: false,
    run(body, call) {
      const remoteOrigin = ctx.meta().remoteOrigin ?? null;
      if (body.target === "remote" && remoteOrigin === null) {
        return rejected(
          body.commandId,
          400,
          ErrorCodes.remoteOriginUnset,
          "No remoteOrigin is configured; run `agent-hub remote set-origin <https-url>`.",
        );
      }
      const code = auth.createPairingCode(ctx.apiPort(), {
        target: body.target,
        formFactor: body.formFactor,
        remoteOrigin,
      });
      auth.rememberPairingCommand(body.commandId, {
        name: CommandNames.devicesCreatePairingCode,
        bodyHash: call.bodyHash,
        code,
        expiresAt: Date.parse(code.expiresAt),
      });
      return accepted(body.commandId, code);
    },
  });

  registerCommand(app, ctx, {
    name: CommandNames.devicesRevoke,
    schema: DevicesRevoke,
    persist: true,
    run(body, call) {
      // FB-83 (AD-121): another hub may end its own pairing, nobody else's.
      if (call.deviceId !== body.deviceId && auth.roleOf(call.deviceId ?? "") !== "person") {
        return rejected(
          body.commandId,
          403,
          ErrorCodes.roleForbidden,
          "This device may only revoke itself.",
        );
      }
      if (!deleteDevice(db, body.deviceId)) {
        return rejected(body.commandId, 404, ErrorCodes.deviceNotFound, "Unknown device.");
      }
      return {
        ...accepted(body.commandId, {}),
        afterCommit: () => auth.afterDeviceDeleted(body.deviceId),
      };
    },
  });
}
