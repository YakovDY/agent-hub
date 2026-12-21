/**
 * FB-95: whether Claude Code already trusts a project folder (`launch.describe` `folderTrust`).
 * Trusted when `.claude.json` (`$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`) records
 * `projects[dir].hasTrustDialogAccepted === true` for the root or a folder above it, or when
 * Claude Code already keeps a transcript of a session of this root. Anything else, an unreadable
 * or missing file included, is `ask`. The file is only read: nothing of it is kept, logged or
 * written.
 */
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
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

/** How many of the newest transcripts are looked at, and how much of each (its first rows). */
const TRANSCRIPTS_LOOKED_AT = 5;
const HEAD_BYTES = 16_384;

/** The `cwd` values in the first rows of a transcript (a row that is cut or not JSON is skipped). */
function headCwds(file: string): string[] {
  let text: string;
  try {
    const fd = openSync(file, "r");
    try {
      const buffer = Buffer.alloc(HEAD_BYTES);
      text = buffer.subarray(0, readSync(fd, buffer, 0, HEAD_BYTES, 0)).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const line of text.split("\n").slice(0, 40)) {
    try {
      const cwd = (JSON.parse(line) as { cwd?: unknown }).cwd;
      if (typeof cwd === "string") found.push(cwd);
    } catch {
      // a cut or foreign row
    }
  }
  return found;
}

/**
 * Claude Code's folder name for a path is lossy (`/w/client-site` and `/w/client/site` share
 * one), so a transcript counts only when a `cwd` in its first rows is the root or lies under it.
 */
function hasTranscript(root: string, env: NodeJS.ProcessEnv, win: boolean): boolean {
  try {
    const folder = join(defaultTranscriptRoot(env), projectFolderName(root));
    const files = readdirSync(folder)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => ({ path: join(folder, name), at: statSync(join(folder, name)).mtimeMs }))
      .sort((a, b) => b.at - a.at)
      .slice(0, TRANSCRIPTS_LOOKED_AT);
    const base = keyOf(root, win);
    const prefix = base.endsWith("/") ? base : `${base}/`;
    return files.some((file) =>
      headCwds(file.path).some((cwd) => {
        const key = keyOf(cwd, win);
        return key === base || key.startsWith(prefix);
      }),
    );
  } catch {
    return false;
  }
}

export function folderTrustOf(root: string, options: FolderTrustOptions = {}): "trusted" | "ask" {
  const env = options.env ?? process.env;
  const win = (options.platform ?? process.platform) === "win32";
  return trustedInConfig(root, env, win) || hasTranscript(root, env, win) ? "trusted" : "ask";
}
