/**
 * Doctor's Windows access-list check (FB-82 X10): the state dir and the files that hold secrets
 * are open only to the user, SYSTEM and Administrators. Read through `Get-Acl` as SDDL, so the
 * answer does not depend on the language of Windows. Output names files, never paths or account
 * names of other people. POSIX has no such check (modes are checked by the installer and the
 * core), so macOS and Linux reports are unchanged.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AclInspect, WinAcl } from "@agent-hub/platform/acl";
import type { InstallPaths } from "../install/context.ts";
import { TITLES } from "./checks.ts";
import { type Check, checkFrom } from "./report.ts";

/** The secrets under the state dir (the files the installer and the core create). */
export const SECRET_FILES = [
  "host.token",
  "hook.token",
  "admin.endpoint",
  "config.json",
  "vapid.json",
  "hub.db",
  "hub.db-wal",
  "hub.db-shm",
] as const;

const FIX = "fix: agent-hub install --yes sets it again";

export function aclCheck(
  acl: WinAcl,
  paths: InstallPaths,
  exists: (path: string) => boolean = existsSync,
): Check {
  const id = "install.acl";
  const fails: string[] = [];
  const warns: string[] = [];
  const targets: Array<[string, string]> = [["the state dir", paths.stateDir]];
  for (const name of SECRET_FILES) {
    const path = join(paths.stateDir, name);
    if (exists(path)) targets.push([name, path]);
  }
  for (const [label, path] of targets) {
    let verdict: AclInspect;
    try {
      verdict = acl.inspect(path);
    } catch (error) {
      verdict = {
        ok: false,
        reason: "unreadable",
        detail: String((error as Error)?.message ?? error),
      };
    }
    if (verdict.ok) {
      if (label === "the state dir" && !verdict.protectedDacl) {
        warns.push(`the state dir takes its access list from the profile folder; ${FIX}`);
      }
    } else if (verdict.reason === "open") {
      fails.push(`${label} is open to ${verdict.foreign.join(", ")}; ${FIX}`);
    } else {
      warns.push(`the access list of ${label} cannot be read (${verdict.detail})`);
    }
  }
  return checkFrom(id, TITLES[id], {
    fails,
    warns,
    passes: [`${targets.length} item(s) open only to you, SYSTEM and Administrators`],
  });
}
