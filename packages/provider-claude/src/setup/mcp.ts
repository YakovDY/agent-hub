/**
 * The user-scope `agent-hub` MCP server (E02 AD-47, story 6): added and removed only through
 * `claude mcp get|add|remove`, run with the installer's environment (so `HOME` is the one the
 * paths come from). Claude Code owns `~/.claude.json`; the installer never edits it.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";

/** What the `claude mcp` calls need from the setup context. */
export interface McpEnv {
  env: Record<string, string | undefined>;
  nodePath: string;
  /** The built share server registered as the MCP server. */
  mcpShareMain: string;
}

export const MCP_SERVER_NAME = "agent-hub";
/** The allow rule for the share tool in `~/.claude/settings.json` `permissions.allow`. */
export const SHARE_ALLOW_RULE = "mcp__agent-hub__share_artifact";
const CLAUDE_TIMEOUT_MS = 30_000;

export interface ClaudeResult {
  ok: boolean;
  /** Exit code, or the spawn error code. */
  code: string;
  stdout: string;
  stderr: string;
}

/**
 * Runs `claudeBin args…` with `ctx.env`; never throws. `claudeBin` is the resolved executable
 * (`resolveClaudeBin`: on Windows a real `.exe`, an npm `.cmd` shim already unwrapped), run
 * directly: `shell` stays off, so no argument is ever read by `cmd.exe` or `sh`. A `.cmd` or
 * `.bat` that reaches here is refused (Node cannot start one without a shell).
 */
export function runClaude(
  ctx: McpEnv,
  claudeBin: string,
  args: readonly string[],
): Promise<ClaudeResult> {
  return new Promise((done) => {
    if (/\.(cmd|bat)$/i.test(claudeBin)) {
      done({
        ok: false,
        code: "SHIM",
        stdout: "",
        stderr: `${claudeBin} is a .cmd shim; set claudeBin to claude.exe`,
      });
      return;
    }
    execFile(
      claudeBin,
      [...args],
      {
        env: ctx.env as NodeJS.ProcessEnv,
        timeout: CLAUDE_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        shell: false,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        done({
          ok: !error,
          code: error ? String((error as NodeJS.ErrnoException).code ?? "error") : "0",
          stdout: String(stdout),
          stderr: String(stderr).trim(),
        });
      },
    );
  });
}

/**
 * What `claude mcp get agent-hub` shows: `absent` (it fails: no such server), `ours` (its
 * output names this install's share server), `stale` (the hub's share server at another place,
 * user scope, the file there exists and is no `versions/<x>` folder: a checkout where a bundle
 * is now installed, or the reverse; it works, install replaces it), `dead` (the same, but the
 * file is gone or lies in a version folder that an update may remove; install replaces it)
 * or `foreign` (another server holds the name, or the hub's one is not in user scope).
 */
export type McpState = "absent" | "ours" | "stale" | "dead" | "foreign";

/** The hub's share server in either layout: `<repo>/packages/mcp-share/…` or a bundle's `node_modules/@agent-hub/mcp-share/…`. */
const HUB_SHARE_SERVER =
  /[\\/](?:packages|node_modules[\\/]@agent-hub)[\\/]mcp-share[\\/]dist[\\/]main\.js/;
const VERSION_FOLDER = /[\\/]versions[\\/][^\\/]+[\\/]/;
const USER_SCOPE = /Scope:\s*User|--scope\s+user/i;

/** The absolute path of the share server in `claude mcp get`'s output, or null. */
function sharePathOf(stdout: string): string | null {
  for (const line of stdout.split("\n")) {
    const hit = HUB_SHARE_SERVER.exec(line);
    if (hit === null) continue;
    const end = hit.index + hit[0].length;
    // The path starts at the last `/` or drive letter that follows a space, quote or `=`.
    const head = line.slice(0, end);
    const start = [...head.matchAll(/(?:^|[\s"'=])((?:\/|[A-Za-z]:[\\/]))/g)].at(-1);
    if (start === undefined) return null;
    return head.slice(start.index + start[0].length - (start[1] ?? "").length);
  }
  return null;
}

export async function mcpGet(ctx: McpEnv, claudeBin: string): Promise<McpState> {
  const result = await runClaude(ctx, claudeBin, ["mcp", "get", MCP_SERVER_NAME]);
  if (!result.ok) return "absent";
  if (result.stdout.includes(ctx.mcpShareMain)) return "ours";
  const path = sharePathOf(result.stdout);
  if (path === null || !USER_SCOPE.test(result.stdout)) return "foreign";
  return existsSync(path) && !VERSION_FOLDER.test(path) ? "stale" : "dead";
}

/** The `claude mcp add` argv: user scope, stdio, this node and this install's built server. */
export function mcpAddArgs(ctx: McpEnv): string[] {
  return ["mcp", "add", "--scope", "user", MCP_SERVER_NAME, "--", ctx.nodePath, ctx.mcpShareMain];
}

export function mcpAdd(ctx: McpEnv, claudeBin: string): Promise<ClaudeResult> {
  return runClaude(ctx, claudeBin, mcpAddArgs(ctx));
}

export function mcpRemove(ctx: McpEnv, claudeBin: string): Promise<ClaudeResult> {
  return runClaude(ctx, claudeBin, ["mcp", "remove", "--scope", "user", MCP_SERVER_NAME]);
}
