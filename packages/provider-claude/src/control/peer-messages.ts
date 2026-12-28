/**
 * FB-119: which hosted sessions accept messages from other local Claude sessions (the option
 * `peerMessageProjects`). The host then passes `crossSessionInbound: "accept"` as a flag
 * setting, which wins over the user's own setting.
 */
import { realPathOf } from "@agent-hub/platform/layout";
import { createPaths } from "@agent-hub/platform/paths";

/**
 * The spec field for a session started in `cwd`: set when `cwd` is one of `folders` or lies
 * inside one (by path segments, symlinks resolved on both sides).
 */
export function peerMessagesSpec(
  cwd: string,
  folders: readonly string[] | undefined,
  platform: string = process.platform,
): { peerMessages?: true } {
  if (!folders || folders.length === 0) return {};
  const { isUnder } = createPaths({ platform });
  const real = realPathOf(cwd);
  return folders.some((folder) => isUnder(real, realPathOf(folder))) ? { peerMessages: true } : {};
}
