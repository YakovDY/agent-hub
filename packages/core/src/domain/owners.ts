/**
 * FB-83 (AD-119, design 2.5): who owns a project or a session. Every place that used to take a
 * project for a folder of this computer, or an unknown session for Claude's, asks here.
 */
import type { Db } from "../store/db.ts";
import {
  getProject,
  listProjects,
  ownerOfRow,
  ownerPath,
  type ProjectRow,
} from "../store/projects.ts";
import type { HistoryProject } from "./history.ts";

/** After a machine came back its sessions have this long to report before the sleep sweep. */
export const SWEEP_AFTER_RETURN_MS = 60_000;

/** What the history and the conversation reads see of a project. */
export function historyProject(row: ProjectRow): HistoryProject {
  return {
    projectId: row.id,
    rootPath: ownerPath(row),
    owner: ownerOfRow(row),
    ignoredFolders: row.ignoredFolders ?? [],
  };
}

export interface OwnerSources {
  providers: () => ReadonlyArray<{ id: string; machine?: { link: string; since: string } }>;
  providerOf: (sessionId: string) => string | null;
  providerByPrefix: (sessionId: string) => string | null;
  projectOfSession: (sessionId: string) => string | null;
}

export class Owners {
  private readonly db: Db;
  /** The provider of an id that carries no prefix; null when none is connected. */
  private readonly defaultProvider: () => string | null;
  private sources: OwnerSources | null = null;
  /** Ids of machines' projects, removed ones included: their last events stay foreign. */
  private readonly foreignProjects = new Set<string>();

  constructor(db: Db, defaultProvider: () => string | null) {
    this.db = db;
    this.defaultProvider = defaultProvider;
  }

  /** The runtime and the roster, built after the store. */
  connect(sources: OwnerSources): void {
    this.sources = sources;
    for (const row of listProjects(this.db)) {
      if (ownerOfRow(row) !== null) this.foreignProjects.add(row.id);
    }
  }

  remember(projectId: string): void {
    this.foreignProjects.add(projectId);
  }

  isForeignProject(projectId: string): boolean {
    return this.foreignProjects.has(projectId);
  }

  /** The machine that owns the project; null for a project of this computer (or an unknown one). */
  ofProject(projectId: string): string | null {
    const row = getProject(this.db, projectId);
    return row ? ownerOfRow(row) : null;
  }

  /** The project's root as its owner knows it; only the owner may be sent it. */
  rootOf(projectId: string): string | null {
    const row = getProject(this.db, projectId);
    return row ? ownerPath(row) : null;
  }

  /**
   * The provider a session id belongs to: the roster's, else the one its prefix names. A prefixed
   * id is never the unprefixed provider's, also when nothing of that name is connected. Null for
   * an unprefixed id nobody is connected to own.
   */
  providerOfSession(sessionId: string): string | null {
    const known =
      this.sources?.providerOf(sessionId) ?? this.sources?.providerByPrefix(sessionId) ?? null;
    if (known !== null) return known;
    const colon = sessionId.indexOf(":");
    return colon > 0 ? sessionId.slice(0, colon) : this.defaultProvider();
  }

  /** The machine a session belongs to; null for a session of this computer's agents. */
  ofSession(sessionId: string): string | null {
    const projectId = this.sources?.projectOfSession(sessionId) ?? null;
    if (projectId !== null) return this.ofProject(projectId);
    const provider = this.providerOfSession(sessionId);
    return this.sources?.providers().some((info) => info.id === provider && info.machine)
      ? provider
      : null;
  }

  /** The sleep sweep leaves a machine's project alone unless the machine is online for a while. */
  sweepPaused(projectId: string, now: number): boolean {
    const owner = this.ofProject(projectId);
    if (owner === null) return false;
    const machine = this.sources?.providers().find((info) => info.id === owner)?.machine;
    return !(
      machine?.link === "online" && now - Date.parse(machine.since) >= SWEEP_AFTER_RETURN_MS
    );
  }
}
