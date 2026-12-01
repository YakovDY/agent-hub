/** Project directories for tests, under agent-hub's own git-ignored `sandbox/`. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const SANDBOX = fileURLToPath(new URL("../../../../sandbox/", import.meta.url));

export interface Sandbox {
  /** realpath of this test's own directory inside `sandbox/`. */
  root: string;
  /** Creates `root/<path>` (recursively) and returns its realpath. */
  dir(path: string): string;
  remove(): void;
}

export function createSandbox(prefix: string): Sandbox {
  mkdirSync(SANDBOX, { recursive: true });
  const root = realpathSync(mkdtempSync(join(SANDBOX, `${prefix}-`)));
  return {
    root,
    dir(path) {
      const full = join(root, path);
      mkdirSync(full, { recursive: true });
      return realpathSync(full);
    },
    remove() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
