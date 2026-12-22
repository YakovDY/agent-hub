/**
 * FB-49 P6 (AD-111): which agent a project can be launched with. `candidates` asks every
 * connected plugin that can launch for `launch.describe` at the project's root and ranks nothing
 * itself (the markers only set `markersMatch`); `pick` resolves the provider of a launch: the
 * named one, else the only available candidate, else `bad_request` `provider_required`.
 */
import {
  ErrorCodes,
  type LaunchCandidate,
  type ProjectLaunch,
  type ProviderInfo,
} from "@agent-hub/contract";
import type { OpArgs, OpName, OpValue } from "@agent-hub/contract/provider/v2";
import { ApiError } from "../api/errors.ts";
import type { GatewayTarget } from "./gateway.ts";

export interface LaunchServiceOptions {
  gateway: {
    call<O extends OpName>(target: GatewayTarget, op: O, args: OpArgs<O>): Promise<OpValue<O>>;
  };
  /** The connected plugins as the snapshot lists them. */
  providers: () => readonly ProviderInfo[];
  markersMatch: (projectId: string, provider: string) => boolean;
  /** A registered project's root, or null. */
  rootOf: (projectId: string) => string | null;
  /** FB-83: the machine that owns the project (its root goes to it alone); null: this computer. */
  ownerOf?: (projectId: string) => string | null;
  /** FB-95: the project needs no trust question (trusted through the hub, or has sessions). */
  trustKnown?: (projectId: string) => boolean;
}

export class LaunchService {
  private readonly options: LaunchServiceOptions;

  constructor(options: LaunchServiceOptions) {
    this.options = options;
  }

  /** FB-83: a machine's project is launched by that machine alone, a local one never by a machine. */
  private launchers(projectId: string): ProviderInfo[] {
    const owner = this.options.ownerOf?.(projectId) ?? null;
    return this.options
      .providers()
      .filter(
        (info) =>
          (owner === null ? info.machine === undefined : info.id === owner) &&
          info.state === "on" &&
          info.capabilities.launch === true,
      );
  }

  private root(projectId: string): string {
    const root = this.options.rootOf(projectId);
    if (root === null) throw new ApiError(404, ErrorCodes.projectNotFound, "Unknown project.");
    return root;
  }

  /** `GET /api/v1/projects/:id/launch`. */
  async candidates(projectId: string): Promise<ProjectLaunch> {
    const projectRoot = this.root(projectId);
    const providers: LaunchCandidate[] = [];
    for (const info of this.launchers(projectId)) {
      const markersMatch = this.options.markersMatch(projectId, info.id);
      try {
        const described = await this.options.gateway.call(
          { provider: info.id },
          "launch.describe",
          { projectRoot },
        );
        providers.push({
          provider: info.id,
          available: described.available,
          ...(described.reasonCode !== undefined ? { reasonCode: described.reasonCode } : {}),
          markersMatch,
          options: described.options,
          ...(described.warningCode !== undefined ? { warningCode: described.warningCode } : {}),
          // FB-95: the question is only for a folder the agent does not trust and the hub never saw.
          // FB-83 R5: for a machine's project that computer's answer stands alone.
          ...(described.folderTrust === "ask" &&
          (info.machine !== undefined || this.options.trustKnown?.(projectId) !== true)
            ? { trustRequired: true }
            : {}),
        });
      } catch {
        // A plugin that cannot describe is listed as unavailable, never hidden silently.
        providers.push({ provider: info.id, available: false, markersMatch, options: [] });
      }
    }
    return { providers };
  }

  /** The provider a launch goes to (`provider` as the client named it, or none). */
  async pick(projectId: string, named: string | undefined): Promise<string> {
    if (named !== undefined) {
      const known = this.launchers(projectId).some((info) => info.id === named);
      if (!known) {
        throw new ApiError(422, ErrorCodes.unsupported, "The provider cannot launch sessions.", {
          reason: "provider_unavailable",
        });
      }
      return named;
    }
    // One launch-capable plugin: no choice to make; its own launch reports a missing binary.
    const all = this.launchers(projectId);
    if (all.length === 1 && all[0] !== undefined) return all[0].id;
    const open = (await this.candidates(projectId)).providers.filter((c) => c.available);
    const [only, second] = open;
    if (only === undefined) {
      throw new ApiError(422, ErrorCodes.unsupported, "No agent can be launched here.", {
        reason: "no_launch_candidate",
      });
    }
    if (second !== undefined) {
      throw new ApiError(400, ErrorCodes.badRequest, "Name the agent to launch.", {
        reason: "provider_required",
      });
    }
    return only.provider;
  }
}
