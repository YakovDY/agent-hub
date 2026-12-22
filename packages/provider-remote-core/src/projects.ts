/**
 * The project ops of a machine (FB-104): the folders of the other computer, registering one as a
 * project there, and asking its user for the right to do both. A path of that computer goes into
 * the request and nowhere else: never into an error or a log.
 */
import { CORE_PROJECTS_FEATURE, ErrorCodes, FolderListing, Project } from "@agent-hub/contract";
import { type OpArgs, type OpValue, ProviderError } from "@agent-hub/contract/provider/v2";
import { newCommandId } from "./call.ts";
import type { ForwardHandle } from "./forward.ts";
import { errorCodeOf, type HttpResponse, LinkError } from "./http.ts";
import type { LinkRequest, RemoteLink } from "./link.ts";
import { tolerantParse } from "./parse.ts";

/** Below the core's op limits (15 s and 10 s), so the plugin's answer arrives in time. */
export const LIST_MS = 13_000;
export const REGISTER_MS = 13_000;
export const RIGHTS_MS = 8000;
export const RETRY_MS = 500;

/** The other hub's refusals this hub passes on; anything else is a plain failure. */
const PASSED: Readonly<Record<string, number>> = {
  [ErrorCodes.badRequest]: 400,
  [ErrorCodes.rightMissing]: 403,
  [ErrorCodes.pathNotReadable]: 403,
  [ErrorCodes.pathNotFound]: 400,
  [ErrorCodes.pathNotDirectory]: 400,
  [ErrorCodes.pathForbidden]: 400,
  [ErrorCodes.pathAlreadyRegistered]: 409,
  [ErrorCodes.pathOverlaps]: 409,
  [ErrorCodes.colorInvalid]: 400,
  [ErrorCodes.pairingUnavailable]: 409,
  [ErrorCodes.rateLimited]: 429,
};

function refused(status: number, code: string): ProviderError {
  return new ProviderError("refused", code, {
    details: { status, code, message: "The other computer refused." },
  });
}

const unreachable = () => refused(502, ErrorCodes.machineUnreachable);
const unknownOutcome = () => refused(502, ErrorCodes.unknownOutcome);

function refusedBy(response: HttpResponse): ProviderError {
  const code = errorCodeOf(response);
  if (!Object.hasOwn(PASSED, code)) return new ProviderError("internal");
  // Missing folders answer 404 there and 400 at registration: the status it came with is kept.
  const status = [400, 404, 409, 429].includes(response.status)
    ? response.status
    : (PASSED[code] as number);
  return refused(status, code);
}

export interface MachineProjectOps {
  list(args: OpArgs<"folders.list">): Promise<OpValue<"folders.list">>;
  register(args: OpArgs<"project.register">): Promise<OpValue<"project.register">>;
  requestRights(args: OpArgs<"rights.request">): Promise<OpValue<"rights.request">>;
}

export function createProjects(
  link: RemoteLink,
  forward: Pick<ForwardHandle, "adoptProject">,
  timing: { registerMs?: number; retryMs?: number } = {},
): MachineProjectOps {
  const registerMs = timing.registerMs ?? REGISTER_MS;
  const retryMs = timing.retryMs ?? RETRY_MS;

  /** Online, and the other hub knows the right: an older one has neither route for us. */
  const usable = (): void => {
    if (link.status.link !== "online") {
      throw link.status.link === "outdated"
        ? refused(409, ErrorCodes.machineOutdated)
        : unreachable();
    }
    if (!link.features.includes(CORE_PROJECTS_FEATURE)) {
      throw refused(409, ErrorCodes.machineOutdated);
    }
  };

  const once = async (path: string, request: LinkRequest): Promise<HttpResponse | null> => {
    try {
      return await link.request(path, { ...request, urgent: true });
    } catch (error) {
      if (error instanceof LinkError) return null;
      throw error;
    }
  };

  return {
    async list(args) {
      usable();
      const query = new URLSearchParams();
      if (args.path !== undefined) query.set("path", args.path);
      if (args.hidden) query.set("hidden", "1");
      const suffix = query.size > 0 ? `?${query.toString()}` : "";
      const response = await once(`/api/v1/folders${suffix}`, { timeoutMs: LIST_MS });
      if (response === null) throw unreachable();
      if (response.status !== 200) throw refusedBy(response);
      const listing = tolerantParse(FolderListing, response.body);
      if (listing === null) throw new ProviderError("internal", "bad_answer");
      return listing;
    },

    async register(args) {
      usable();
      const until = Date.now() + registerMs;
      let sent = false;
      // The same id and body until an answer comes: the other hub registers it at most once.
      for (;;) {
        const left = until - Date.now();
        if (left <= 0) break;
        if (link.status.link === "online") {
          sent = true;
          const response = await once("/api/v1/commands/projects.register", {
            method: "POST",
            body: args,
            timeoutMs: left,
          });
          // A 5xx is the tunnel's answer or a failed transaction: nothing was decided.
          if (response !== null && response.status < 500) {
            if (response.status !== 200) throw refusedBy(response);
            const result = (response.body as { result?: { project?: unknown } } | null)?.result;
            const project = tolerantParse(Project, result?.project);
            if (project === null || !forward.adoptProject(project)) throw unknownOutcome();
            return { remoteId: project.projectId };
          }
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(retryMs, left)));
      }
      throw sent ? unknownOutcome() : unreachable();
    },

    async requestRights(args) {
      usable();
      const response = await once("/api/v1/commands/devices.requestRights", {
        method: "POST",
        body: { commandId: newCommandId(), rights: args.rights },
        timeoutMs: RIGHTS_MS,
      });
      if (response === null) throw unreachable();
      if (response.status !== 200) throw refusedBy(response);
      return {};
    },
  };
}
