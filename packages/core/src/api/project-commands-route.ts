/**
 * `GET /api/v1/projects/:projectId/commands` (FB-45): the slash commands and skills at a
 * project's root, for the launch form's autocomplete (no session exists yet). Same service as
 * the session route: one listing run per cwd, cached per cwd, memory only, never logged.
 * 404 `project_not_found` for an unknown project. Same read auth as the other read routes.
 */
import {
  ErrorCodes,
  type ProjectLaunch,
  type ProjectModels,
  type SessionCommands,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { getProject } from "../store/projects.ts";
import { ApiError } from "./errors.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

export function registerProjectCommandsRoute(app: FastifyInstance, ctx: ApiContext): void {
  app.get<{ Params: { projectId: string }; Querystring: { refresh?: string } }>(
    "/api/v1/projects/:projectId/commands",
    { onRequest: requireToken(ctx.auth.tokens) },
    async (request): Promise<SessionCommands> => {
      const project = getProject(ctx.db, request.params.projectId);
      if (project === null) throw new ApiError(404, ErrorCodes.projectNotFound, "Unknown project.");
      return ctx.commands.getByCwd(project.rootPath, { refresh: request.query.refresh === "1" });
    },
  );
}

/**
 * `GET /api/v1/projects/:projectId/models` (FB-68): the models and effort levels Claude Code
 * offers at the project's root, with the project's default marked. Same listing run and cache
 * as the commands route; `source: "none"` when the list could not be read. `?refresh=1` (FB-84,
 * the user's retry) lists again at once, past the failure back-off (both routes).
 */
export function registerProjectModelsRoute(app: FastifyInstance, ctx: ApiContext): void {
  app.get<{ Params: { projectId: string }; Querystring: { refresh?: string } }>(
    "/api/v1/projects/:projectId/models",
    { onRequest: requireToken(ctx.auth.tokens) },
    async (request): Promise<ProjectModels> => {
      const project = getProject(ctx.db, request.params.projectId);
      if (project === null) throw new ApiError(404, ErrorCodes.projectNotFound, "Unknown project.");
      return ctx.models.get(project.rootPath, { refresh: request.query.refresh === "1" });
    },
  );
}

/**
 * `GET /api/v1/projects/:projectId/launch` (FB-49, AD-111): the agents a project can be launched
 * with, each with its launch options and whether the root holds the plugin's markers. 404
 * `project_not_found` for an unknown project.
 */
export function registerProjectLaunchRoute(app: FastifyInstance, ctx: ApiContext): void {
  const launch = ctx.launch;
  if (!launch) return;
  app.get<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/launch",
    { onRequest: requireToken(ctx.auth.tokens) },
    async (request): Promise<ProjectLaunch> => {
      if (getProject(ctx.db, request.params.projectId) === null) {
        throw new ApiError(404, ErrorCodes.projectNotFound, "Unknown project.");
      }
      return launch.candidates(request.params.projectId);
    },
  );
}
