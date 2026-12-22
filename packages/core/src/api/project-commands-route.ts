/**
 * `GET /api/v1/projects/:projectId/commands` (FB-45): the slash commands and skills at a
 * project's root, for the launch form's autocomplete (no session exists yet). Same service as
 * the session route: one listing run per cwd, cached per cwd, memory only, never logged.
 * `?provider=<id>` (FB-49 P14) reads that agent's list; a malformed id is 400 `bad_request`, a
 * provider that is not connected the empty `source: "none"` answer, one without the capability the
 * gateway's 422 `unsupported`. 404 `project_not_found` for an unknown project. Same read auth as the other read routes.
 */
import {
  ErrorCodes,
  type ProjectLaunch,
  type ProjectModels,
  type SessionCommands,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  folderTrustKnown,
  getProject,
  ownerOfRow,
  ownerPath,
  type ProjectRow,
} from "../store/projects.ts";
import { ApiError } from "./errors.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

/** FB-49 P14: `?provider=<id>` names whose list is read; absent is Claude's (today's answer). */
const ProviderQuery = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);

function providerOf(query: { provider?: string }): string | undefined {
  if (query.provider === undefined) return undefined;
  const parsed = ProviderQuery.safeParse(query.provider);
  if (!parsed.success) throw new ApiError(400, ErrorCodes.badRequest, "Invalid provider.");
  return parsed.data;
}

/**
 * FB-83: whose lists are read. A machine's project goes to its machine alone, a local one never to
 * a machine; a `?provider=` that says otherwise is 422 `unsupported`. A machine's root is sent
 * only to its machine, and this computer's trust records say nothing about it.
 */
function listingFor(
  ctx: ApiContext,
  project: ProjectRow,
  named: string | undefined,
): { root: string; provider: string | undefined; trusted: boolean } {
  const owner = ownerOfRow(project);
  const machine = (id: string) =>
    ctx.providers?.().some((info) => info.id === id && info.machine !== undefined) === true;
  if (named !== undefined && (owner !== null ? named !== owner : machine(named))) {
    throw new ApiError(422, ErrorCodes.unsupported, "The provider cannot read this project.", {
      reason: "provider_unavailable",
    });
  }
  return {
    root: ownerPath(project),
    provider: owner ?? named,
    // FB-95: the core's own records only, no call to the plugin.
    trusted: owner === null && folderTrustKnown(ctx.db, project.id),
  };
}

export function registerProjectCommandsRoute(app: FastifyInstance, ctx: ApiContext): void {
  app.get<{ Params: { projectId: string }; Querystring: { refresh?: string; provider?: string } }>(
    "/api/v1/projects/:projectId/commands",
    { onRequest: requireToken(ctx) },
    async (request): Promise<SessionCommands> => {
      const project = getProject(ctx.db, request.params.projectId);
      if (project === null) throw new ApiError(404, ErrorCodes.projectNotFound, "Unknown project.");
      const { root, provider, trusted } = listingFor(ctx, project, providerOf(request.query));
      return ctx.commands.getByCwd(root, {
        refresh: request.query.refresh === "1",
        trusted,
        ...(provider === undefined ? {} : { provider }),
      });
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
  app.get<{ Params: { projectId: string }; Querystring: { refresh?: string; provider?: string } }>(
    "/api/v1/projects/:projectId/models",
    { onRequest: requireToken(ctx) },
    async (request): Promise<ProjectModels> => {
      const project = getProject(ctx.db, request.params.projectId);
      if (project === null) throw new ApiError(404, ErrorCodes.projectNotFound, "Unknown project.");
      const { root, provider, trusted } = listingFor(ctx, project, providerOf(request.query));
      return ctx.models.get(root, {
        refresh: request.query.refresh === "1",
        trusted,
        ...(provider === undefined ? {} : { provider }),
      });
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
    { onRequest: requireToken(ctx) },
    async (request): Promise<ProjectLaunch> => {
      if (getProject(ctx.db, request.params.projectId) === null) {
        throw new ApiError(404, ErrorCodes.projectNotFound, "Unknown project.");
      }
      const found = await launch.candidates(request.params.projectId);
      const foreign = request.deviceRole === "core" ? ctx.foreign : undefined;
      return foreign
        ? { providers: found.providers.filter((it) => !foreign.provider(it.provider)) }
        : found;
    },
  );
}
