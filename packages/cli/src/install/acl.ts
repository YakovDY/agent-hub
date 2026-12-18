/**
 * The installer's access-list step on Windows (FB-82 X10): the state dir and the secret files
 * that exist are restricted to the user, SYSTEM and Administrators (`icacls`, by SID). Unlike the
 * core, which only reports a failure so a running hub never stops, the installer is loud: a list
 * that cannot be set stops the install before the service is registered, with the paths named.
 * Other OSes have modes, which `prepareStateDir` and the core set; nothing happens here.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SetupStepError } from "@agent-hub/contract/provider/setup";
import { fileGuard } from "@agent-hub/platform/fs";
import { SECRET_FILES } from "../doctor/acl.ts";
import { hostPlatform, type InstallContext, type InstallPaths } from "./context.ts";

/** Sets the lists; throws a `SetupStepError` ("access list") naming every path that failed. */
export function secureStateAcl(ctx: InstallContext, paths: InstallPaths): void {
  if (hostPlatform(ctx) !== "win32") return;
  const guard = ctx.fileGuard ?? fileGuard;
  const failures: string[] = [];
  const dir = guard.restrictAcl(paths.stateDir, "dir");
  if (!dir.ok) failures.push(`${paths.stateDir} (${dir.reason})`);
  for (const name of SECRET_FILES) {
    const path = join(paths.stateDir, name);
    if (!existsSync(path)) continue;
    const result = guard.restrictAcl(path, "file");
    if (!result.ok) failures.push(`${path} (${result.reason})`);
  }
  if (failures.length > 0) {
    throw new SetupStepError(
      "access list",
      `could not restrict access to the user, SYSTEM and Administrators: ${failures.join("; ")}. ` +
        "Other accounts on this PC could read the hub's tokens; the service was not registered. " +
        "Fix the folder's permissions and run agent-hub install again",
    );
  }
}
