/**
 * `agent-hub` CLI. `pair` and `status` talk to the core over the local admin socket
 * (`$AGENT_HUB_HOME/admin.sock`, AD-29). `install` and `uninstall` set up and remove the hook
 * block, the service that starts the core and the state dir (AD-28). `doctor` compares the signals and the
 * install with the drift baseline (AD-35).
 *
 * Exit codes: 0 ok, 1 core not reachable or error (doctor: drift), 2 usage or no TTY (doctor:
 * it cannot run).
 */
import { doctorCommand } from "./commands/doctor.ts";
import { installCommand } from "./commands/install.ts";
import { interfaceCommand } from "./commands/interface.ts";
import { pairCommand } from "./commands/pair.ts";
import { remoteCommand } from "./commands/remote.ts";
import { restartCommand } from "./commands/restart.ts";
import { rollbackCommand } from "./commands/rollback.ts";
import { setupCommand } from "./commands/setup.ts";
import { statusCommand } from "./commands/status.ts";
import { uninstallCommand } from "./commands/uninstall.ts";
import { updateCommand } from "./commands/update.ts";
import { updateRunCommand } from "./commands/update-run.ts";
import { defaultInstallContext, type InstallContext } from "./install/context.ts";
import { PROXY_COMMANDS, useTerminalProxy } from "./install/proxy.ts";
import { Exit, type Io, processIo } from "./io.ts";

const USAGE = `Usage: agent-hub <command>

Commands:
  install    Set up the hook block, the service that starts the core and the state dir
             [--dry-run] [--yes] [--rotate-token]
  setup      Set up a downloaded bundle: checks, ports, the install and the browser
             [--yes] [--no-open]
  update     Look for a newer version, download it and switch to it (a bundle install)
             [--check] [--yes] [--from <folder>] [--to <version>]
  rollback   Go back to the previous version [--yes]
  uninstall  Remove them and restore ~/.claude/settings.json [--yes] [--keep-data]
             [--stop-hosts] (hub agents keep running unless --stop-hosts)
  pair       Print a one-time code, URL and QR to pair a device (needs a terminal)
             [--remote [--phone]] (a link on the tunnel origin; needs remote set-origin)
  remote     set-origin <https-url>   Save the tunnel's HTTPS origin in config.json
             (takes effect on the next core restart)
             setup   Print the steps and commands to set up the Tailscale tunnel
  interface  [show] | set <folder> | reset
             Show your own interface at /own/ instead of the standard one
             (takes effect on the next core restart)
             create <folder>   Write a start of your own interface into an empty folder
             try <folder> [--port <n>]   Show it from a throwaway hub with invented agents
  restart    Restart the core through its service (all session agents keep running)
  status     Show the running core's version, epoch, ports, counts and health
  doctor     Check the connected providers and the install
             [--json] [--fixture <dir>]
`;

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
  if (rest.length > 0 && command === "status") {
    io.err(`agent-hub ${command}: takes no arguments.\n${USAGE}`);
    return Exit.usage;
  }
  if (command === "pair") return pairCommand(io, rest);
  if (command === "status")
    return statusCommand(io, undefined, ctx?.ipc, ctx ?? defaultInstallContext());
  if (command === "restart") return restartCommand(rest, io, ctx ?? defaultInstallContext());
  if (command === "remote") return remoteCommand(rest, io, ctx ?? defaultInstallContext());
  if (command === "interface") {
    return interfaceCommand(rest, io, ctx ?? defaultInstallContext());
  }
  if (command === "install") return installCommand(rest, io, ctx ?? defaultInstallContext());
  if (command === "setup") return setupCommand(rest, io, ctx ?? defaultInstallContext());
  if (command === "update") return updateCommand(rest, io, ctx ?? defaultInstallContext());
  if (command === "update-run") return updateRunCommand(rest, io, ctx ?? defaultInstallContext());
  if (command === "rollback") return rollbackCommand(rest, io, ctx ?? defaultInstallContext());
  if (command === "uninstall") return uninstallCommand(rest, io, ctx ?? defaultInstallContext());
  if (command === "doctor") return doctorCommand(rest, io, ctx ?? defaultInstallContext());
  io.err(command === undefined ? USAGE : `agent-hub: unknown command "${command}".\n${USAGE}`);
  return Exit.usage;
}

if (import.meta.main) {
  if (PROXY_COMMANDS.includes(process.argv[2] ?? "")) useTerminalProxy();
  process.exitCode = await run(process.argv.slice(2));
}
