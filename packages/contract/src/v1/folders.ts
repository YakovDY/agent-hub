import { z } from "zod";

/** FB-96: the OS the core runs on; `wsl` is a core inside a WSL distro (Linux paths). */
export const CoreOs = z.enum(["macos", "windows", "linux", "wsl"]);
export type CoreOs = z.infer<typeof CoreOs>;

/**
 * FB-97: whether a folder can become a project, by the same rules as `projects.register`:
 * `project` (already one), `home` and `root` (never one), `inside_project`, `contains_project`.
 */
export const FolderStatus = z.enum([
  "ok",
  "project",
  "home",
  "root",
  "inside_project",
  "contains_project",
]);
export type FolderStatus = z.infer<typeof FolderStatus>;

export const FolderEntry = z.object({
  name: z.string(),
  /** Real path (a link's target). */
  path: z.string(),
  status: FolderStatus,
  /** The project's name when `status` is `project`. */
  projectName: z.string().optional(),
});
export type FolderEntry = z.infer<typeof FolderEntry>;

/**
 * `GET /api/v1/folders?path=<absolute>[&hidden=1]` (FB-97): the folders in one folder of the
 * computer the core runs on, for choosing a project's root. Names of folders only, never files.
 * Without `path`: the home folder; on Windows an empty `path` lists the drives. Errors:
 * `bad_request` 400 (a relative path), `path_not_readable` 403, `path_not_found` 404,
 * `path_not_directory` with the status registration uses.
 */
export const FolderListing = z.object({
  /** Real path of the listed folder; "" for the list of Windows drives. */
  path: z.string(),
  status: FolderStatus,
  projectName: z.string().optional(),
  /**
   * From the top (the root, or the drives) down to `path`, itself included. On Windows the first
   * crumb has `path: ""` and an empty `name`: it stands for the drives.
   */
  crumbs: z.array(z.object({ name: z.string(), path: z.string() })),
  /** One level up; null at the top. */
  parent: z.string().nullable(),
  folders: z.array(FolderEntry),
  /** More folders exist than were sent. */
  truncated: z.boolean(),
});
export type FolderListing = z.infer<typeof FolderListing>;
