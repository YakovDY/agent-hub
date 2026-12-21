/**
 * FB-95: whether Claude Code already trusts a project folder (`launch.describe` `folderTrust`).
 * Trusted when `.claude.json` (`$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`) records
 * `projects[dir].hasTrustDialogAccepted === true` for the root or a folder above it, or when
 * Claude Code already keeps a transcript of a session of this root. Anything else, an unreadable
 * or missing file included, is `ask`. The file is only read: nothing of it is kept, logged or
 * written.
 */
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { defaultTranscriptRoot } from "./conversation-watch.ts";
import { projectFolderName } from "./transcript/stitch.ts";

export interface FolderTrustOptions {
  env?: NodeJS.ProcessEnv;
  platform?: string;
}

function configFile(env: NodeJS.ProcessEnv): string {
  const dir = env.CLAUDE_CONFIG_DIR;
  return join(dir && isAbsolute(dir) ? dir : homedir(), ".claude.json");
}

/** Windows compares with `/` or `\` and ignores case; a trailing separator does not matter. */
function keyOf(path: string, win: boolean): string {
  const slashed = win ? path.replace(/\\/g, "/").toLowerCase() : path;
  return slashed.length > 1 ? slashed.replace(/\/+$/, "") : slashed;
}

function trustedInConfig(root: string, env: NodeJS.ProcessEnv, win: boolean): boolean {
  let projects: unknown;
  try {
    projects = (JSON.parse(readFileSync(configFile(env), "utf8")) as { projects?: unknown })
      .projects;
  } catch {
    return false;
  }
  if (projects === null || typeof projects !== "object" || Array.isArray(projects)) return false;
  const trusted = new Set<string>();
  for (const [path, value] of Object.entries(projects)) {
    if ((value as { hasTrustDialogAccepted?: unknown } | null)?.hasTrustDialogAccepted === true) {
      trusted.add(keyOf(path, win));
    }
  }
  for (let dir = root; ; dir = dirname(dir)) {
    if (trusted.has(keyOf(dir, win))) return true;
    if (dirname(dir) === dir) return false;
  }
}

function hasTranscript(root: string, env: NodeJS.ProcessEnv): boolean {
  try {
    const folder = join(defaultTranscriptRoot(env), projectFolderName(root));
    return readdirSync(folder).some((name) => name.endsWith(".jsonl"));
  } catch {
    return false;
  }
}

export function folderTrustOf(root: string, options: FolderTrustOptions = {}): "trusted" | "ask" {
  const env = options.env ?? process.env;
  const win = (options.platform ?? process.platform) === "win32";
  return trustedInConfig(root, env, win) || hasTranscript(root, env) ? "trusted" : "ask";
}
