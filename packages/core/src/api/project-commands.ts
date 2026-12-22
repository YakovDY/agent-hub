import {
  CommandNames,
  ErrorCodes,
  EventTypes,
  PALETTE,
  ProjectsRegister,
  ProjectsRemove,
  ProjectsSetActive,
  ProjectsUpdate,
  SLEEP_SWEEP_MAX_MS,
  SLEEP_SWEEP_MIN_MS,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { ulid } from "ulid";
import {
  defaultProjectName,
  isColor,
  normalizeIgnoredFolders,
  type PathRejection,
  paletteIndexOf,
  pickPaletteIndex,
  resolveProjectRoot,
  rootConflict,
} from "../domain/projects.ts";
import {
  deleteProject,
  getProject,
  insertProject,
  listProjects,
  localRoot,
  ownerOfRow,
  type ProjectRow,
  paletteUsage,
  rosterSessionIds,
  setProjectActive,
  toWireProject,
  updateProject,
} from "../store/projects.ts";
import { accepted, registerCommand, rejected } from "./commands.ts";
import { rightMissing } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

export const PATH_STATUS: Record<PathRejection, number> = {
  path_not_found: 400,
  path_not_directory: 400,
  path_forbidden: 400,
  path_already_registered: 409,
  path_overlaps: 409,
};

const PATH_MESSAGE: Record<PathRejection, string> = {
  path_not_found: "No such directory.",
  path_not_directory: "The path is not a directory.",
  path_forbidden: "The root directory and the home directory cannot be projects.",
  path_already_registered: "This directory is already a project.",
  path_overlaps: "The directory is inside or above a registered project.",
};

const COLOR_MESSAGE = "Colours are upper-case #RRGGBB.";

/**
 * `projects.register`, `projects.update`, `projects.setActive` and `projects.remove` (AD-34). Each runs inside the
 * command transaction; events go out after commit, so a snapshot is consistent with `seq`.
 */
export function registerProjectCommands(app: FastifyInstance, ctx: ApiContext): void {
  const { auth, bus, db } = ctx;

  registerCommand(app, ctx, {
    name: CommandNames.projectsRegister,
    schema: ProjectsRegister,
    persist: true,
    run(body, call) {
      // FB-104: the right may have been taken back while the body was read.
      const caller = call.deviceId ?? "";
      if (auth.roleOf(caller) !== "person" && !auth.hasRight(caller, "projects")) {
        const { statusCode, code, message } = rightMissing(false);
        return rejected(body.commandId, statusCode, code, message);
      }
      if (body.color !== undefined && !isColor(body.color)) {
        return rejected(body.commandId, 400, ErrorCodes.colorInvalid, COLOR_MESSAGE);
      }
      const resolved = resolveProjectRoot(body.path, ctx.projects.homeDir);
      if (!resolved.ok) {
        return rejected(
          body.commandId,
          PATH_STATUS[resolved.code],
          resolved.code,
          PATH_MESSAGE[resolved.code],
        );
      }
      const conflict = rootConflict(
        resolved.rootPath,
        // FB-83: only folders of this computer can overlap this one.
        listProjects(db).flatMap((row) => localRoot(row) ?? []),
      );
      if (conflict) {
        return rejected(body.commandId, PATH_STATUS[conflict], conflict, PATH_MESSAGE[conflict]);
      }
      let color: string;
      let paletteIndex: number | null;
      if (body.color === undefined) {
        const picked = pickPaletteIndex(paletteUsage(db));
        color = PALETTE[picked] ?? PALETTE[0];
        paletteIndex = picked;
      } else {
        color = body.color;
        paletteIndex = paletteIndexOf(body.color);
      }
      const now = auth.now();
      const row: ProjectRow = {
        id: `prj_${ulid()}`,
        root: { kind: "local", path: resolved.rootPath },
        name: body.name ?? defaultProjectName(resolved.rootPath),
        color,
        paletteIndex,
        shape: body.shape ?? "dome",
        createdAt: now,
        updatedAt: now,
      };
      insertProject(db, row);
      const project = toWireProject(row);
      return {
        ...accepted(body.commandId, { project }),
        afterCommit: () => bus.publish(EventTypes.projectRegistered, { project }),
      };
    },
  });

  registerCommand(app, ctx, {
    name: CommandNames.projectsUpdate,
    schema: ProjectsUpdate,
    persist: true,
    run(body) {
      const current = getProject(db, body.projectId);
      if (!current) {
        return rejected(body.commandId, 404, ErrorCodes.projectNotFound, "Unknown project.");
      }
      if (body.color !== undefined && !isColor(body.color)) {
        return rejected(body.commandId, 400, ErrorCodes.colorInvalid, COLOR_MESSAGE);
      }
      let ignoredFolders = current.ignoredFolders ?? [];
      if (body.ignoredFolders !== undefined) {
        const normalised = normalizeIgnoredFolders(body.ignoredFolders);
        if (normalised === null) {
          return rejected(
            body.commandId,
            400,
            ErrorCodes.ignoredFoldersInvalid,
            "Ignored folders must be at most 32 relative subfolders without '..'.",
          );
        }
        ignoredFolders = normalised;
      }
      if (
        typeof body.sleepSweepMs === "number" &&
        (body.sleepSweepMs < SLEEP_SWEEP_MIN_MS || body.sleepSweepMs > SLEEP_SWEEP_MAX_MS)
      ) {
        return rejected(
          body.commandId,
          400,
          ErrorCodes.sleepSweepInvalid,
          "The sweep time is between one minute and 365 days, or null for never.",
        );
      }
      // FB-83: a machine's ignored folders are set on that machine.
      if (
        ownerOfRow(current) !== null &&
        ignoredFolders.join("\n") !== (current.ignoredFolders ?? []).join("\n")
      ) {
        return rejected(
          body.commandId,
          422,
          ErrorCodes.unsupported,
          "Ignored folders are set on the computer that owns the project.",
          { reason: "machine_project" },
        );
      }
      const row: ProjectRow = {
        ...current,
        name: body.name ?? current.name,
        shape: body.shape ?? current.shape,
        ignoredFolders,
        sleepSweepMs: body.sleepSweepMs === undefined ? current.sleepSweepMs : body.sleepSweepMs,
        groupAsleep: body.groupAsleep ?? current.groupAsleep,
        ...(body.color === undefined
          ? {}
          : { color: body.color, paletteIndex: paletteIndexOf(body.color) }),
        updatedAt: auth.now(),
      };
      updateProject(db, row);
      const project = toWireProject(row);
      const previousIgnored = current.ignoredFolders ?? [];
      return {
        ...accepted(body.commandId, { project }),
        afterCommit: () => {
          bus.publish(EventTypes.projectUpdated, { project });
          // FB-50: sessions that became ignored leave the roster, those that came back return.
          if (
            body.ignoredFolders !== undefined &&
            previousIgnored.join("\n") !== ignoredFolders.join("\n")
          ) {
            for (const change of ctx.roster.settingsChanged(row.id, previousIgnored, auth.now())) {
              if (change.kind === "removed") {
                bus.publish(EventTypes.sessionRemoved, {
                  sessionId: change.sessionId,
                  projectId: change.projectId,
                  reason: change.reason,
                });
              } else if (change.kind === "session") {
                bus.publish(EventTypes.sessionAdded, { session: change.session });
                // FB-59: the client dropped its subagents when the session left.
                ctx.watchdog.republish(change.record.sessionId);
              }
            }
          }
        },
      };
    },
  });

  registerCommand(app, ctx, {
    name: CommandNames.projectsSetActive,
    schema: ProjectsSetActive,
    persist: true,
    run(body) {
      const current = getProject(db, body.projectId);
      if (!current) {
        return rejected(body.commandId, 404, ErrorCodes.projectNotFound, "Unknown project.");
      }
      if ((current.active !== false) === body.active) {
        return accepted(body.commandId, { project: toWireProject(current) });
      }
      const row: ProjectRow = { ...current, active: body.active, updatedAt: auth.now() };
      setProjectActive(db, row.id, body.active, row.updatedAt);
      const project = toWireProject(row);
      return {
        ...accepted(body.commandId, { project }),
        afterCommit: () => bus.publish(EventTypes.projectUpdated, { project }),
      };
    },
  });

  registerCommand(app, ctx, {
    name: CommandNames.projectsRemove,
    schema: ProjectsRemove,
    persist: true,
    run(body) {
      const projectId = body.projectId;
      const current = getProject(db, projectId);
      if (!current) {
        return rejected(body.commandId, 404, ErrorCodes.projectNotFound, "Unknown project.");
      }
      // FB-83: it would return with the machine's next report. One left over from a machine that
      // is no longer configured can be removed.
      const owner = ownerOfRow(current);
      if (
        owner !== null &&
        ctx.providers?.().some((info) => info.id === owner && info.machine !== undefined) === true
      ) {
        return rejected(
          body.commandId,
          422,
          ErrorCodes.unsupported,
          "The project is removed on the computer that owns it.",
          { reason: "machine_project" },
        );
      }
      const sessionIds = rosterSessionIds(db, projectId, auth.now() - ctx.projects.rosterWindowMs);
      deleteProject(db, projectId);
      return {
        ...accepted(body.commandId, {}),
        afterCommit: () => {
          // Its rows went with the project; later polls see their cwd outside every root.
          ctx.roster.forgetProject(projectId);
          // Its attention rows went with it too; clients drop them on `project.removed`.
          ctx.attention.forgetProject(projectId);
          // Its sessions' open waits end here, cut short (censored).
          ctx.metrics.censorProjectWaits(projectId, auth.now());
          for (const sessionId of sessionIds) {
            bus.publish(EventTypes.sessionRemoved, {
              sessionId,
              projectId,
              reason: "project_removed",
            });
          }
          bus.publish(EventTypes.projectRemoved, { projectId });
        },
      };
    },
  });
}
