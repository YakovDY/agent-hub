import { createHash } from "node:crypto";
import {
  COMMAND_NEVER_MAX_AGE_MS,
  type CommandName,
  CommandNames,
  CommandOutcomeQuery,
  type CommandOutcomeResult,
  type CommandRejected,
  DevicesCreatePairingCode,
  DevicesRevoke,
  ErrorCodes,
} from "@agent-hub/contract";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { decodeTime } from "ulid";
import type { z } from "zod";
import {
  type CommandStart,
  findCommand,
  findCommandStart,
  inDurableTransaction,
  insertCommand,
  insertCommandStart,
  inTransaction,
  type StoredCommand,
} from "../store/commands.ts";
import { deleteDevice, getDevice } from "../store/devices.ts";
import { NOTHING_FOREIGN } from "./depth.ts";
import { ApiError } from "./errors.ts";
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

/** FB-83 R5: the steer commands of another computer's sessions and projects. */
export interface MachineCommands {
  /** The machine that owns what the command names; null: this computer. */
  of(target: { sessionId?: unknown; projectId?: unknown }): string | null;
  /**
   * Asks that computer what became of a command passed on to it (op `command.outcome`). It may
   * close the id there. Rejects when it cannot be asked now. `startedAt`: when it was passed on.
   */
  outcome(machine: string, commandId: string, startedAt: number): Promise<CommandOutcomeResult>;
}

/** A command only another computer can tell of, and when it was passed on. */
type AskThere = { machine: string; at: number };

function reused(commandId: string): CommandOutcome {
  return rejected(
    commandId,
    409,
    ErrorCodes.commandIdReused,
    "This commandId was already used with another command or body.",
  );
}

function closed(commandId: string): CommandOutcome {
  return rejected(
    commandId,
    409,
    ErrorCodes.commandClosed,
    "This command was reported as never run; it will not run under this id.",
  );
}

/** What a repeat gets when only the start row is left: it is never run again. */
function fromStart(start: CommandStart, name: string, bodyHash: string): CommandOutcome {
  if (start.state === "closed") return closed(start.commandId);
  if (start.name !== name || start.bodyHash !== bodyHash) return reused(start.commandId);
  return rejected(
    start.commandId,
    502,
    ErrorCodes.unknownOutcome,
    "It is not known whether this command ran.",
  );
}

interface InFlight {
  name: string;
  bodyHash: string;
  deviceId: string | null;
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
  /**
   * FB-83 R5: it must never run twice. A start row is committed before the run (none: no run),
   * and a repeat that finds only that row gets 502 `unknown_outcome`.
   */
  once?: boolean;
  /** The answer holds a secret (FB-116): it is never stored, a repeat runs again. */
  secret?: true;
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
  const summary =
    typeof named.attentionId === "string"
      ? ctx.attention.get(named.attentionId)?.summary
      : undefined;
  let refused = foreignNamed(foreign, {
    ...body,
    sessionId: summary?.sessionId ?? named.sessionId,
  });
  // A request names its project too, which is another machine's with or without its link.
  if (refused === null && summary !== undefined && foreign.project(summary.projectId)) {
    refused = new ApiError(404, ErrorCodes.attentionNotFound, "Unknown attention request.");
  }
  return refused
    ? rejected(body.commandId, refused.statusCode, refused.code, refused.message)
    : null;
}

/**
 * Registers an asynchronous, persisted command (E02: launch, message, interrupt, stop).
 * Idempotency by `commandId` (AD-11): a stored answer (same name and body within 24 h) is
 * returned again, else 409 `command_id_reused`; a repeat while the first still runs awaits the
 * same result (another body: 409). The outcome is stored in its own transaction after the
 * run; no transaction is held across an await. A `once` command also survives a crash, a 500
 * and a failed store between the two without running again.
 */
