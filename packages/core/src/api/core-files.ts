/**
 * FB-83 R6: what the file routes add for a `core` device (another hub). `access.ts` opens the
 * routes by name; here it is decided whose file it may be. A file is tied to a session that hub
 * may see, or to that hub's own upload, and whatever it may not see answers as something that
 * does not exist. A `person` device passes none of this.
 */
import { Readable } from "node:stream";
import { ErrorCodes } from "@agent-hub/contract";
import type { FastifyRequest } from "fastify";
import { SessionNotFound, TranscriptUnavailable } from "../domain/conversation.ts";
import { getProject, localRoot } from "../store/projects.ts";
import { ApiError } from "./errors.ts";
import type { ApiContext } from "./server.ts";

const PIECE_BYTES = 64 * 1024;

/**
 * Whether the other hub may see this session: one of this computer's own agents, in a project
 * that is registered here now. Running or from the history, as the conversation route has it.
 */
export async function coreSees(ctx: ApiContext, sessionId: string): Promise<boolean> {
  if (ctx.foreign?.session(sessionId)) return false;
  let projectId = ctx.roster.entry(sessionId)?.record.projectId;
  if (projectId === undefined) {
    try {
      projectId = (await ctx.conversation.locate(sessionId)).projectId;
    } catch (error) {
      if (error instanceof SessionNotFound || error instanceof TranscriptUnavailable) return false;
      throw error;
    }
  }
  const row = getProject(ctx.db, projectId);
  return row !== null && localRoot(row) !== null;
}

/**
 * For a `core` device, whether it is still paired, read from the store at each call; undefined
 * for a person's device. A transfer asks before every piece.
 */
export function stillPaired(ctx: ApiContext, request: FastifyRequest): (() => boolean) | undefined {
  const { deviceId, deviceRole } = request;
  if (deviceRole !== "core" || deviceId === null) return undefined;
  return () => ctx.auth.roleOf(deviceId) === "core";
}

export function revoked(): ApiError {
  return new ApiError(401, ErrorCodes.deviceUnknown, "Unknown device.");
}

function* slices(bytes: Buffer): Generator<Buffer> {
  for (let at = 0; at < bytes.length; at += PIECE_BYTES) {
    yield bytes.subarray(at, at + PIECE_BYTES);
  }
}

/** The pieces of `source` for as long as `still` holds; then `cut` runs and the reading fails. */
export async function* whilePaired(
  source: AsyncIterable<Buffer> | Iterable<Buffer>,
  still: () => boolean,
  cut?: () => void,
): AsyncGenerator<Buffer> {
  for await (const piece of source) {
    if (!still()) {
      cut?.();
      throw revoked();
    }
    yield piece;
  }
}

/**
 * A response body that breaks off, unfinished, once the pairing is taken back: the declared
 * length is never reached, so what arrived cannot pass for the file.
 */
export function cutWhenRevoked(bytes: Buffer | Readable, still: () => boolean): Readable {
  const body = Readable.from(whilePaired(Buffer.isBuffer(bytes) ? slices(bytes) : bytes, still));
  // A body nobody read (the client left, `HEAD`) still has to close its file.
  if (!Buffer.isBuffer(bytes)) body.once("close", () => bytes.destroy());
  return body;
}
