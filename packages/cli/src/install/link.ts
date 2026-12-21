/**
 * The `agent-hub` command on the user's PATH (`~/.local/bin`). POSIX: a symlink to the CLI
 * launcher. win32 (FB-82 X9): a standard user may not make symlinks, so `agent-hub.cmd` calls
 * node with the launcher; a foreign file there is a preflight problem, and a checkout path
 * outside ASCII gets no file (cmd reads it in the OEM code page): the full command is printed.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { writeAtomic } from "./atomic.ts";
import { hostPlatform, type InstallContext, type InstallPaths } from "./context.ts";

/** Whether `~/.local/bin/agent-hub` may be (re)placed: absent or a symlink, never a file. */
export function linkProblem(link: string): string | null {
  try {
    const stat = lstatSync(link);
    if (stat.isSymbolicLink()) return null;
    return `${link} exists and is not a symlink; move it away first`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function linkPointsTo(link: string, target: string): boolean {
  try {
    return (
      lstatSync(link).isSymbolicLink() &&
      resolve(dirname(link), readlinkSync(link)) === resolve(target)
    );
  } catch {
    return false;
  }
}

/** The CLI launcher in either layout: `packages/cli/bin/…` of a checkout, or a bundle's `node_modules/@agent-hub/cli/bin/…`. */
const HUB_CLI_TARGET =
  /[\\/](?:packages|node_modules[\\/]@agent-hub)[\\/]cli[\\/]bin[\\/]agent-hub(?:\.mjs|-bundle)?$/;

/**
 * Whether the link targets the CLI launcher or its legacy sh predecessor (`bin/agent-hub`), in
 * this install or in the other form (a checkout where a bundle is installed, or the reverse).
 */
export function linkPointsToCli(link: string, cliBin: string): boolean {
  if (linkPointsTo(link, cliBin) || linkPointsTo(link, join(dirname(cliBin), "agent-hub"))) {
    return true;
  }
  try {
    return lstatSync(link).isSymbolicLink() && HUB_CLI_TARGET.test(readlinkSync(link));
  } catch {
    return false;
  }
}

const CMD_MARK = "@rem agent-hub launcher";
const isAscii = (text: string): boolean => /^[\x20-\x7e]*$/.test(text);

/** The `agent-hub.cmd` text; `%` is doubled so cmd keeps it. */
export function cmdContent(ctx: InstallContext): string {
  const word = (path: string) => `"${path.replaceAll("%", "%%")}"`;
  return `${CMD_MARK}\r\n@echo off\r\n${word(ctx.nodePath)} ${word(ctx.cliBin)} %*\r\n`;
}

const win = (ctx: InstallContext): boolean => hostPlatform(ctx) === "win32";
const cmdAllowed = (ctx: InstallContext): boolean => isAscii(ctx.nodePath) && isAscii(ctx.cliBin);

function readCmd(link: string): string | null {
  try {
    return readFileSync(link, "utf8");
  } catch {
    return null;
  }
}

export function linkProblemFor(ctx: InstallContext, paths: InstallPaths): string | null {
  if (!win(ctx)) return linkProblem(paths.link);
  if (!existsSync(paths.link)) return null;
  const text = readCmd(paths.link);
  return text?.startsWith(CMD_MARK) === true
    ? null
    : `${paths.link} exists and is not an agent-hub launcher; move it away first`;
}

/** Whether the link is ours (uninstall removes only that). */
export function isOurLink(ctx: InstallContext, paths: InstallPaths): boolean {
  return win(ctx)
    ? readCmd(paths.link)?.startsWith(CMD_MARK) === true
    : linkPointsToCli(paths.link, ctx.cliBin);
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function upToDate(ctx: InstallContext, paths: InstallPaths): boolean {
  return win(ctx) ? readCmd(paths.link) === cmdContent(ctx) : linkPointsTo(paths.link, ctx.cliBin);
}

/** The plan line for the link. */
export function linkPlanLine(ctx: InstallContext, paths: InstallPaths): string {
  if (win(ctx) && !cmdAllowed(ctx)) {
    return `Link: none (the checkout path is not ASCII; run ${fullCommand(ctx)})`;
  }
  const action = upToDate(ctx, paths)
    ? "keep"
    : existsSync(paths.link) || isLink(paths.link)
      ? "replace"
      : "create";
  return win(ctx)
    ? `Link: ${paths.link} (${action})`
    : `Link: ${paths.link} -> ${ctx.cliBin} (${action})`;
}

export function fullCommand(ctx: InstallContext): string {
  return `"${ctx.nodePath}" "${ctx.cliBin}" <command>`;
}

/** Makes the link; returns a line to print when none could be made (win32, non-ASCII path). */
export function makeLink(ctx: InstallContext, paths: InstallPaths): string | null {
  mkdirSync(paths.linkDir, { recursive: true });
  if (win(ctx)) {
    if (!cmdAllowed(ctx)) {
      return `No agent-hub.cmd was made (the checkout path is not ASCII). Run ${fullCommand(ctx)}.\n`;
    }
    if (!upToDate(ctx, paths)) writeAtomic(paths.link, Buffer.from(cmdContent(ctx), "utf8"), 0o755);
    return null;
  }
  if (!linkPointsTo(paths.link, ctx.cliBin)) {
    const temp = `${paths.link}.agent-hub-${process.pid}.tmp`;
    rmSync(temp, { force: true });
    symlinkSync(ctx.cliBin, temp);
    renameSync(temp, paths.link);
  }
  return null;
}
