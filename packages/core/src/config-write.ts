/** The one way the core changes a key of the user's `config.json` (FB-99, FB-108). */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";

/**
 * Applies `edit` to the file's JSON object and writes it back atomically: every other key, the
 * file's permissions and a symlink's target are kept. A missing file is an empty object, or with
 * `createMissing: false` stays missing.
 */
export function editConfigFile(
  path: string,
  edit: (current: Record<string, unknown>) => void,
  createMissing = true,
): void {
  let target = path;
  let mode = 0o600;
  let current: Record<string, unknown> = {};
  try {
    target = realpathSync(path);
    mode = statSync(target).mode & 0o777;
    const parsed: unknown = JSON.parse(readFileSync(target, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("config.json does not hold a JSON object");
    }
    current = parsed as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (!createMissing) return;
  }
  edit(current);
  const temp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(current, null, 2)}\n`, { mode, flag: "wx" });
    chmodSync(temp, mode);
    renameSync(temp, target);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** FB-108: sets `updates.autoInstall`, keeping the other keys of `updates`. */
export function writeAutoInstall(path: string, autoInstall: boolean): void {
  editConfigFile(path, (current) => {
    const updates = current.updates;
    current.updates = {
      ...(typeof updates === "object" && updates !== null && !Array.isArray(updates)
        ? updates
        : {}),
      autoInstall,
    };
  });
}
