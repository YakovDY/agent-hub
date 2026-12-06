/**
 * FB-18 helpers: which projects are inactive and how lists split around them. An unknown
 * project id counts as active, so an item never vanishes because the roster lags.
 */
export interface HasActive {
  projectId: string;
  active: boolean;
}

/** Whether `id` is active; a project the roster does not know counts as active. */
export function isProjectActive(projects: readonly HasActive[], id: string): boolean {
  return projects.find((p) => p.projectId === id)?.active !== false;
}

/** Splits `items` by the activity of their project; order is kept in both halves. */
export function splitByProject<T extends { projectId: string }>(
  items: readonly T[],
  projects: readonly HasActive[],
): { active: T[]; inactive: T[] } {
  const inactiveIds = new Set(projects.filter((p) => p.active === false).map((p) => p.projectId));
  const active: T[] = [];
  const inactive: T[] = [];
  for (const item of items) (inactiveIds.has(item.projectId) ? inactive : active).push(item);
  return { active, inactive };
}
