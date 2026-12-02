import { createHash } from "node:crypto";
import {
  type CommandName,
  CommandNames,
  type CommandRejected,
  DevicesCreatePairingCode,
  DevicesRevoke,
  ErrorCodes,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import type { z } from "zod";
import { findCommand, insertCommand, inTransaction } from "../store/commands.ts";
import { deleteDevice } from "../store/devices.ts";
import { parseBody, requireToken } from "./request-auth.ts";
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
): CommandOutcome & { body: CommandRejected } {
  return { httpStatus, body: { commandId, status: "rejected", error: { code, message } } };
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
    { onRequest: requireToken(auth.tokens) },
    async (request, reply) => {
      const body = parseBody(spec.schema, request.body);
      const { commandId } = body;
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
      const code = auth.createPairingCode(ctx.apiPort());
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
    run(body) {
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
