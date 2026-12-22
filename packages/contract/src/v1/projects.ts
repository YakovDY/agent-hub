import { z } from "zod";
import { Time } from "./common.ts";

/** sRGB hex, upper case: `#RRGGBB`. */
export const Color = z.string().regex(/^#[0-9A-F]{6}$/);
export type Color = z.infer<typeof Color>;

/**
 * The project palette in index order (AD-34): red, orange, amber, green, teal, cyan, blue,
 * indigo, violet, pink, brown, slate. The core picks from it; clients only offer it.
 */
export const PALETTE = [
  "#E5484D",
  "#F76B15",
  "#FFC53D",
  "#46A758",
  "#12A594",
  "#00A2C7",
  "#0090FF",
  "#3E63DD",
  "#8E4EC6",
  "#D6409F",
  "#AD7F58",
  "#8B8D98",
] as const satisfies readonly Color[];

/** Registered project id: `prj_` + ULID. */
export const ProjectId = z.string().regex(/^prj_[0-9A-HJKMNP-TV-Z]{26}$/);
export type ProjectId = z.infer<typeof ProjectId>;

/** Project name: 1 to 64 characters. */
export const ProjectName = z.string().min(1).max(64);

/**
 * The four accepted slime shapes (decisions 2026-12-05: dome, drop, jelly cube, eared), in the
 * meadow art's index order (AD-93). A closed enum in requests; clients draw an unknown value
 * as `dome`.
 */
export const SLIME_SHAPES = ["dome", "drop", "cube", "eared"] as const;
export const SlimeShape = z.enum(SLIME_SHAPES);
export type SlimeShape = z.infer<typeof SlimeShape>;

/** FB-50: bounds of the per-project idle and noise settings (enforced by `projects.update`). */
export const MAX_IGNORED_FOLDERS = 32;
export const MAX_IGNORED_FOLDER_LENGTH = 256;
export const SLEEP_SWEEP_MIN_MS = 60_000;
export const SLEEP_SWEEP_MAX_MS = 365 * 24 * 3_600_000;
/** Default: asleep sessions leave the roster after 24 hours. */
export const DEFAULT_SLEEP_SWEEP_MS = 24 * 3_600_000;

/** A registered project directory (AD-34). `rootPath` is the realpath. */
export const Project = z.object({
  projectId: ProjectId,
  name: z.string(),
  rootPath: z.string(),
  color: Color,
  /** FB-18: an inactive project is still recorded, but sends no notifications. */
  active: z.boolean(),
  /**
   * E05 (AD-93): the project's slime shape on the meadow; `dome` for every existing project.
   * Open on the wire (spine): a missing or unknown value (a newer core) reads as `dome`, so an
   * older cached client still loads the roster.
   */
  shape: SlimeShape.default("dome").catch("dome"),
  /**
   * FB-50: subfolders (relative to the root, normalised, no `..`) whose sessions never enter the
   * roster. FB-66: an entry may hold `*` (one folder level) and `**` (any depth) segments. Open on the wire: a missing or malformed value reads as none.
   */
  ignoredFolders: z.array(z.string()).default([]).catch([]),
  /**
   * FB-50: remove a session from the roster once it has been asleep this long (ms); null never.
   * A missing or malformed value reads as the 24 hour default.
   */
  sleepSweepMs: z
    .number()
    .int()
    .nullable()
    .default(DEFAULT_SLEEP_SWEEP_MS)
    .catch(DEFAULT_SLEEP_SWEEP_MS),
  /** FB-50: clients collapse the project's asleep sessions into one "Сплячі (N)" row. */
  groupAsleep: z.boolean().default(true).catch(true),
  createdAt: Time,
  updatedAt: Time,
  /**
   * FB-83: the id of the machine (a provider with `machine`) that owns the project; `rootPath` is
   * then a path on that computer. Absent: this hub's own project.
   */
  provider: z.string().optional(),
});
export type Project = z.infer<typeof Project>;
