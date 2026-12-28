/**
 * FB-104 (AD-119): the folders and projects of another computer, asked through its link plugin.
 * A path of that computer is a string from the request to the plugin and nowhere else: nothing
 * here touches the disk, and nothing logs it.
 */
import {
  CORE_GATEWAY_FEATURE,
  CORE_PROJECTS_FEATURE,
  type DeviceRight,
  ErrorCodes,
  type FolderListing,
  type Machine,
  type MachinesRegisterProject,
  type Project,
  safeNextPath,
} from "@agent-hub/contract";
import type { OpArgs, OpName, OpValue } from "@agent-hub/contract/provider/v2";
import { ApiError } from "../api/errors.ts";
import type { ChosenLook } from "./foreign-projects.ts";
import type { Machines } from "./machines.ts";
import { MachineError } from "./machines-client.ts";
import { isColor } from "./projects.ts";

export interface MachineProjectsDeps {
  machines: Pick<Machines, "list"> & Partial<Pick<Machines, "expectRight">>;
  /** The provider gateway, for the machine's own plugin. */
  call: <O extends OpName>(provider: string, op: O, args: OpArgs<O>) => Promise<OpValue<O>>;
  /** The reported project with the user's choices; null when it did not arrive. */
  choose: (owner: string, remoteId: string, look: ChosenLook) => Project | null;
}

const unknownOutcome = () =>
  new MachineError(
    ErrorCodes.unknownOutcome,
    502,
    "It is not known whether the project was registered.",
  );

/** The runtime's own failures: the other computer may have done it all the same. */
function lost(error: unknown): boolean {
  const code = error instanceof ApiError ? error.details?.code : undefined;
  return ["timeout", "gone", "internal", "invalid_result", "too_large"].includes(String(code));
}

export class MachineProjects {
  private readonly deps: MachineProjectsDeps;

  constructor(deps: MachineProjectsDeps) {
    this.deps = deps;
  }

  /** The machine, when it can be asked now; else why not. */
  private ready(id: string): Machine {
    const machine = this.deps.machines.list().items.find((item) => item.id === id);
    if (!machine) {
      throw new MachineError(ErrorCodes.machineNotFound, 404, "Unknown machine.");
    }
    if (
      machine.link === "outdated" ||
      (machine.link === "online" &&
        machine.features !== undefined &&
        !machine.features.includes(CORE_PROJECTS_FEATURE))
    ) {
      throw new MachineError(ErrorCodes.machineOutdated, 409, "Update the other hub.");
    }
    if (machine.link === "main_outdated") {
      throw new MachineError(ErrorCodes.hubOutdated, 409, "Update this hub.");
    }
    if (machine.link !== "online") {
      throw new MachineError(ErrorCodes.machineUnreachable, 502, "The other hub does not answer.", {
        link: machine.link,
      });
    }
    return machine;
  }

  async folders(id: string, query: { path?: string; hidden: boolean }): Promise<FolderListing> {
    this.ready(id);
    return this.deps.call(id, "folders.list", {
      ...(query.path === undefined ? {} : { path: query.path }),
      ...(query.hidden ? { hidden: true } : {}),
    });
  }

  async register(body: MachinesRegisterProject): Promise<Project> {
    const { commandId, id, path, name, color, shape } = body;
    if (color !== undefined && !isColor(color)) {
      throw new MachineError(ErrorCodes.colorInvalid, 400, "Colours are upper-case #RRGGBB.");
    }
    this.ready(id);
    const look = {
      ...(name === undefined ? {} : { name }),
      ...(color === undefined ? {} : { color }),
      ...(shape === undefined ? {} : { shape }),
    };
    let remoteId: string;
    try {
      ({ remoteId } = await this.deps.call(id, "project.register", { commandId, path, ...look }));
    } catch (error) {
      if (lost(error)) throw unknownOutcome();
      throw error;
    }
    const project = this.deps.choose(id, remoteId, look);
    if (!project) throw unknownOutcome();
    return project;
  }

  /**
   * FB-116 (AD-130): where the page of that computer opens at `path`. With a one-time code of
   * that hub when it lets this one; else the plain page, which then pairs the usual way. The
   * address is the one checked by `hubPageOrigin`, never a link that computer sent.
   */
  async open(id: string, path = "/"): Promise<string> {
    const machine = this.deps.machines.list().items.find((item) => item.id === id);
    if (!machine) {
      throw new MachineError(ErrorCodes.machineNotFound, 404, "Unknown machine.");
    }
    const next = safeNextPath(path);
    if (next === null) throw new MachineError(ErrorCodes.badRequest, 400, "Not a page path.");
    const origin = machine.pageOrigin;
    if (!origin) {
      throw new MachineError(
        ErrorCodes.machineUnreachable,
        409,
        "That computer has no address a page can be opened at.",
      );
    }
    if (machine.link === "online" && machine.features?.includes(CORE_GATEWAY_FEATURE)) {
      try {
        const { code } = await this.deps.call(id, "pairing.create", {});
        const page = next === "/m" || next.startsWith("/m/") ? "/m/pair" : "/pair";
        return `${origin}${page}#code=${code}&next=${encodeURIComponent(next)}`;
      } catch {
        // Not allowed, an older hub or no answer: the page without a code.
      }
    }
    return `${origin}${next}`;
  }

  async requestRights(id: string, rights: DeviceRight[]): Promise<void> {
    const machine = this.ready(id);
    // An older hub refuses the whole request for a right's name it does not know.
    if (rights.includes("gateway") && !machine.features?.includes(CORE_GATEWAY_FEATURE)) {
      throw new MachineError(ErrorCodes.machineOutdated, 409, "Update the other hub.");
    }
    await this.deps.call(id, "rights.request", { rights });
    if (rights.includes("gateway")) this.deps.machines.expectRight?.();
  }
}
