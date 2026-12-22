/**
 * FB-83 (AD-119, AD-122): the projects of another computer. A machine reports them; the core mints
 * its own `prj_` id and keeps the owner. The root and the ignored folders are the machine's facts,
 * name, colour, shape, active, sweep and grouping are copied once and are the user's own here.
 * Nothing here touches the disk: a root of a machine is a string.
 */
import {
  baseNameAnyOs,
  EventTypes,
  PALETTE,
  type Project,
  SLIME_SHAPES,
  type SlimeShape,
} from "@agent-hub/contract";
import type { EventData } from "@agent-hub/contract/provider/v2";
import { ulid } from "ulid";
import type { EventBus } from "../events/bus.ts";
import type { Logger } from "../log.ts";
import type { Db } from "../store/db.ts";
import {
  deleteProject,
  getForeignProject,
  insertProject,
  listProjects,
  listProjectsOf,
  localRoot,
  type ProjectRow,
  paletteUsage,
  rosterSessionIds,
  toWireProject,
  updateForeignFacts,
  updateProject,
} from "../store/projects.ts";
import { foreignBaseName } from "./foreign-paths.ts";
import { paletteIndexOf, pickPaletteIndex } from "./projects.ts";
import type { Roster } from "./roster.ts";

export interface ForeignProjectsDeps {
  db: Db;
  bus: EventBus;
  log: Logger;
  roster: Roster;
  attention: { forgetProject(projectId: string): void };
  metrics: { censorProjectWaits(projectId: string, at: number): void };
  rosterWindowMs: number;
  now: () => number;
  /** A project of a machine was added (the depth-one filter keeps what it saw). */
  added?: (projectId: string) => void;
}

/** Removes a machine's project with its sessions, as `projects.remove` does for a local one. */
function drop(deps: ForeignProjectsDeps, projectId: string): void {
  const now = deps.now();
  const sessionIds = rosterSessionIds(deps.db, projectId, now - deps.rosterWindowMs);
  deleteProject(deps.db, projectId);
  deps.roster.forgetProject(projectId);
  deps.attention.forgetProject(projectId);
  deps.metrics.censorProjectWaits(projectId, now);
  for (const sessionId of sessionIds) {
    deps.bus.publish(EventTypes.sessionRemoved, {
      sessionId,
      projectId,
      reason: "project_removed",
    });
  }
  deps.bus.publish(EventTypes.projectRemoved, { projectId });
}

/** Everything of a machine that was removed here. */
export function forgetMachineProjects(deps: ForeignProjectsDeps, owner: string): void {
  deps.roster.forgetWaiting(owner);
  for (const row of listProjectsOf(deps.db, owner)) drop(deps, row.id);
}

interface LocalLook {
  row: ProjectRow;
  folder: string;
}

/** The projects of this computer, read once per report. */
function localLooks(db: Db): LocalLook[] {
  return listProjects(db).flatMap((row) => {
    const root = localRoot(row);
    return root === null ? [] : [{ row, folder: baseNameAnyOs(root).toLowerCase() }];
  });
}

/** At first sight: the colour and shape of a local project of the same folder or project name. */
function lookOf(
  locals: readonly LocalLook[],
  path: string,
  name: string,
): { color: string; paletteIndex: number | null; shape: SlimeShape } | null {
  const folder = foreignBaseName(path).toLowerCase();
  const found =
    locals.find((local) => local.folder === folder) ??
    locals.find((local) => local.row.name.toLowerCase() === name.toLowerCase());
  return found
    ? {
        color: found.row.color,
        paletteIndex: found.row.paletteIndex,
        shape: found.row.shape ?? "dome",
      }
    : null;
}

/**
 * The machine's own colour, unless it is one of the palette's that a project here has already:
 * both hubs hand the palette out from its start, and the meadow tells projects apart by colour.
 */
function freeColor(db: Db, color: string): { color: string; paletteIndex: number | null } {
  const index = paletteIndexOf(color);
  if (index === null) return { color, paletteIndex: null };
  const usage = paletteUsage(db);
  const free = usage[index] ? pickPaletteIndex(usage) : index;
  return { color: PALETTE[free] ?? color, paletteIndex: free };
}

/** What the user chose in the form for this hub's copy of a new project (FB-104). */
export interface ChosenLook {
  name?: string;
  color?: string;
  shape?: SlimeShape;
}

/**
 * The project a machine just registered, with the user's choices on this hub's copy; what was not
 * chosen keeps what the report gave it. Null: the report did not bring it.
 */
export function chooseForeignLook(
  deps: ForeignProjectsDeps,
  owner: string,
  remoteId: string,
  chosen: ChosenLook,
): Project | null {
  const known = getForeignProject(deps.db, owner, remoteId);
  if (!known) return null;
  if (Object.values(chosen).every((value) => value === undefined)) return toWireProject(known);
  const row: ProjectRow = {
    ...known,
    name: chosen.name ?? known.name,
    shape: chosen.shape ?? known.shape,
    ...(chosen.color === undefined
      ? {}
      : { color: chosen.color, paletteIndex: paletteIndexOf(chosen.color) }),
    updatedAt: deps.now(),
  };
  updateProject(deps.db, row);
  deps.roster.settingsStale();
  const project = toWireProject(row);
  deps.bus.publish(EventTypes.projectUpdated, { project });
  return project;
}

export function applyProjectsReport(
  deps: ForeignProjectsDeps,
  owner: string,
  report: EventData<"projects.report">,
): void {
  const { db, bus, log } = deps;
  // Deletions first: the same folder may have come back under a new id.
  if (report.complete) {
    const reported = new Set(report.projects.map((item) => item.remoteId));
    for (const row of listProjectsOf(db, owner)) {
      if (row.root.kind === "foreign" && !reported.has(row.root.remoteId)) drop(deps, row.id);
    }
  }
  let locals: LocalLook[] | null = null;
  for (const item of report.projects) {
    try {
      const now = deps.now();
      const root = {
        kind: "foreign" as const,
        owner,
        remoteId: item.remoteId,
        path: item.root,
      };
      const known = getForeignProject(db, owner, item.remoteId);
      if (known) {
        const same =
          known.root.path === item.root &&
          JSON.stringify(known.ignoredFolders ?? []) === JSON.stringify(item.ignoredFolders);
        if (same) continue;
        const row: ProjectRow = {
          ...known,
          root,
          ignoredFolders: item.ignoredFolders,
          updatedAt: now,
        };
        updateForeignFacts(db, row);
        deps.roster.settingsStale();
        bus.publish(EventTypes.projectUpdated, { project: toWireProject(row) });
        continue;
      }
      locals ??= localLooks(db);
      const look = lookOf(locals, item.root, item.name) ?? {
        ...freeColor(db, item.color),
        shape: (SLIME_SHAPES as readonly string[]).includes(item.shape)
          ? (item.shape as SlimeShape)
          : "dome",
      };
      const row: ProjectRow = {
        id: `prj_${ulid()}`,
        root,
        name: item.name,
        ...look,
        active: item.active,
        ignoredFolders: item.ignoredFolders,
        createdAt: now,
        updatedAt: now,
      };
      insertProject(db, row);
      deps.added?.(row.id);
      deps.roster.settingsStale();
      bus.publish(EventTypes.projectRegistered, { project: toWireProject(row) });
    } catch (error) {
      log.error("project_report_failed", {
        provider: owner,
        code: String((error as { code?: unknown }).code ?? "unknown"),
      });
    }
  }
}
