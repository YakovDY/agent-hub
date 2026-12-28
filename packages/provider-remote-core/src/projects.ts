/**
 * The project ops of a machine (FB-104): the folders of the other computer, registering one as a
 * project there, and asking its user for the right to do both. A path of that computer goes into
 * the request and nowhere else: never into an error or a log.
 */
import {
  CORE_GATEWAY_FEATURE,
  CORE_PROJECTS_FEATURE,
  ErrorCodes,
  FolderListing,
  Project,
} from "@agent-hub/contract";
import { type OpArgs, type OpValue, ProviderError } from "@agent-hub/contract/provider/v2";
import { newCommandId } from "./call.ts";
import type { ForwardHandle } from "./forward.ts";
import { errorCodeOf, type HttpResponse, LinkError } from "./http.ts";
import type { LinkRequest, RemoteLink } from "./link.ts";
import { tolerantParse } from "./parse.ts";
import { createSender, record, refusal, unknownOutcome } from "./send.ts";

/** Below the core's op limits (15 s and 10 s), so the plugin's answer arrives in time. */
export const LIST_MS = 13_000;
export const REGISTER_MS = 13_000;
export const RIGHTS_MS = 8000;
/** A person waits with an open tab: not long. */
export const CODE_MS = 6000;

const CODE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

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

const refused = (status: number, code: string, details?: Record<string, unknown>) =>
  refusal(status, code, "The other computer refused.", details);

const unreachable = () => refused(502, ErrorCodes.machineUnreachable);

function refusedBy(response: HttpResponse): ProviderError {
  const code = errorCodeOf(response);
  if (!Object.hasOwn(PASSED, code)) return new ProviderError("internal");
  // Missing folders answer 404 there and 400 at registration: the status it came with is kept.
  const status = [400, 404, 409, 429].includes(response.status)
    ? response.status
    : (PASSED[code] as number);
  // Whether the question still waits on that computer's screen (a declined one does not).
  const pending = code === ErrorCodes.rightMissing ? pendingOf(response) : undefined;
  return refused(status, code, pending === undefined ? undefined : { pending });
}

function pendingOf(response: HttpResponse): boolean | undefined {
  const { pending } = record(record(record(response.body).error).details);
  return typeof pending === "boolean" ? pending : undefined;
}

export interface MachineProjectOps {
  list(args: OpArgs<"folders.list">): Promise<OpValue<"folders.list">>;
  register(args: OpArgs<"project.register">): Promise<OpValue<"project.register">>;
  requestRights(args: OpArgs<"rights.request">): Promise<OpValue<"rights.request">>;
  /** FB-116: a one-time code that pairs a browser of the user with that computer. */
  pairingCode(): Promise<OpValue<"pairing.create">>;
  stop(): void;
}

export function createProjects(
  link: RemoteLink,
  forward: Pick<ForwardHandle, "adoptProject">,
  timing: { registerMs?: number } = {},
): MachineProjectOps {
  const registerMs = timing.registerMs ?? REGISTER_MS;
  const tooOld = () =>
    link.features.includes(CORE_PROJECTS_FEATURE) ? null : refused(409, ErrorCodes.machineOutdated);
  const sender = createSender(link, tooOld);

  /** Online, and the other hub knows the right: an older one has neither route for us. */
  const usable = (): void => {
    if (link.status.link !== "online") {
      throw link.status.link === "outdated"
        ? refused(409, ErrorCodes.machineOutdated)
        : unreachable();
    }
    const old = tooOld();
    if (old !== null) throw old;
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
      const result = await sender.send("projects.register", { ...args }, registerMs);
      const project = tolerantParse(Project, result.project);
      // It is there, but it cannot be shown: never "it failed".
      if (project === null || !forward.adoptProject(project)) throw unknownOutcome();
      return { remoteId: project.projectId };
    },

    async requestRights(args) {
      usable();
      // FB-116: a hub without the feature refuses the whole request for the right's name.
      if (args.rights.includes("gateway") && !link.features.includes(CORE_GATEWAY_FEATURE)) {
        throw refused(409, ErrorCodes.machineOutdated);
      }
      const response = await once("/api/v1/commands/devices.requestRights", {
        method: "POST",
        body: { commandId: newCommandId(), rights: args.rights },
        timeoutMs: RIGHTS_MS,
      });
      if (response === null) throw unreachable();
      if (response.status !== 200) throw refusedBy(response);
      return {};
    },

    async pairingCode() {
      usable();
      // An older hub lets no other hub ask: nothing is sent.
      if (!link.features.includes(CORE_GATEWAY_FEATURE)) {
        throw refused(409, ErrorCodes.machineOutdated);
      }
      const response = await once("/api/v1/commands/devices.createPairingCode", {
        method: "POST",
        body: { commandId: newCommandId() },
        timeoutMs: CODE_MS,
      });
      if (response === null) throw unreachable();
      if (response.status !== 200) throw refusedBy(response);
      // The code only: the address it came with is that computer's word and is not used.
      const { code } = record(record(response.body).result);
      if (typeof code !== "string" || !CODE.test(code)) {
        throw new ProviderError("internal", "bad_answer");
      }
      return { code };
    },

    stop() {
      sender.stop();
    },
  };
}