export function registerAsyncCommand<S extends z.ZodType<{ commandId: string }>>(
  app: FastifyInstance,
  ctx: ApiContext,
  spec: AsyncCommandSpec<S>,
): void {
  const { auth, db, log } = ctx;
  const inFlight = inFlightOf(app);
  ctx.onCommand?.(spec.name, spec.schema, spec.bodyLimit);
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

      let outcome: CommandOutcome;
      let stored: StoredCommand | null = null;
      let start: CommandStart | null = null;
      const running = inFlight.get(commandId);
      // One transaction, and no await before the command is in flight: an outcome query sees the
      // command either not at all (and may close its id first) or as started.
      const transaction = spec.once ? inDurableTransaction : inTransaction;
      transaction(db, () => {
        const now = auth.now();
        stored = findCommand(db, commandId, now);
        if (stored || running) return;
        start = findCommandStart(db, commandId, now);
        if (start || !spec.once) return;
        insertCommandStart(db, {
          commandId,
          name: spec.name,
          bodyHash,
          deviceId: request.deviceId,
          machine: ctx.machineCommands?.of(body as { sessionId?: unknown }) ?? null,
          state: "started",
          createdAt: recordTime(commandId, now),
        });
      });
      // (Assigned inside the callback, which the compiler does not see.)
      const found = stored as StoredCommand | null;
      const left = start as CommandStart | null;
      if (found) {
        outcome =
          found.name !== spec.name || found.bodyHash !== bodyHash
            ? reused(commandId)
            : { httpStatus: found.httpStatus, body: found.response as Record<string, unknown> };
      } else if (running) {
        outcome =
          running.name !== spec.name || running.bodyHash !== bodyHash
            ? reused(commandId)
            : await running.result;
      } else if (left) {
        outcome = fromStart(left, spec.name, bodyHash);
      } else {
        // Counted here, not per request: it runs on if the client goes away.
        const done = ctx.use?.command();
        const entry = {
          name: spec.name,
          bodyHash,
          deviceId: request.deviceId,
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
          if (outcome.httpStatus !== 500 && !spec.secret) {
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
          done?.();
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
  ctx.onCommand?.(spec.name, spec.schema, undefined);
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

      const outcome = inTransaction(db, (): CommandOutcome => {
        const stored = findCommand(db, commandId, now);
        if (stored) {
          if (stored.name !== spec.name || stored.bodyHash !== bodyHash) return reused(commandId);
          return {
            httpStatus: stored.httpStatus,
            body: stored.response as Record<string, unknown>,
          };
        }
        const start = findCommandStart(db, commandId, now);
        if (start) return fromStart(start, spec.name, bodyHash);
        const remembered = auth.getPairingCommand(commandId);
        if (remembered) {
          if (
            remembered.name !== spec.name ||
            remembered.bodyHash !== bodyHash ||
            // A code is told again only to the device that asked for it.
            remembered.deviceId !== request.deviceId
          ) {
            return reused(commandId);
          }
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

/** The ULID time of `cmd_<ULID>`; null when it holds none. */
function commandTime(commandId: string): number | null {
  try {
    return decodeTime(commandId.slice("cmd_".length));
  } catch {
    return null;
  }
}

/**
 * The time a start or `closed` row is kept from: never before the id's own time. A clock that was
 * days behind (WSL after the computer slept) and then jumps forward would otherwise expire a
 * fresh row at once, and the command could run again or be reported as `never`.
 */
function recordTime(commandId: string, now: number): number {
  return Math.max(now, commandTime(commandId) ?? now);
}

/**
 * The other computer's `response` names its session by id only (the plugin cannot say what this
 * hub calls its project): the wire form of the roster's own goes in its place.
 */
function withSession(
  found: CommandOutcomeResult,
  wireOf: (sessionId: string) => unknown,
): CommandOutcomeResult {
  if (found.state !== "done") return found;
  const result = found.response.result as Record<string, unknown> | undefined;
  const named = (result?.session as { sessionId?: unknown } | undefined)?.sessionId;
  if (result === undefined || typeof named !== "string") return found;
  const { session: _, ...rest } = result;
  const session = wireOf(named);
  return {
    ...found,
    response: { ...found.response, result: session === null ? rest : { ...rest, session } },
  };
}

/**
 * `POST /api/v1/command-outcomes` (FB-83 R5): what became of a command. It answers from the
 * stored result, the running command and the start row; for a command of another computer it
 * asks there, and keeps nothing of the answer. `never` closes the id. A `core` device is told
 * of its own commands only. Meant for the `once` commands: others keep no start row.
 */
export function registerCommandOutcomesRoute(app: FastifyInstance, ctx: ApiContext): void {
  const { auth, db, log } = ctx;
  const inFlight = inFlightOf(app);
  app.post(
    "/api/v1/command-outcomes",
    { onRequest: requireToken(ctx) },
    async (request): Promise<CommandOutcomeResult> => {
      const { commandId } = parseBody(CommandOutcomeQuery, request.body);
      const running = inFlight.get(commandId);
      const local = inTransaction(db, (): CommandOutcomeResult | AskThere => {
        const now = auth.now();
        const stored = findCommand(db, commandId, now);
        const start = findCommandStart(db, commandId, now);
        const record = stored ?? running ?? start;
        if (record && request.deviceRole === "core" && record.deviceId !== request.deviceId) {
          throw new ApiError(404, ErrorCodes.notFound, "Unknown command.");
        }
        if (running) return { state: "running" };
        const response = stored?.response as
          | (Record<string, unknown> & { error?: { code?: unknown } })
          | undefined;
        const settled = stored && response?.error?.code !== ErrorCodes.unknownOutcome;
        // A stored answer that does not know is no answer: the other computer may.
        if (start?.machine && !settled) return { machine: start.machine, at: start.createdAt };
        if (stored && response) {
          // Nobody else to ask (this computer's command, or its start row is gone).
          return settled
            ? { state: "done", httpStatus: stored.httpStatus, response }
            : { state: "unknown" };
        }
        if (start) return { state: start.state === "closed" ? "never" : "unknown" };
        const sentAt = commandTime(commandId);
        if (sentAt === null || now - sentAt > COMMAND_NEVER_MAX_AGE_MS) return { state: "unknown" };
        insertCommandStart(db, {
          commandId,
          name: null,
          bodyHash: null,
          deviceId: request.deviceId,
          machine: null,
          state: "closed",
          createdAt: recordTime(commandId, now),
        });
        return { state: "never" };
      });
      let result: CommandOutcomeResult;
      if (!("machine" in local)) {
        result = local;
      } else if (ctx.machineCommands === undefined) {
        result = { state: "unknown" };
      } else {
        try {
          result = withSession(
            await ctx.machineCommands.outcome(local.machine, commandId, local.at),
            (sessionId) => ctx.roster.wireSession(sessionId),
          );
        } catch {
          throw new ApiError(
            502,
            ErrorCodes.machineUnreachable,
            "The other computer could not be asked.",
          );
        }
      }
      log.info("command_outcome", { commandId, deviceId: request.deviceId, state: result.state });
      return result;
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
      // FB-116 (AD-130): a linked hub with the right `gateway` asks for a person's code.
      const asking = getDevice(db, call.deviceId ?? "");
      const hub = asking?.role === "core" ? asking : null;
      // Where its user's browser can redeem it is this hub's business, not the caller's.
      const target = hub ? (remoteOrigin === null ? "local" : "remote") : body.target;
      if (hub && !auth.limits.hubPairing.take(hub.id)) {
        return rejected(
          body.commandId,
          429,
          ErrorCodes.rateLimited,
          "Too many codes were asked for; try again later.",
        );
      }
      if (target === "remote" && remoteOrigin === null) {
        return rejected(
          body.commandId,
          400,
          ErrorCodes.remoteOriginUnset,
          "No remoteOrigin is configured; run `agent-hub remote set-origin <https-url>`.",
        );
      }
      const code = auth.createPairingCode(ctx.apiPort(), {
        target,
        formFactor: body.formFactor,
        remoteOrigin,
        madeBy: call.deviceId,
        ...(hub ? { viaHub: { id: hub.id, name: hub.name } } : {}),
      });
      auth.rememberPairingCommand(body.commandId, {
        name: CommandNames.devicesCreatePairingCode,
        bodyHash: call.bodyHash,
        code,
        expiresAt: Date.parse(code.expiresAt),
        deviceId: call.deviceId,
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
