/**
 * `agent-hub` CLI. `pair` and `status` talk to the core over the local admin socket
 * (`$AGENT_HUB_HOME/admin.sock`, AD-29). `install` and `uninstall` set up and remove the hook
 * block, the LaunchAgent and the state dir (AD-28). `doctor` arrives with a later E01 story.
 *
 * Exit codes: 0 ok, 1 core not reachable or error, 2 usage or no TTY.
 */
import { installCommand } from "./commands/install.ts";
import { pairCommand } from "./commands/pair.ts";
import { statusCommand } from "./commands/status.ts";
import { uninstallCommand } from "./commands/uninstall.ts";
import { defaultInstallContext, type InstallContext } from "./install/context.ts";
import { Exit, type Io, processIo } from "./io.ts";

const USAGE = `Usage: agent-hub <command>

Commands:
  install    Set up the hook block, the LaunchAgent and the state dir
             [--dry-run] [--yes] [--rotate-token]
  uninstall  Remove them and restore ~/.claude/settings.json [--yes] [--keep-data]
  pair       Print a one-time code, URL and QR to pair a device (needs a terminal)
  status     Show the running core's version, epoch, ports, counts and health
`;

const LATER = new Set(["doctor"]);

export async function run(
  argv: readonly string[],
  io: Io = processIo,
  ctx?: InstallContext,
): Promise<Exit> {
  const [command, ...rest] = argv;
  if (command === "-h" || command === "--help" || command === "help") {
    io.out(USAGE);
    return Exit.ok;
  }
  if (rest.length > 0 && (command === "pair" || command === "status")) {
    io.err(`agent-hub ${command}: takes no arguments.\n${USAGE}`);
    return Exit.usage;
  }
  if (command === "pair") return pairCommand(io);
  if (command === "status") return statusCommand(io);
  if (command === "install") return installCommand(rest, io, ctx ?? defaultInstallContext());
  if (command === "uninstall") return uninstallCommand(rest, io, ctx ?? defaultInstallContext());
  if (command !== undefined && LATER.has(command)) {
    io.err(`agent-hub: command "${command}" is not available yet.\n`);
    return Exit.error;
  }
  io.err(command === undefined ? USAGE : `agent-hub: unknown command "${command}".\n${USAGE}`);
  return Exit.usage;
}

if (import.meta.main) {
  process.exitCode = await run(process.argv.slice(2));
}
