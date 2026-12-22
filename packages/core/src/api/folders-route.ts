/**
 * `GET /api/v1/folders?path=<absolute>[&hidden=1]` (FB-97): the folders in one folder of this
 * computer, for choosing a project's root, listed in a short-lived child process (rule 4 of the plan). Same read auth as the other read routes. Only the
 * result code and the count are logged, never the path (the query is not logged by the server).
 */
import { ErrorCodes, type FolderListing } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import type { FolderFailure } from "../domain/folders.ts";
import { folderRunner } from "../domain/folders-child.ts";
import { listProjects, localRoot } from "../store/projects.ts";
import { ApiError } from "./errors.ts";
import { PATH_STATUS } from "./project-commands.ts";
import { requireToken, rightMissing } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

const FAILURE: Record<FolderFailure, { status: number; message: string }> = {
  bad_request: { status: 400, message: "The path must be absolute." },
  path_not_found: { status: 404, message: "No such directory." },
  path_not_directory: { status: PATH_STATUS.path_not_directory, message: "Not a directory." },
  path_not_readable: { status: 403, message: "The directory cannot be read." },
};

export function registerFoldersRoute(app: FastifyInstance, ctx: ApiContext): void {
  app.get<{ Querystring: { path?: string; hidden?: string } }>(
    "/api/v1/folders",
    { onRequest: requireToken(ctx) },
    async (request): Promise<FolderListing> => {
      const { path } = request.query as { path?: string | string[] };
      // `?path=/a&path=/b` arrives as an array.
      if (path !== undefined && typeof path !== "string") {
        throw new ApiError(400, ErrorCodes.badRequest, FAILURE.bad_request.message);
      }
      const result = await (ctx.folderRunner ?? folderRunner()).list({
        path: path ?? null,
        hidden: request.query.hidden === "1",
        homeDir: ctx.projects.homeDir,
        platform: process.platform,
        // FB-83: a machine's project is no folder of this computer.
        projects: listProjects(ctx.db).flatMap((row) => {
          const rootPath = localRoot(row);
          return rootPath === null ? [] : [{ rootPath, name: row.name }];
        }),
      });
      // FB-104: taken back, or the pairing ended, while the folder was read.
      if (request.deviceRole === "core" && !ctx.auth.hasRight(request.deviceId ?? "", "projects")) {
        throw rightMissing(false);
      }
      if (!result.ok) {
        ctx.log.info("folders_listed", { result: result.code, count: 0 });
        const { status, message } = FAILURE[result.code];
        throw new ApiError(status, result.code, message);
      }
      ctx.log.info("folders_listed", { result: "ok", count: result.listing.folders.length });
      return result.listing;
    },
  );
}
